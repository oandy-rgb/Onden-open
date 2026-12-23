// Signing in instead of pasting a connection code (docs/self-host/ai-client-on-a-machine.md): the device flow. `login`
// shows a link and a short code, the owner allows it in Onden, and the key file then holds the sign-in instead of a code:
// the server, a secret that renews, and the present one-hour secret. The same file, the same 600 permission, and `run`
// takes either without being told which.
import { readConnectionCode, writeConnectionCode } from "./keyFile.mjs";
import { endpoint, ProtocolError } from "./protocol.mjs";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
/** Renew this long before the secret stops, so it does not stop in the middle of a long poll. */
const RENEW_EARLY_MS = 120_000;

/** @typedef {{ server: string, client_id: string, access_token: string, refresh_token: string, expires_at: number }} SignIn */

/** @param {string} text @returns {SignIn | null} null: the file holds a pasted connection code */
function parseSignIn(text) {
  if (!text.startsWith("{")) return null;
  try { return JSON.parse(text); } catch { throw new Error("登入檔案壞了。請重新執行 onden-ai-answerer login。"); }
}

/** @param {typeof fetch} doFetch @param {string} baseUrl @param {string} path @param {Record<string, string> | object} body @param {boolean} [json] */
async function send(doFetch, baseUrl, path, body, json) {
  let response;
  try {
    response = await doFetch(endpoint(baseUrl, path), {
      method: "POST",
      headers: { "content-type": json ? "application/json" : "application/x-www-form-urlencoded" },
      body: json ? JSON.stringify(body) : new URLSearchParams(/** @type {Record<string, string>} */ (body)).toString(),
    });
  } catch { throw new ProtocolError(0, "network"); }
  const answer = /** @type {any} */ (await response.json().catch(() => ({})));
  return { ok: response.ok, status: response.status, answer };
}

/** @param {{ access_token: string, refresh_token: string, expires_in: number }} tokens @param {number} now */
const kept = (tokens, now) => ({ access_token: tokens.access_token, refresh_token: tokens.refresh_token, expires_at: now + tokens.expires_in * 1000 });

/**
 * What to send as the connection code, asked before every call: the pasted code, or the signed-in secret, renewed when it
 * is about to stop. The file is read each time, so a new `login` or `rekey` counts without a restart.
 * @param {{ keyFile: string, baseUrl: string, fetch?: typeof fetch, now?: () => number }} options
 * @returns {() => Promise<string>}
 */
export function connectionSource({ keyFile, baseUrl, fetch: doFetch = fetch, now = Date.now }) {
  return async () => {
    const text = await readConnectionCode(keyFile);
    const signIn = parseSignIn(text);
    if (!signIn) return text;
    // A renewing secret goes only to the server that gave it.
    if (signIn.server !== baseUrl) throw new ProtocolError(401, "signed_in_elsewhere");
    if (signIn.expires_at - now() > RENEW_EARLY_MS) return signIn.access_token;
    const { ok, status, answer } = await send(doFetch, baseUrl, "/api/oauth/token", {
      grant_type: "refresh_token", client_id: signIn.client_id, refresh_token: signIn.refresh_token, resource: endpoint(baseUrl, "/api/mcp/protocol"),
    });
    // Refused for good: the connection was ended or ran out. The same as a refused code to every caller.
    if (!ok) throw new ProtocolError(answer.error === "invalid_grant" ? 401 : status, answer.error ?? "http_error");
    const next = { ...signIn, ...kept(answer, now()) };
    await writeConnectionCode(keyFile, JSON.stringify(next));
    return next.access_token;
  };
}

/**
 * The device flow: show the link and the code, wait for the owner, write the file.
 * @param {{ keyFile: string, baseUrl: string, name: string, out: (line: string) => void, fetch?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<unknown> }} options
 */
export async function signIn({ keyFile, baseUrl, name, out, fetch: doFetch = fetch, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const unavailable = () => new Error("這台伺服器不能用登入（需要 https://，或在同一台電腦上）。請改用連線碼。");
  const registered = await send(doFetch, baseUrl, "/api/oauth/register", { client_name: name, grant_types: [DEVICE_GRANT] }, true);
  if (!registered.ok) throw unavailable();
  const client_id = registered.answer.client_id;
  const started = await send(doFetch, baseUrl, "/api/oauth/device_authorization", { client_id, resource: endpoint(baseUrl, "/api/mcp/protocol"), scope: "read write" });
  if (!started.ok) throw unavailable();
  const { device_code, user_code, verification_uri, expires_in } = started.answer;
  out(`用瀏覽器打開：${verification_uri}\n輸入代碼：${user_code}\n然後在 Onden 按「同意」。等待中…`);
  const until = now() + expires_in * 1000;
  let wait = (started.answer.interval ?? 5) * 1000;
  while (now() < until) {
    await sleep(wait);
    const { ok, answer } = await send(doFetch, baseUrl, "/api/oauth/token", { grant_type: DEVICE_GRANT, client_id, device_code });
    if (ok) {
      await writeConnectionCode(keyFile, JSON.stringify({ server: baseUrl, client_id, ...kept(answer, now()) }));
      return;
    }
    if (answer.error === "slow_down") wait += 5000;
    else if (answer.error === "access_denied") throw new Error("你在 Onden 按了拒絕，沒有連上。");
    else if (answer.error !== "authorization_pending") break;
  }
  throw new Error("代碼過期了，沒有連上。請再執行一次。");
}
