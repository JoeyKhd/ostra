// Milestone 13, ticket 06 (Q369): can ostra fetch an image or file uploaded into a GitHub issue, with
// what the App holds? Throwaway. No dependencies: a JWT signed with node:crypto, then fetch.
//
//   node spikes/github-issue-files/spike.ts <owner/repo> <issue number> [--public]
//
// Reads the test App from ~/.config/ostra-dev/github.env. Prints statuses, hosts and timings only:
// never a token, a key or a signed URL.

import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const [repo = "", issueNumber = "", flag] = process.argv.slice(2);
const publicRun = flag === "--public";
const api = "https://api.github.com";

const envOf = (file: string): Map<string, string> =>
  new Map(
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .flatMap((line) => {
        const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
        return match?.[1] === undefined || match[2] === undefined ? [] : [[match[1], match[2].replace(/^["']|["']$/g, "")] as const];
      }),
  );

const base64url = (input: Buffer | string): string => Buffer.from(input).toString("base64url");

const appJwt = (appId: string, key: string): string => {
  const now = Math.floor(Date.now() / 1000);
  const head = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = base64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${base64url(signer.sign(key))}`;
};

const installationToken = async (): Promise<string> => {
  const env = envOf(path.join(homedir(), ".config", "ostra-dev", "github.env"));
  const appId = env.get("GITHUB_APP_ID") ?? "";
  const keyPath = (env.get("GITHUB_APP_PRIVATE_KEY_PATH") ?? "").replace(/^~/, homedir());
  const jwt = appJwt(appId, readFileSync(keyPath, "utf8"));
  const [owner = "", name = ""] = repo.split("/");
  // The App's installation on the repo's owner (the env's installation ID can be stale).
  const listed = await fetch(`${api}/app/installations`, { headers: { authorization: `Bearer ${jwt}`, accept: "application/vnd.github+json", "user-agent": "ostra-spike" } });
  const installations: unknown = await listed.json();
  const found = Array.isArray(installations) ? installations.find((item: unknown) => text(field(item, "account"), "login").toLowerCase() === owner.toLowerCase()) : undefined;
  const installationId = String(field(found, "id") ?? "");
  const response = await fetch(`${api}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: { authorization: `Bearer ${jwt}`, accept: "application/vnd.github+json", "user-agent": "ostra-spike" },
    body: JSON.stringify({ repositories: [name], permissions: { issues: "read", metadata: "read" } }),
  });
  if (!response.ok) throw new Error(`minting a token: ${String(response.status)}`);
  const json: unknown = await response.json();
  const token = typeof json === "object" && json !== null && "token" in json && typeof json.token === "string" ? json.token : "";
  if (token === "") throw new Error("minting a token: no token in the answer");
  return token;
};

const headersFor = (token: string | null, accept: string): Record<string, string> => ({
  accept,
  "user-agent": "ostra-spike",
  ...(token === null ? {} : { authorization: `Bearer ${token}` }),
});

const getJson = async (url: string, token: string | null, accept = "application/vnd.github+json"): Promise<unknown> => {
  const response = await fetch(url, { headers: headersFor(token, accept) });
  if (!response.ok) throw new Error(`GET ${new URL(url).pathname}: ${String(response.status)}`);
  return response.json();
};

const field = (value: unknown, name: string): unknown => (typeof value === "object" && value !== null && name in value ? (value as Record<string, unknown>)[name] : undefined);
const text = (value: unknown, name: string): string => {
  const read = field(value, name);
  return typeof read === "string" ? read : "";
};

/** Where an attachment URL leads: with the token, without it, and the redirect's host. */
const probe = async (url: string, token: string | null) => {
  const withToken = token === null ? null : await fetch(url, { headers: headersFor(token, "*/*"), redirect: "manual" });
  const withoutToken = await fetch(url, { headers: headersFor(null, "*/*"), redirect: "manual" });
  const location = withToken?.headers.get("location") ?? withoutToken.headers.get("location");
  const target = location === null ? null : await fetch(location, { headers: headersFor(null, "*/*"), redirect: "manual" });
  return {
    urlHost: new URL(url).host,
    withToken: withToken?.status ?? null,
    withoutToken: withoutToken.status,
    withoutTokenRedirectHost: withoutToken.headers.get("location") === null ? null : new URL(withoutToken.headers.get("location") ?? "").host,
    redirectHost: location === null ? null : new URL(location).host,
    redirectSigned: location === null ? null : new URL(location).searchParams.has("jwt") || new URL(location).searchParams.has("X-Amz-Signature"),
    redirectTargetWithoutToken: target?.status ?? null,
    redirectTargetType: target?.headers.get("content-type") ?? null,
  };
};

/** The images `body_html` names: their host, whether signed, how long the signature lives, and whether they answer. */
const htmlImages = async (html: string) => {
  const sources = [...html.matchAll(/<img[^>]*\ssrc="([^"]+)"/g)].flatMap((match) => (match[1] === undefined ? [] : [match[1].replaceAll("&amp;", "&")]));
  const links = [...html.matchAll(/<a[^>]*\shref="([^"]+)"/g)].flatMap((match) => (match[1] === undefined ? [] : [match[1].replaceAll("&amp;", "&")]));
  const images = [];
  for (const source of sources) {
    const url = new URL(source);
    const jwt = url.searchParams.get("jwt");
    let validMinutes: number | null = null;
    if (jwt !== null) {
      const payload: unknown = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"));
      const exp = field(payload, "exp");
      const nbf = field(payload, "nbf");
      validMinutes = typeof exp === "number" && typeof nbf === "number" ? Math.round((exp - nbf) / 60) : typeof exp === "number" ? Math.round((exp - Date.now() / 1000) / 60) : null;
    }
    const answer = await fetch(source, { headers: headersFor(null, "*/*"), redirect: "manual" });
    images.push({ host: url.host, signed: jwt !== null, validMinutes, withoutToken: answer.status, type: answer.headers.get("content-type") });
  }
  return { images, linkHosts: [...new Set(links.map((link) => new URL(link, "https://github.com").host))] };
};

const attachmentUrls = (markdown: string): string[] => [...new Set([...markdown.matchAll(/https:\/\/github\.com\/user-attachments\/(?:assets|files)\/[^\s)"'>]+/g)].map((match) => match[0]))];

const main = async (): Promise<void> => {
  const token = publicRun ? null : await installationToken();
  const issueUrl = `${api}/repos/${repo}/issues/${issueNumber}`;
  const issue = await getJson(issueUrl, token);
  const comments = await getJson(`${issueUrl}/comments`, token);
  const bodies = [{ where: "issue", body: text(issue, "body") }, ...(Array.isArray(comments) ? comments.map((comment: unknown) => ({ where: "comment", body: text(comment, "body") })) : [])];
  const step2 = [];
  for (const { where, body } of bodies) {
    for (const url of attachmentUrls(body)) step2.push({ where, kind: url.includes("/files/") ? "file" : "asset", ...(await probe(url, token)) });
  }
  const htmlIssue = await getJson(issueUrl, token, "application/vnd.github.html+json");
  const htmlComments = await getJson(`${issueUrl}/comments`, token, "application/vnd.github.html+json");
  const step3 = [{ where: "issue", ...(await htmlImages(text(htmlIssue, "body_html"))) }];
  if (Array.isArray(htmlComments)) {
    for (const comment of htmlComments) step3.push({ where: "comment", ...(await htmlImages(text(comment, "body_html"))) });
  }
  console.log(JSON.stringify({ ranAt: new Date().toISOString(), publicRun, step2, step3 }, null, 2));
};

await main();
