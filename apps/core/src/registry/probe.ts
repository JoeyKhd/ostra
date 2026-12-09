import { createGuardedFetch, hostListed, isPrivateAddressRefusal } from "@ostra/adapter-sdk";
import type { AddressResolver } from "@ostra/adapter-sdk";
import type { RegistryCheckResult, RegistryProbe, RegistryProbeInput } from "@ostra/domain";
import { z } from "zod";

// Core's own calls to a registry's OCI distribution API, for the `registry.check` job (F-120,
// ADR 0060): `/v2/`, the token flow when the registry asks for it, a push scope on the prefix
// checked by starting an upload and cancelling it, and a pull scope checked on an existing
// manifest or the repository's tag list. No image is pushed and no blob is written. The result's
// words carry status codes and the registry's host, never a credential or a token.
//
// The registry's address is an organization admin's, so every call goes through the guarded fetch
// (the pre-launch security review's M-4): its host is resolved, refused at a private, loopback,
// link-local, CGNAT or metadata address unless OSTRA_REGISTRY_PRIVATE_HOSTS lists it, and
// connected to at the address that was checked. The same goes for the token service the registry's
// `401` names and the upload address its `202` hands back, which must also be on the registry's
// own origin or https, so a registry can't send core's request, or its credential, anywhere else.

type Credential = { readonly username: string; readonly token: string };

type Challenge = { readonly kind: "none" } | { readonly kind: "basic" } | { readonly kind: "bearer"; readonly realm: URL; readonly service: string | null };

type Step = { readonly ok: true } | { readonly ok: false; readonly status: number | null; readonly detail: string };

/** A call's outcome: an answer, a target refused before it was called, or no answer. */
type Called = { readonly kind: "answer"; readonly response: Response } | { readonly kind: "refused"; readonly host: string } | { readonly kind: "none" };

const TIMEOUT_MS = 10_000;

/** The setting that lists an operator's internal registries, named in a refusal's words. */
const SETTING = "OSTRA_REGISTRY_PRIVATE_HOSTS";

const MANIFEST_TYPES = [
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
].join(", ");

/** A token endpoint's answer (Docker's token flow): a vendor's format, so unknown fields are let through. */
const tokenAnswerSchema = z.looseObject({ token: z.string().min(1).optional(), access_token: z.string().min(1).optional() });

const basic = (credential: Credential): string => `Basic ${Buffer.from(`${credential.username}:${credential.token}`).toString("base64")}`;

/** The parameters of a `WWW-Authenticate` challenge: `Bearer realm="...",service="..."`. */
const challengeParams = (header: string): Readonly<Record<string, string>> =>
  Object.fromEntries([...header.matchAll(/([a-z]+)="([^"]*)"/gi)].flatMap((match) => (match[1] === undefined || match[2] === undefined ? [] : [[match[1].toLowerCase(), match[2]]])));

const privateWords = (host: string): string =>
  `${host} is on a private, loopback, link-local or metadata address, which core doesn't call unless ${SETTING} lists it.`;

export type ProbeOptions = {
  /** Each request's timeout. Default 10 s. */
  readonly timeoutMs?: number;
  /** OSTRA_REGISTRY_PRIVATE_HOSTS: the internal hosts the check may call. Default none. */
  readonly privateHosts?: readonly string[];
  /** Replaces the DNS lookup; for tests. */
  readonly resolve?: AddressResolver;
};

/** A probe of the distribution API over the guarded fetch. */
export const createRegistryProbe = (options: ProbeOptions = {}): RegistryProbe => {
  const privateHosts = options.privateHosts ?? [];
  const guarded = createGuardedFetch({ privateHosts, setting: SETTING, ...(options.resolve === undefined ? {} : { resolve: options.resolve }) });
  return async (input: RegistryProbeInput): Promise<RegistryCheckResult> => {
    const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    const base = new URL(input.baseUrl);
    const host = base.host;
    /**
     * Whether core may call a URL the registry handed it (a token service, an upload's address):
     * on the registry's own origin, over https, or on a listed host. The guarded fetch still vets
     * its address.
     */
    const mayFollow = (url: URL): boolean => url.origin === base.origin || url.protocol === "https:" || hostListed(url, privateHosts);
    const call = async (url: URL, init: { readonly method: string; readonly headers?: Record<string, string> }): Promise<Called> => {
      try {
        return { kind: "answer", response: await guarded(url, { method: init.method, headers: init.headers ?? {}, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) }) };
      } catch (error) {
        return isPrivateAddressRefusal(error) ? { kind: "refused", host: url.host } : { kind: "none" };
      }
    };
    const api = (path: string): URL => new URL(`${input.baseUrl}/v2/${path}`);

    // Authentication: what the registry asks for.
    const answered = await call(new URL(`${input.baseUrl}/v2/`), { method: "GET" });
    if (answered.kind === "refused") {
      return { result: "refused", status: null, detail: `The registry at ${privateWords(host)}` };
    }
    if (answered.kind === "none") {
      return { result: "refused", status: null, detail: `The registry at ${host} didn't answer.` };
    }
    const first = answered.response;
    await first.body?.cancel();
    let challenge: Challenge = { kind: "none" };
    if (first.status === 401) {
      const header = first.headers.get("www-authenticate") ?? "";
      const params = challengeParams(header);
      const realm = params["realm"] === undefined || !URL.canParse(params["realm"]) ? null : new URL(params["realm"]);
      if (/^bearer /i.test(header) && realm !== null) {
        if (!mayFollow(realm)) {
          return {
            result: "refused",
            status: 401,
            detail: `The registry at ${host} named its token service at ${realm.origin}, which is neither the registry's own address nor https: core doesn't call it.`,
          };
        }
        challenge = { kind: "bearer", realm, service: params["service"] ?? null };
      } else {
        challenge = { kind: "basic" };
      }
    } else if (first.status !== 200) {
      return { result: "refused", status: first.status, detail: `The registry at ${host} answered ${String(first.status)} for /v2/: it may not be a registry.` };
    }

    /** The `Authorization` header for a credential and a scope, through the token flow when it's Bearer. */
    const authorize = async (credential: Credential, actions: string): Promise<{ readonly header: string } | { readonly status: number | null; readonly detail?: string }> => {
      if (challenge.kind !== "bearer") {
        return { header: basic(credential) };
      }
      const realm = new URL(challenge.realm);
      if (challenge.service !== null) {
        realm.searchParams.set("service", challenge.service);
      }
      realm.searchParams.set("scope", `repository:${input.repository}:${actions}`);
      const answer = await call(realm, { method: "GET", headers: { authorization: basic(credential) } });
      if (answer.kind === "refused") {
        return { status: null, detail: `The registry's token service at ${privateWords(answer.host)}` };
      }
      if (answer.kind === "none" || answer.response.status !== 200) {
        if (answer.kind === "answer") await answer.response.body?.cancel();
        return { status: answer.kind === "answer" ? answer.response.status : null };
      }
      const body = tokenAnswerSchema.safeParse(await answer.response.json().catch(() => null));
      const token = body.success ? (body.data.token ?? body.data.access_token) : undefined;
      return token === undefined ? { status: answer.response.status } : { header: `Bearer ${token}` };
    };

    const refusedBy = (what: string, status: number | null): Step => ({
      ok: false,
      status,
      detail: status === 401 || status === 403 ? `The ${what} credential was refused (${String(status)}).` : `The ${what} check failed${status === null ? "" : ` (${String(status)})`}.`,
    });

    const notAuthorized = (what: string, auth: { readonly status: number | null; readonly detail?: string }): Step =>
      auth.detail === undefined ? refusedBy(what, auth.status) : { ok: false, status: auth.status, detail: auth.detail };

    // The push scope: an upload started and cancelled, so nothing is written.
    const pushStep = async (credential: Credential): Promise<Step> => {
      const auth = await authorize(credential, "push,pull");
      if (!("header" in auth)) {
        return notAuthorized("push", auth);
      }
      const started = await call(api(`${input.repository}/blobs/uploads/`), { method: "POST", headers: { authorization: auth.header } });
      if (started.kind !== "answer" || started.response.status !== 202) {
        if (started.kind === "answer") await started.response.body?.cancel();
        return refusedBy("push", started.kind === "answer" ? started.response.status : null);
      }
      await started.response.body?.cancel();
      const location = started.response.headers.get("location");
      const upload = location === null || !URL.canParse(location, input.baseUrl) ? null : new URL(location, input.baseUrl);
      // The cancel goes only where core may call: an upload elsewhere is left to the registry's own clean-up.
      if (upload !== null && mayFollow(upload)) {
        const cancelled = await call(upload, { method: "DELETE", headers: { authorization: auth.header } });
        if (cancelled.kind === "answer") await cancelled.response.body?.cancel();
      }
      return { ok: true };
    };

    // The pull scope: an existing snapshot's manifest, or the repository's tag list, where "no such
    // repository" (404) still says the credential was let in.
    const pullStep = async (credential: Credential): Promise<Step> => {
      const auth = await authorize(credential, "pull");
      if (!("header" in auth)) {
        return notAuthorized("pull", auth);
      }
      const answer =
        input.manifestDigest === null
          ? await call(api(`${input.repository}/tags/list`), { method: "GET", headers: { authorization: auth.header } })
          : await call(api(`${input.repository}/manifests/${input.manifestDigest}`), { method: "HEAD", headers: { authorization: auth.header, accept: MANIFEST_TYPES } });
      if (answer.kind !== "answer") {
        return refusedBy("pull", null);
      }
      await answer.response.body?.cancel();
      const { status } = answer.response;
      const allowed = status === 200 || (input.manifestDigest === null && status === 404);
      return allowed ? { ok: true } : refusedBy("pull", status);
    };

    const push = input.push === null ? refusedBy("push", null) : await pushStep(input.push);
    const pull: Step = input.pull === null ? { ok: true } : await pullStep(input.pull);
    const pullNote = input.pull === null ? " Pulls use the cluster's own identity, which core doesn't check." : "";
    if (pull.ok && push.ok) {
      return { result: "push-and-pull", status: null, detail: `Push and pull are allowed under ${input.repository.split("/").slice(0, -1).join("/") || "the registry"} on ${host}.${pullNote}` };
    }
    if (pull.ok && !push.ok) {
      return { result: "pull-only", status: push.status, detail: `Pull is allowed, push isn't: ${push.detail}${pullNote}` };
    }
    return { result: "refused", status: pull.ok ? null : pull.status, detail: pull.ok ? "Refused." : pull.detail };
  };
};
