// Lists the test App's installations: each one's ID, account and Issues permission. No token printed.
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const env = new Map(
  readFileSync(path.join(homedir(), ".config", "ostra-dev", "github.env"), "utf8")
    .split(/\r?\n/)
    .flatMap((line) => {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      return match?.[1] === undefined || match[2] === undefined ? [] : [[match[1], match[2].replace(/^["']|["']$/g, "")] as const];
    }),
);
const now = Math.floor(Date.now() / 1000);
const head = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
const body = Buffer.from(JSON.stringify({ iat: now - 60, exp: now + 540, iss: env.get("GITHUB_APP_ID") ?? "" })).toString("base64url");
const signer = createSign("RSA-SHA256");
signer.update(`${head}.${body}`);
const jwt = `${head}.${body}.${signer.sign(readFileSync((env.get("GITHUB_APP_PRIVATE_KEY_PATH") ?? "").replace(/^~/, homedir()), "utf8")).toString("base64url")}`;
const response = await fetch("https://api.github.com/app/installations", { headers: { authorization: `Bearer ${jwt}`, accept: "application/vnd.github+json", "user-agent": "ostra-spike" } });
const list: unknown = await response.json();
console.log(response.status, Array.isArray(list) ? list.map((item: { id: number; account: { login: string }; permissions: Record<string, string>; suspended_at: string | null }) => ({ id: item.id, account: item.account.login, issues: item.permissions["issues"], suspended: item.suspended_at !== null })) : list);
console.log("env installation matches:", Array.isArray(list) && list.some((item: { id: number }) => String(item.id) === env.get("GITHUB_APP_INSTALLATION_ID")));
