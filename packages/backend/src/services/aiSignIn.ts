// An AI program connects by signing in (docs/architecture/proposals/ai-sign-in-2026-12-23.md): the protocol side.
// OAuth 2.1 authorization code with PKCE, the device flow (RFC 8628), dynamic registration (RFC 7591), Client ID
// Metadata Documents, and the two discovery documents (RFC 9728, RFC 8414) the MCP authorization spec asks for.
// The owner's side (the consent page) is aiSignInConsent.ts.
//
// The one rule: nothing here says what a connection may do. A connection is one agent_tokens row (actor, access, tools,
// expiry, revocation), re-checked at every write by resolveCurrentActor like a pasted code. This file only hands that
// row's secret to the program that asked, and renews it.
//
//   access secret    an ordinary ondt_ token, good for ACCESS_SECONDS
//   refresh secret   ondr_<family>.<once>: replaced at every use. The family part never changes, so an earlier refresh
//                    secret presented again is recognised however old, and ends the connection.
//
// Strangers can fill both lists (registrations, waiting requests), so a full list makes room instead of refusing: the
// entry that goes is the oldest one of whoever holds the most, and never one somebody is using. An address at its own
// cap of waiting requests makes room the same way, among its own: behind a proxy one address can be everyone.
import { randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { sql } from "kysely";
import { AI_NAME_MAX, cutToUnits } from "@onden/markdown";
import { clientAddress } from "../authClientIp.js";
import { config } from "../config.js";
import { withTransaction } from "../db.js";
import { StatusError } from "../statusError.js";
import { db } from "../dbKysely.js";
import { assertUndoableBy } from "../spine/authority.js";
import { mutate } from "../spine/mutate.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { UnauthorizedError } from "../spine/actor.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { ActorCtx, TokenAccess } from "../types.js";
import { sha256Hex } from "../utils.js";
import { generateRawToken, revokeToken } from "./agentTokens.js";
import { safeFetch, v6Groups } from "./safeFetch.js";
import { getWorkspaceId } from "./workspaceId.js";

const ACCESS_SECONDS = 3600;
/** The refresh secret just replaced, presented again this soon, is refused without ending the connection: two processes
 *  of one program renewing at once look exactly like this. Any older one ends it, however soon. */
const RENEW_RACE_SECONDS = 30;
const REQUEST_SECONDS = 600;
const POLL_SECONDS = 5;
const MAX_REGISTERED = 200;
const MAX_WAITING = 100;
const MAX_WAITING_PER_ADDRESS = 10;
const UNUSED_CLIENT_SECONDS = 24 * 3600;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
/** No vowels and no look-alikes, so a code reads aloud and spells no word (RFC 8628 §6.1). */
const USER_CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

/** A refusal in OAuth's own shape: `{ error, error_description }`. */
export class OAuthRefusal extends StatusError {
  constructor(public readonly error: string, message: string, status: 400 | 503 = 400) {
    super(status, message);
  }
}

const isLoopbackHost = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/** The address programs sign in at (BETTER_AUTH_URL, never the request's Host header), or null when sign-in is off:
 *  plain http anywhere but this computer would send the secrets in the clear. Such a server keeps the pasted code. */
export function signInAddress(): string | null {
  let url: URL;
  try { url = new URL(config.str("BETTER_AUTH_URL") ?? "http://localhost:8787"); } catch { return null; }
  if (url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname))) return url.origin;
  return null;
}

function requireAddress(): string {
  const base = signInAddress();
  if (!base) throw new OAuthRefusal("temporarily_unavailable", "sign-in needs an https address", 503);
  return base;
}

/** The one resource a sign-in can be for (RFC 8707): this server's MCP address. */
const mcpResource = (base: string) => `${base}/api/mcp/protocol`;
export const resourceMetadataUrl = (base: string) => `${base}/.well-known/oauth-protected-resource/api/mcp/protocol`;

export function protectedResourceMetadata(base: string) {
  return { resource: mcpResource(base), authorization_servers: [base], scopes_supported: ["read", "write"], bearer_methods_supported: ["header"] };
}

export function authorizationServerMetadata(base: string) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/api/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    device_authorization_endpoint: `${base}/api/oauth/device_authorization`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token", DEVICE_GRANT],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["read", "write"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/** Whose per-address limit a call counts against. One IPv6 subscriber holds a whole /64, so that is one caller. */
export function callerAddress(headers: Headers): string {
  const address = clientAddress(headers) ?? "unknown";
  const g = isIP(address) === 6 ? v6Groups(address) : null;
  if (!g) return address;
  // An IPv4 address written as IPv6 (::ffff:a.b.c.d) is that IPv4 caller, not one of a /64 holding all of IPv4.
  const [a, b, c, d, e, f, hi, lo] = g as [number, number, number, number, number, number, number, number];
  if (!a && !b && !c && !d && !e && f === 0xffff) return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join(".");
  return `${[a, b, c, d].map((n) => n.toString(16)).join(":")}::/64`;
}

/** The only place this file deletes. Always: what is past its time (waiting requests that ran out, registrations no
 *  connection came of). For a list that is full, also what makes room:
 *    clients  that many registrations nothing uses (no connection, no request still open): of the address holding the
 *             most of those, the oldest, so a flood from a few addresses removes its own before anyone else's;
 *    request  one waiting request the owner has not opened: the oldest of `from`, else of the address holding the most.
 *  Answers how many made room. `actor` is who is calling (usually nobody): never a temporary session, which app.ts
 *  refuses the whole of /api/oauth and which is refused again here, where rows are removed. */
async function dropStale(actor: ActorCtx | null, room: { workspaceId?: string; clients?: number; request?: { from?: string } } = {}): Promise<number> {
  if (actor) assertUndoableBy(actor);
  await sql`DELETE FROM oauth_requests WHERE expires_at < now()`.execute(db);
  await sql`DELETE FROM oauth_clients c WHERE c.created_at < now() - make_interval(secs => ${UNUSED_CLIENT_SECONDS})
      AND NOT EXISTS (SELECT 1 FROM agent_token_sign_ins s WHERE s.client_id = c.client_id)`.execute(db);
  let made = 0;
  if (room.clients) {
    made += Number((await sql`DELETE FROM oauth_clients WHERE client_id IN (
        SELECT c.client_id FROM oauth_clients c WHERE c.workspace_id = ${room.workspaceId}
          AND NOT EXISTS (SELECT 1 FROM agent_token_sign_ins s WHERE s.client_id = c.client_id)
          AND NOT EXISTS (SELECT 1 FROM oauth_requests r WHERE r.client_id = c.client_id
            AND r.status IN ('waiting', 'allowed') AND r.expires_at > now())
        ORDER BY count(*) OVER (PARTITION BY c.registered_address) DESC, c.created_at LIMIT ${room.clients})`.execute(db)).numAffectedRows ?? 0);
  }
  if (room.request) {
    made += Number((await sql`DELETE FROM oauth_requests WHERE status = 'waiting' AND owner_opened_at IS NULL AND id = (
        SELECT id FROM (SELECT id, owner_opened_at, created_at, count(*) OVER (PARTITION BY requester_address) AS held
            FROM oauth_requests WHERE workspace_id = ${room.workspaceId} AND status = 'waiting'
              AND requester_address = coalesce(${room.request.from ?? null}, requester_address)) w
         WHERE owner_opened_at IS NULL ORDER BY held DESC, created_at LIMIT 1)`.execute(db)).numAffectedRows ?? 0);
  }
  return made;
}

/** Admissions to one capped list take turns until commit, so calls arriving together cannot pass the cap. Not the
 *  workspace's event lock: strangers must not slow down ordinary writes. */
const admitting = <T>(list: "clients" | "requests", workspaceId: string, run: () => Promise<T>): Promise<T> =>
  withTransaction(async () => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`oauth-${list}:${workspaceId}`}))`.execute(db);
    return run();
  });

const full = (what: string) => new OAuthRefusal("temporarily_unavailable", `too many ${what}; try again in a few minutes`, 503);

// ── Which program ────────────────────────────────────────────────────────────

export type Client = {
  clientId: string;
  name: string;
  /** The host that published the client's metadata document: the one thing about a program this server can check.
   *  null for a self-registered program, whose name is only what it says. */
  site: string | null;
  redirectUris: string[];
};

/** Letters that draw nothing: fillers, joiners and selectors, and the blank braille cell. */
const NOTHING_TO_SEE = /^[\p{Default_Ignorable_Code_Point}\s\u2800]*$/u;

/** A name fit to show: no control or direction-changing characters, at most 80; "" when there is nothing to see. */
function cleanName(raw: unknown): string {
  const name = typeof raw === "string" ? cutToUnits(raw.normalize("NFKC").replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim(), AI_NAME_MAX) : "";
  return NOTHING_TO_SEE.test(name) ? "" : name;
}

/** Where an answer may be sent: https, or http on this computer (RFC 8252 §7.3). No fragment, no user name. */
function isAllowedRedirect(raw: unknown): raw is string {
  // The address is stored as written, and the database cannot store a NUL.
  if (typeof raw !== "string" || raw.length > 500 || raw.includes("\0")) return false;
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.hash || url.username || url.password) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
}

/** Exact text, except that a program on this computer picks its port when it starts. */
function redirectMatches(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  if (!isAllowedRedirect(asked)) return false;
  const a = new URL(registered);
  const b = new URL(asked);
  if (a.protocol !== "http:" || !isLoopbackHost(a.hostname)) return false;
  a.port = "";
  b.port = "";
  return a.href === b.href;
}

/** A Client ID Metadata Document: the client id IS the https address of a JSON file that describes the program. Fetched
 *  through safeFetch, so an address into the local network is refused; no redirects, 5 KB. */
async function clientFromDocument(clientId: string): Promise<Client> {
  const refuse = (why: string) => new OAuthRefusal("invalid_client", why);
  const url = URL.canParse(clientId) ? new URL(clientId) : null;
  if (!url || url.pathname === "/" || url.hash || url.username || url.password || url.href !== clientId) throw refuse("not a client metadata address");
  let body: unknown;
  try {
    const res = await safeFetch(clientId, { redirect: "manual", maxBytes: 5 * 1024, timeoutMs: 5000, headers: { accept: "application/json" } });
    if (res.status !== 200) throw refuse("the client metadata could not be read");
    body = JSON.parse(res.text);
  } catch (error) {
    if (error instanceof OAuthRefusal) throw error;
    throw refuse("the client metadata could not be read");
  }
  const doc = (body ?? {}) as { client_id?: unknown; client_name?: unknown; redirect_uris?: unknown };
  const name = cleanName(doc.client_name);
  const redirectUris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter(isAllowedRedirect) : [];
  if (doc.client_id !== clientId || !name || redirectUris.length === 0) throw refuse("the client metadata does not describe this client");
  return { clientId, name, site: url.host, redirectUris };
}

async function registeredClient(clientId: string): Promise<Client> {
  const row = await db.selectFrom("oauth_clients").select(["client_name", "redirect_uris"])
    .where("client_id", "=", clientId).where("workspace_id", "=", await getWorkspaceId()).executeTakeFirst();
  if (!row) throw new OAuthRefusal("invalid_client", "unknown client");
  return { clientId, name: row.client_name, site: null, redirectUris: row.redirect_uris };
}

/** Either way a program says who it is: the address of its published description, or a registration here. */
async function findClient(clientId: string): Promise<Client> {
  return clientId.startsWith("https://") && clientId.length <= 500 ? clientFromDocument(clientId) : registeredClient(clientId);
}

/** Dynamic registration. Open to anyone who can reach the server, so it stores little, is capped, and a registration no
 *  connection came of is dropped after a day. A registration alone can do nothing: the owner still has to allow. */
export async function registerClient(body: unknown, address: string, actor: ActorCtx | null): Promise<Record<string, unknown>> {
  requireAddress();
  const input = (body ?? {}) as { client_name?: unknown; redirect_uris?: unknown; grant_types?: unknown };
  const name = cleanName(input.client_name);
  if (!name) throw new OAuthRefusal("invalid_client_metadata", "client_name is required");
  const asked = Array.isArray(input.redirect_uris) ? input.redirect_uris : [];
  const device = Array.isArray(input.grant_types) && input.grant_types.includes(DEVICE_GRANT);
  if (asked.length > 5 || !asked.every(isAllowedRedirect) || (asked.length === 0 && !device)) {
    throw new OAuthRefusal("invalid_redirect_uri", "redirect_uris must be https, or http on this computer");
  }
  const workspaceId = await getWorkspaceId();
  const clientId = `ondc_${randomBytes(18).toString("base64url")}`;
  await admitting("clients", workspaceId, async () => {
    await dropStale(actor);
    const { count } = await db.selectFrom("oauth_clients").select((eb) => eb.fn.countAll<string>().as("count"))
      .where("workspace_id", "=", workspaceId).executeTakeFirstOrThrow();
    const over = Number(count) - MAX_REGISTERED + 1;
    if (over > 0 && await dropStale(actor, { workspaceId, clients: over }) < over) throw full("registered programs");
    await db.insertInto("oauth_clients")
      .values({ client_id: clientId, workspace_id: workspaceId, client_name: name, redirect_uris: asked as string[], registered_address: address }).execute();
  });
  return {
    client_id: clientId, client_name: name, redirect_uris: asked, token_endpoint_auth_method: "none",
    grant_types: device ? [DEVICE_GRANT, "refresh_token"] : ["authorization_code", "refresh_token"], response_types: ["code"],
  };
}

// ── Asking ───────────────────────────────────────────────────────────────────

const askedAccess = (scope: unknown): TokenAccess => (typeof scope === "string" && scope.split(" ").includes("write") ? "write" : "read");

/** Store one more waiting request. An address at its cap, or a list full for everyone, makes room; only when every
 *  request that could go has been opened by the owner (that sign-in is under way) is the new one refused. */
async function addWaiting(workspaceId: string, address: string, actor: ActorCtx | null, insert: () => Promise<unknown>): Promise<void> {
  await admitting("requests", workspaceId, async () => {
    await dropStale(actor);
    const waiting = await db.selectFrom("oauth_requests").select("requester_address")
      .where("workspace_id", "=", workspaceId).where("status", "=", "waiting").execute();
    let held = waiting.length;
    if (waiting.filter((r) => r.requester_address === address).length >= MAX_WAITING_PER_ADDRESS) {
      if (!await dropStale(actor, { workspaceId, request: { from: address } })) throw full("connections are waiting");
      held--;
    }
    if (held >= MAX_WAITING && !await dropStale(actor, { workspaceId, request: {} })) throw full("connections are waiting");
    await insert();
  });
}

const expiresIn = (seconds: number) => sql<Date>`now() + make_interval(secs => ${seconds})`;

/** GET /authorize. Answers the address to send the browser to: the consent page, or a local program's redirect with an
 *  error. An unknown program or a redirect address that is not its own throws: nothing is ever sent there. */
export async function startAuthorization(query: Record<string, string | undefined>, address: string, actor: ActorCtx | null): Promise<string> {
  const base = requireAddress();
  const client = await findClient(query.client_id ?? "");
  const redirectUri = query.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0]! : "");
  if (!client.redirectUris.some((registered) => redirectMatches(registered, redirectUri))) {
    throw new OAuthRefusal("invalid_request", "redirect_uri does not match this client");
  }
  // A bad parameter is reported to a program on this computer. To a website it is refused here instead: registering is open,
  // so redirecting with no one asked would let anyone make this server send a visitor wherever they like (RFC 9700 §4.11).
  const back = (error: string) => {
    if (new URL(redirectUri).protocol !== "http:") throw new OAuthRefusal(error, "the request is not valid");
    return answerUrl(redirectUri, base, query.state ?? null, { error });
  };
  if (query.response_type !== "code") return back("unsupported_response_type");
  if (query.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(query.code_challenge ?? "")) return back("invalid_request");
  if (query.resource !== mcpResource(base)) return back("invalid_target");
  if ((query.state?.length ?? 0) > 500) return back("invalid_request");
  const workspaceId = await getWorkspaceId();
  const id = randomUUID();
  await addWaiting(workspaceId, address, actor, () => db.insertInto("oauth_requests").values({
    id, workspace_id: workspaceId, kind: "code", client_id: client.clientId, client_name: client.name, client_site: client.site,
    redirect_uri: redirectUri, state: query.state ?? null, code_challenge: query.code_challenge!, asked_access: askedAccess(query.scope),
    requester_address: address, expires_at: expiresIn(REQUEST_SECONDS),
  }).execute());
  return `${base}/?connect=${id}`;
}

/** The redirect back to the program, with `iss` so it can tell which server answered (RFC 9207). */
export function answerUrl(redirectUri: string, base: string, state: string | null, params: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (state !== null) url.searchParams.set("state", state);
  url.searchParams.set("iss", base);
  return url.href;
}

/** A user code as typed (any case, spaces or a dash) to the text that was hashed. */
export const userCodeKey = (typed: string) => sha256Hex(typed.toUpperCase().replace(/[^A-Z]/g, ""));

/** POST /device_authorization: for a program with no browser of its own. The person types the short code, so a link
 *  someone else sends carries none (RFC 8628 §5.4). */
export async function startDeviceAuthorization(form: Record<string, string | undefined>, address: string, actor: ActorCtx | null): Promise<Record<string, unknown>> {
  const base = requireAddress();
  // Registered programs only: a program with no browser registers first, so this never makes the server fetch anything.
  const client = await registeredClient(form.client_id ?? "");
  if (form.resource !== mcpResource(base)) throw new OAuthRefusal("invalid_target", "resource must be this server's MCP address");
  const workspaceId = await getWorkspaceId();
  const four = () => Array.from({ length: 4 }, () => USER_CODE_LETTERS[randomInt(USER_CODE_LETTERS.length)]).join("");
  const userCode = `${four()}-${four()}`;
  const deviceCode = randomBytes(32).toString("base64url");
  await addWaiting(workspaceId, address, actor, () => db.insertInto("oauth_requests").values({
    workspace_id: workspaceId, kind: "device", client_id: client.clientId, client_name: client.name, client_site: client.site,
    asked_access: askedAccess(form.scope), requester_address: address, user_code_hash: userCodeKey(userCode),
    secret_hash: sha256Hex(deviceCode), expires_at: expiresIn(REQUEST_SECONDS),
  }).execute());
  return { device_code: deviceCode, user_code: userCode, verification_uri: `${base}/?connect=code`, expires_in: REQUEST_SECONDS, interval: POLL_SECONDS };
}

// ── Collecting and renewing ──────────────────────────────────────────────────

/** What a step inside the transaction decided. A refusal is thrown only after the transaction commits, so what it
 *  recorded (a code spent, a connection ended) stays. */
type Verdict = { ok: true; body: Record<string, unknown> } | { ok: false; refusal: OAuthRefusal; end?: string };
const no = (error: string, why: string, end?: string): Verdict => ({ ok: false, refusal: new OAuthRefusal(error, why), ...(end ? { end } : {}) });

const UNKNOWN_CODE = "unknown or expired code";
const UNKNOWN_DEVICE_CODE = "unknown device code";
const UNKNOWN_REFRESH = "unknown refresh token";
/** The family part of a refresh secret, or null when it is not one. */
const familyOf = (presented: string) => /^ondr_([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]{43}$/.exec(presented)?.[1] ?? null;

/** The workspace's event lock: a revocation or a member's removal cannot land between a check and a new secret. Every
 *  write of the workspace waits for it, so anyone's call to /token takes it only to hand a secret over or renew one. */
const underEventLock = async (run: () => Promise<Verdict>): Promise<Verdict> => withEventTransaction(await getWorkspaceId(), run);

/** A paused AI's connection is not over (spine/currentActor.ts refuses its use, which `issue` would read as ended):
 *  the program keeps the code or refresh secret it holds and tries again. Asked before either is spent. */
async function waitsForResume(tokenId: string): Promise<Verdict | null> {
  const paused = await db.selectFrom("agent_tokens as t").innerJoin("agent_runners as r", "r.actor_id", "t.actor_id")
    .select("t.id").where("t.id", "=", tokenId).where("t.revoked_at", "is", null).where("r.enabled", "=", false).executeTakeFirst();
  return paused ? { ok: false, refusal: new OAuthRefusal("temporarily_unavailable", "this AI is paused", 503) } : null;
}

/** Give a connection a fresh access and refresh secret. The connection itself is asked first, by the same check every
 *  write makes: revoked, expired, or its AI gone answers no. `family` continues an existing refresh family. */
async function issue(tokenId: string, family: string | null): Promise<Verdict> {
  const row = await db.selectFrom("agent_tokens").select(["actor_id", "access", "expires_at"]).where("id", "=", tokenId).executeTakeFirst();
  if (!row) return no("invalid_grant", "the connection is gone");
  try {
    await resolveCurrentActor({ id: row.actor_id, tokenScope: { tokenId } }, await getWorkspaceId());
  } catch (error) {
    if (error instanceof UnauthorizedError) return no("invalid_grant", "the connection was ended");
    throw error;
  }
  const access = generateRawToken();
  const familyPart = family ?? randomBytes(32).toString("base64url");
  const refresh = `ondr_${familyPart}.${randomBytes(32).toString("base64url")}`;
  const left = row.expires_at ? Math.floor((new Date(row.expires_at).getTime() - Date.now()) / 1000) : Infinity;
  const seconds = Math.max(1, Math.min(ACCESS_SECONDS, left));
  await db.updateTable("agent_tokens").set({ token_hash: sha256Hex(access) }).where("id", "=", tokenId).execute();
  await db.updateTable("agent_token_sign_ins").set({
    previous_refresh_hash: sql<string | null>`refresh_hash`, // the one being replaced: SET reads the old row
    access_expires_at: expiresIn(seconds), refresh_family_hash: sha256Hex(familyPart), refresh_hash: sha256Hex(refresh), rotated_at: sql<Date>`now()`,
  }).where("token_id", "=", tokenId).execute();
  return { ok: true, body: { access_token: access, token_type: "Bearer", expires_in: seconds, refresh_token: refresh, scope: row.access === "write" ? "read write" : "read" } };
}

/** PKCE: the verifier's SHA-256 must be the challenge sent when asking. */
function verifierMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const made = Buffer.from(sha256Hex(verifier), "hex").toString("base64url");
  return made.length === challenge.length && timingSafeEqual(Buffer.from(made), Buffer.from(challenge));
}

async function exchangeCode(form: Record<string, string | undefined>): Promise<Verdict> {
  const request = await db.selectFrom("oauth_requests").selectAll()
    .where("secret_hash", "=", sha256Hex(form.code ?? "")).where("kind", "=", "code")
    .where("expires_at", ">", sql<Date>`now()`).forUpdate().executeTakeFirst();
  if (!request?.token_id) return no("invalid_grant", UNKNOWN_CODE);
  // A code works once. A second use means someone else holds it too: end what it opened (RFC 6749 §4.1.2).
  if (request.status === "used") return no("invalid_grant", "this code was already used", request.token_id);
  if (request.client_id !== form.client_id || request.redirect_uri !== form.redirect_uri) return no("invalid_grant", "this code is for another request");
  if (!verifierMatches(form.code_verifier ?? "", request.code_challenge!)) return no("invalid_grant", "code_verifier does not match");
  const paused = await waitsForResume(request.token_id);
  if (paused) return paused;
  await db.updateTable("oauth_requests").set({ status: "used" }).where("id", "=", request.id).execute();
  return issue(request.token_id, null);
}

const deviceRequest = (deviceCode: string) => db.selectFrom("oauth_requests")
  .select(["id", "client_id", "status", "token_id", sql<boolean>`expires_at <= now()`.as("expired"),
    sql<boolean>`last_polled_at > now() - make_interval(secs => ${POLL_SECONDS - 1})`.as("too_soon")])
  .where("secret_hash", "=", sha256Hex(deviceCode)).where("kind", "=", "device");

/** A poll of an allowed request collects, under the lock and reading the row again; any other is answered without it. */
async function deviceGrant(form: Record<string, string | undefined>): Promise<Verdict> {
  const seen = await deviceRequest(form.device_code ?? "").executeTakeFirst();
  if (seen?.status !== "allowed" || seen.expired || seen.client_id !== form.client_id) return pollDevice(form, seen);
  return underEventLock(async () => pollDevice(form, await deviceRequest(form.device_code ?? "").forUpdate().executeTakeFirst()));
}

type DeviceRequest = Awaited<ReturnType<ReturnType<typeof deviceRequest>["executeTakeFirst"]>>;
async function pollDevice(form: Record<string, string | undefined>, request: DeviceRequest): Promise<Verdict> {
  if (!request || request.client_id !== form.client_id) return no("invalid_grant", UNKNOWN_DEVICE_CODE);
  if (request.expired) return no("expired_token", "the code expired");
  if (request.status === "refused") return no("access_denied", "the owner refused");
  if (request.status === "used") return no("invalid_grant", "this code was already used", request.token_id ?? undefined);
  if (request.status === "waiting" || !request.token_id) {
    await db.updateTable("oauth_requests").set({ last_polled_at: sql<Date>`now()` }).where("id", "=", request.id).execute();
    return request.too_soon ? no("slow_down", "polling too fast") : no("authorization_pending", "waiting for the owner");
  }
  const paused = await waitsForResume(request.token_id);
  if (paused) return paused;
  await db.updateTable("oauth_requests").set({ status: "used" }).where("id", "=", request.id).execute();
  return issue(request.token_id, null);
}

async function renew(form: Record<string, string | undefined>): Promise<Verdict> {
  const presented = form.refresh_token ?? "";
  const family = familyOf(presented);
  if (!family) return no("invalid_grant", UNKNOWN_REFRESH);
  const signIn = await db.selectFrom("agent_token_sign_ins")
    .select(["token_id", "client_id", "refresh_hash", "previous_refresh_hash", sql<boolean>`rotated_at > now() - make_interval(secs => ${RENEW_RACE_SECONDS})`.as("just_renewed")])
    .where("refresh_family_hash", "=", sha256Hex(family)).forUpdate().executeTakeFirst();
  if (!signIn || signIn.client_id !== form.client_id) return no("invalid_grant", UNKNOWN_REFRESH);
  if (signIn.refresh_hash !== sha256Hex(presented)) {
    const racing = signIn.just_renewed && signIn.previous_refresh_hash === sha256Hex(presented);
    return no("invalid_grant", "this refresh token was already used", racing ? undefined : signIn.token_id);
  }
  return await waitsForResume(signIn.token_id) ?? issue(signIn.token_id, family);
}

/** End a connection whose secret was used twice: the ordinary revocation, recorded as the AI's own event. */
async function endReused(tokenId: string): Promise<void> {
  const workspaceId = await getWorkspaceId();
  await withEventTransaction(workspaceId, async () => {
    const token = await db.selectFrom("agent_tokens as t").innerJoin("actors as a", "a.id", "t.actor_id")
      .select(["a.id", "a.name", "a.type"]).where("t.id", "=", tokenId).where("t.revoked_at", "is", null).executeTakeFirst();
    if (!token) return;
    await mutate({
      actor: { id: token.id, name: token.name, type: token.type as "agent" },
      workspaceId,
      affectsMembership: true,
      authority: { kind: "open", why: "a sign-in secret used twice ends the connection it belongs to" },
      event: { type: "TOKEN_REVOKED", targetType: "token", targetId: tokenId, payload: { actor_id: token.id, reason: "secret_reused" } },
      apply: async () => revokeToken(token.id, tokenId),
    });
  });
}

type Form = Record<string, string | undefined>;
/** A secret this server holds, presented at /token: a name for it, and the program it was given to. */
type Held = { key: string; client_id: string } | null;

async function heldRequest(secret: string, kind: "code" | "device"): Promise<Held> {
  const key = sha256Hex(secret);
  const row = await db.selectFrom("oauth_requests").select("client_id").where("secret_hash", "=", key).where("kind", "=", kind).executeTakeFirst();
  return row ? { key, client_id: row.client_id } : null;
}
/** A refresh secret is named by its family, so an earlier one of a connection counts with the present one. */
async function heldRefresh(presented: string): Promise<Held> {
  const family = familyOf(presented);
  if (!family) return null;
  const key = sha256Hex(family);
  const row = await db.selectFrom("agent_token_sign_ins").select("client_id").where("refresh_family_hash", "=", key).executeTakeFirst();
  return row ? { key, client_id: row.client_id } : null;
}

/** Each grant: whether what was presented is here (asked without a lock), what to say if not, and the exchange. */
const GRANTS = new Map<string | undefined, { held: (form: Form) => Promise<Held>; unknown: string; run: (form: Form) => Promise<Verdict> }>([
  ["authorization_code", { held: (form) => heldRequest(form.code ?? "", "code"), unknown: UNKNOWN_CODE, run: (form) => underEventLock(() => exchangeCode(form)) }],
  [DEVICE_GRANT, { held: (form) => heldRequest(form.device_code ?? "", "device"), unknown: UNKNOWN_DEVICE_CODE, run: deviceGrant }],
  ["refresh_token", { held: (form) => heldRefresh(form.refresh_token ?? ""), unknown: UNKNOWN_REFRESH, run: (form) => underEventLock(() => renew(form)) }],
]);

/** POST /token, all three grants. `admit` applies the rate limit, before anything is answered: a secret this server
 *  holds, presented by the program it was given to, is counted by itself (`own`), so strangers on the same address
 *  cannot use up its turns; everything else, null, is counted against the caller's address and answered alike. */
export async function exchangeToken(form: Form, admit: (own: string | null) => Promise<void>): Promise<Record<string, unknown>> {
  const grant = GRANTS.get(form.grant_type);
  const held = await grant?.held(form);
  await admit(held && held.client_id === form.client_id ? held.key : null);
  const base = requireAddress();
  if (form.resource !== undefined && form.resource !== mcpResource(base)) throw new OAuthRefusal("invalid_target", "resource must be this server's MCP address");
  if (!grant) throw new OAuthRefusal("unsupported_grant_type", "unknown grant_type");
  const verdict = held ? await grant.run(form) : no("invalid_grant", grant.unknown);
  if (verdict.ok) return verdict.body;
  if (verdict.end) await endReused(verdict.end);
  throw verdict.refusal;
}
