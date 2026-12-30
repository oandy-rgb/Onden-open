// An AI program connects by signing in (services/aiSignIn.ts, aiSignInConsent.ts): the whole flow with the official MCP
// SDK's OAuth client against the assembled app on a real socket, and the refusals. Isolated *_test database only.
// realPostgresAlso: registrations arriving together need more than one connection to overlap.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

import * as db from "../db.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import type { ConnectDetails } from "@onden/contract";
import { claimSession, configureRunner, setRunnerEnabled, startSession } from "../services/agentSessions.js";
import { addAi } from "../services/aiSetup.js";
import { createNote } from "../services/noteCreate.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { deleteWorkspaceActors, setWorkspaceOwner } from "./helpers/setOwner.js";
import { setModulesOn } from "./helpers/setModulesOn.js";

let ws: string;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));
vi.mock("../services/workspaceId.js", () => ({ getWorkspaceId: async () => ws }));
// Counts the workspace event lock: a stranger's /token must not take it.
const locks = vi.hoisted(() => ({ n: 0 }));
vi.mock("../spine/eventTransaction.js", async (original) => {
  const real = await original<typeof import("../spine/eventTransaction.js")>();
  return { ...real, withEventTransaction: ((id, fn) => { locks.n++; return real.withEventTransaction(id, fn); }) as typeof real.withEventTransaction };
});
// One published client description at a made-up public address; every other address goes to the real safeFetch.
const DOCUMENT = "https://app.example/client.json";
vi.mock("../services/safeFetch.js", async (original) => {
  const real = await original<typeof import("../services/safeFetch.js")>();
  return {
    ...real,
    safeFetch: async (url: string, opts: object) => url === DOCUMENT
      ? { status: 200, headers: {}, text: JSON.stringify({ client_id: DOCUMENT, client_name: "Example App", redirect_uris: ["http://127.0.0.1:1/callback"] }) }
      : real.safeFetch(url, opts),
  };
});

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

describe.skipIf(!isTestDb)("signing an AI program in", () => {
  let server: ServerType;
  let base = "";
  let app: typeof import("../app.js")["app"];
  // Each test calls from its own address, so one test's calls are not counted against the next (the limits are per address).
  let caller = 0;
  const address = () => `198.51.100.${caller}`;
  let cookie = "", memberCookie = "", memberId = "";
  let openSpace = "", closedSpace = "";
  const before = process.env.BETTER_AUTH_URL;

  async function person(name: string): Promise<{ cookie: string; userId: string }> {
    const { auth } = await import("../auth.js");
    const email = `${randomUUID()}@sign-in.test`, password = `Test-${randomUUID()}!`;
    const up = await auth.api.signUpEmail({ body: { name, email, password } });
    const signedIn = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    return { userId: up.user.id, cookie: signedIn.headers.getSetCookie().map((v) => v.split(";", 1)[0]).join("; ") };
  }

  beforeAll(async () => {
    server = serve({ fetch: (req: Request) => app.fetch(req), port: 0, hostname: "127.0.0.1" });
    await new Promise<void>((resolve) => server.on("listening", () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.BETTER_AUTH_URL = base;
    const { auth } = await import("../auth.js");
    ({ app } = await import("../app.js"));
    await (await auth.$context).runMigrations();
    ws = (await db.q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Sign in',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    await setModulesOn(ws, ["ai"]);
    const owner = await person("Owner");
    cookie = owner.cookie;
    const ownerId = (await db.q<{ id: string }>("INSERT INTO actors(workspace_id,name,type,external_id) VALUES($1,'Owner','human',$2) RETURNING id", [ws, owner.userId])).rows[0]!.id;
    await setWorkspaceOwner(ws, ownerId);
    const member = await person("Member");
    memberCookie = member.cookie;
    memberId = (await db.q<{ id: string }>("INSERT INTO actors(workspace_id,name,type,external_id) VALUES($1,'Member','human',$2) RETURNING id", [ws, member.userId])).rows[0]!.id;
    const space = async (name: string, ai: boolean) => (await db.q<{ id: string }>(
      "INSERT INTO spaces(workspace_id,name,kind,capabilities) VALUES($1,$2,'shared',$3) RETURNING id", [ws, name, JSON.stringify({ external_ai: ai })])).rows[0]!.id;
    openSpace = await space("Course", true);
    closedSpace = await space("Private", false);
  }, 60_000);

  beforeEach(async () => { caller++; await db.q("DELETE FROM oauth_requests"); });

  afterAll(async () => {
    process.env.BETTER_AUTH_URL = before;
    server?.close();
    if (ws) await deleteWorkspaceActors(ws);
  });

  const call = async (path: "read" | "answer", body: unknown, headers: Record<string, string> = { cookie }) => app.request(`/api/oauth/requests/${path}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const owner = (id: string, choice?: unknown) => (choice === undefined ? call("read", { id }) : call("answer", { id, choice }));
  const byCode = (user_code: string) => call("read", { user_code });
  const allow = (over: Record<string, unknown> = {}) => ({ allow: true, ai: { new_name: `AI ${randomUUID().slice(0, 8)}` }, access: "read", space_ids: [] as string[], days: 30, ...over });
  const post = (path: string, form: Record<string, string>) => app.request(`/api/oauth/${path}`, {
    method: "POST", headers: { "x-real-ip": address(), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString(),
  });
  const register = async (body: Record<string, unknown> = {}) => app.request("/api/oauth/register", {
    method: "POST", headers: { "x-real-ip": address(), "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test program", redirect_uris: ["http://127.0.0.1:1/callback"], ...body }),
  });
  const resource = () => `${base}/api/mcp/protocol`;

  /** A registered program asks, up to the consent page. */
  async function ask(over: Record<string, string> = {}, clientId?: string) {
    const client_id = clientId ?? ((await (await register()).json()) as { client_id: string }).client_id;
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code", client_id, redirect_uri: "http://127.0.0.1:4999/callback", state: "s1", resource: resource(),
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...over,
    });
    const res = await app.request(`/api/oauth/authorize?${query}`, { headers: { "x-real-ip": address() } });
    const location = res.headers.get("location");
    return { res, location, verifier, client_id, id: location ? new URL(location).searchParams.get("connect")! : "" };
  }
  /** …and the owner allows it: the code, ready to collect. */
  async function allowed(over: Record<string, unknown> = {}, scope = over.access === "write" ? "read write" : "read") {
    const asked = await ask({ scope });
    const answer = (await (await owner(asked.id, allow(over))).json()) as { redirect_to: string };
    const code = new URL(answer.redirect_to).searchParams.get("code")!;
    const collect = (extra: Record<string, string> = {}) => post("token", {
      grant_type: "authorization_code", code, client_id: asked.client_id, redirect_uri: "http://127.0.0.1:4999/callback",
      code_verifier: asked.verifier, resource: resource(), ...extra,
    });
    return { ...asked, code, collect };
  }
  type Tokens = { access_token: string; refresh_token: string; expires_in: number; scope: string; error?: string };
  const tokensOf = async (res: Response) => (await res.json()) as Tokens;
  const tools = (token: string) => app.request("/api/mcp/tools", { headers: { authorization: `Bearer ${token}` } });
  const connectionOf = async (token: string) => (await db.q<{ id: string; actor_id: string; access: string; revoked_at: Date | null }>(
    "SELECT id, actor_id, access, revoked_at FROM agent_tokens WHERE token_hash = $1", [createHash("sha256").update(token).digest("hex")])).rows[0]!;
  const revoked = async (id: string) => (await db.q<{ r: Date | null }>("SELECT revoked_at AS r FROM agent_tokens WHERE id = $1", [id])).rows[0]!.r !== null;
  const renew = (client_id: string, refresh_token: string) => post("token", { grant_type: "refresh_token", client_id, refresh_token, resource: resource() });
  /** The owner presses resume (true) or pause (false). */
  const pause = async (actorId: string, on: boolean) => setRunnerEnabled(ws, actorId, on, { actor: await ownerActor() });
  const ownerActor = async () => resolveCurrentActor({ id: (await db.q<{ id: string }>("SELECT owner_actor_id::text AS id FROM workspaces WHERE id = $1", [ws])).rows[0]!.id, tokenScope: undefined }, ws);
  /** An AI that has its @name and was never turned on. */
  const namedAi = async () => (await addAi(await ownerActor(), ws, `Named ${randomUUID().slice(0, 8)}`)).actorId;

  it("says how to sign in: the 401 of the MCP endpoint names the metadata, and both documents are there", async () => {
    const refused = await app.request("/api/mcp/protocol", { method: "POST" });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/api/mcp/protocol"`);
    const res = await app.request("/.well-known/oauth-protected-resource/api/mcp/protocol");
    expect(await res.json()).toMatchObject({ resource: resource(), authorization_servers: [base] });
    expect(await (await app.request("/.well-known/oauth-authorization-server")).json())
      .toMatchObject({ issuer: base, code_challenge_methods_supported: ["S256"] });
  });

  it("is off over plain http elsewhere than this computer: no metadata, no header, nothing to ask", async () => {
    process.env.BETTER_AUTH_URL = "http://onden.home:80";
    try {
      expect((await app.request("/.well-known/oauth-authorization-server")).status).toBe(404);
      expect((await app.request("/api/mcp/protocol", { method: "POST" })).headers.get("www-authenticate")).toBeNull();
      expect((await register()).status).toBe(503);
    } finally { process.env.BETTER_AUTH_URL = base; }
  });

  it("the official SDK client signs in, uses a tool, is refused after revocation and asks to sign in again", async () => {
    let information: OAuthClientInformationMixed | undefined;
    let saved: OAuthTokens | undefined;
    let verifier = "";
    let sentTo: URL | null = null;
    const provider: OAuthClientProvider = {
      redirectUrl: "http://127.0.0.1:4999/callback",
      clientMetadata: { client_name: "SDK client", redirect_uris: ["http://127.0.0.1:4999/callback"], token_endpoint_auth_method: "none" },
      clientInformation: () => information, saveClientInformation: (i) => { information = i; },
      tokens: () => saved, saveTokens: (t) => { saved = t; },
      invalidateCredentials: (what) => { if (what === "tokens" || what === "all") saved = undefined; },
      redirectToAuthorization: (url) => { sentTo = url; },
      saveCodeVerifier: (v) => { verifier = v; }, codeVerifier: () => verifier,
    };
    const connect = async () => {
      const transport = new StreamableHTTPClientTransport(new URL(resource()), { authProvider: provider });
      const client = new Client({ name: "sdk", version: "1" });
      await client.connect(transport);
      return { client, transport };
    };
    const first = new StreamableHTTPClientTransport(new URL(resource()), { authProvider: provider });
    await expect(new Client({ name: "sdk", version: "1" }).connect(first)).rejects.toThrow(UnauthorizedError);

    // The browser: /authorize sends it to the consent page; the owner allows; the program's address gets the code.
    const consent = await fetch(sentTo!, { redirect: "manual" });
    const id = new URL(consent.headers.get("location")!).searchParams.get("connect")!;
    const details = (await (await owner(id)).json()) as { client_name: string; client_site: string | null };
    expect(details).toMatchObject({ client_name: "SDK client", client_site: null });
    const answer = (await (await owner(id, allow({ space_ids: [openSpace] }))).json()) as { redirect_to: string };
    await first.finishAuth(new URL(answer.redirect_to).searchParams.get("code")!);

    const { client } = await connect();
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("searchNodes");
    const connection = await connectionOf(saved!.access_token);
    expect(connection).toMatchObject({ access: "read", revoked_at: null });

    // Revoked where every connection is revoked: the AI's card.
    const revoke = await app.request(`/api/actors/${connection.actor_id}/tokens/${connection.id}/revoke`, { method: "POST", headers: { cookie } });
    expect(revoke.status).toBe(200);
    sentTo = null;
    await expect(client.listTools()).rejects.toThrow(UnauthorizedError);
    expect(sentTo).not.toBeNull();
  }, 30_000);

  it("the AI it becomes: new ones join only the chosen spaces and only suggest; none chosen means none", async () => {
    const none = await allowed();
    const { access_token } = await tokensOf(await none.collect());
    const spaces = async (actorId: string) => (await db.q<{ space_id: string; permission: string }>(
      "SELECT space_id, permission FROM space_members WHERE actor_id = $1", [actorId])).rows;
    expect(await spaces((await connectionOf(access_token)).actor_id)).toEqual([]);
    const some = await allowed({ access: "write", space_ids: [openSpace] });
    const granted = await tokensOf(await some.collect());
    expect(granted.scope).toBe("read write");
    const actorId = (await connectionOf(granted.access_token)).actor_id;
    expect(await spaces(actorId)).toEqual([{ space_id: openSpace, permission: "edit" }]);
    expect((await db.q<{ m: string }>("SELECT write_mode AS m FROM actors WHERE id = $1", [actorId])).rows[0]!.m).toBe("suggest");
    // An existing AI: what it already holds is left alone, a new choice is added.
    const again = await allowed({ ai: { actor_id: actorId }, access: "read", space_ids: [openSpace, closedSpace] });
    expect((await tokensOf(await again.collect())).scope).toBe("read");
    expect((await spaces(actorId)).sort((a, b) => a.permission.localeCompare(b.permission)))
      .toEqual([{ space_id: openSpace, permission: "edit" }, { space_id: closedSpace, permission: "view" }]);
  });

  it("write allowed for an AI that only read: the named space lets it write; spaces not named, and a read consent, change nothing", async () => {
    const other = (await db.q<{ id: string }>(
      "INSERT INTO spaces(workspace_id,name,kind,capabilities) VALUES($1,'Lab','shared',$2) RETURNING id", [ws, JSON.stringify({ external_ai: true })])).rows[0]!.id;
    const standing = async (actorId: string) => Object.fromEntries((await db.q<{ space_id: string; permission: string }>(
      "SELECT space_id, permission FROM space_members WHERE actor_id = $1", [actorId])).rows.map((r) => [r.space_id, r.permission]));
    // The owner writes a note in each space first (they are not yet in either).
    await db.q(`INSERT INTO space_members (space_id, actor_id, permission)
      SELECT s, a.id, 'edit' FROM unnest($2::uuid[]) s, actors a WHERE a.workspace_id = $1 AND a.name = 'Owner' ON CONFLICT DO NOTHING`, [ws, [openSpace, other]]);
    const note = async (spaceId: string) => ((await (await app.request("/api/nodes", {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ title: "Note", space_id: spaceId }),
    })).json()) as { id: string }).id;
    const [inOpen, inOther] = [await note(openSpace), await note(other)];
    // What a new AI's write is: a change proposed to a note (it saves as suggestions).
    const write = async (token: string, id: string) => (await app.request("/api/mcp/tools/suggestEdit", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ id, title: "Renamed by the AI" }),
    })).status;

    const first = await allowed({ space_ids: [openSpace, other] });
    const reader = (await tokensOf(await first.collect())).access_token;
    const actorId = (await connectionOf(reader)).actor_id;
    expect(await write(reader, inOpen)).toBe(403);

    // A read consent that names the spaces again upgrades nothing.
    await allowed({ ai: { actor_id: actorId }, access: "read", space_ids: [openSpace, other], upgrade_space_ids: [openSpace, other] });
    expect(await standing(actorId)).toEqual({ [openSpace]: "view", [other]: "view" });

    const again = await allowed({ ai: { actor_id: actorId }, access: "write", space_ids: [openSpace], upgrade_space_ids: [openSpace] });
    const writer = (await tokensOf(await again.collect())).access_token;
    expect(await write(writer, inOpen)).toBe(200);
    expect(await standing(actorId)).toEqual({ [openSpace]: "edit", [other]: "view" });
    expect(await write(writer, inOther)).toBe(403);
    // The earlier read-only connection stays read-only.
    expect(await write(reader, inOpen)).toBe(403);
  });

  it("a program that asked only to read gets only that, even when the answer says write", async () => {
    const granted = await tokensOf(await (await allowed({ access: "write", space_ids: [openSpace] }, "read")).collect());
    expect(granted.scope).toBe("read");
    const connection = await connectionOf(granted.access_token);
    expect(connection.access).toBe("read");
    expect((await db.q<{ permission: string }>("SELECT permission FROM space_members WHERE actor_id = $1", [connection.actor_id])).rows)
      .toEqual([{ permission: "view" }]);
    const made = await app.request("/api/mcp/tools/createNode", {
      method: "POST", headers: { authorization: `Bearer ${granted.access_token}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "By a reading program", space_id: openSpace }),
    });
    expect(made.status).toBe(403);
  });

  it("read and write never gives back a space the owner took the AI out of, and a deleted space neither shows nor breaks the answer", async () => {
    const space = async (name: string) => (await db.q<{ id: string }>(
      "INSERT INTO spaces(workspace_id,name,kind,capabilities) VALUES($1,$2,'shared',$3) RETURNING id", [ws, name, JSON.stringify({ external_ai: true })])).rows[0]!.id;
    const [kept, taken, deleted] = [await space("Kept"), await space("Taken"), await space("Gone")];
    const first = await allowed({ space_ids: [kept, taken, deleted] });
    const actorId = (await connectionOf((await tokensOf(await first.collect())).access_token)).actor_id;
    await db.q("UPDATE spaces SET deleted_at = now() WHERE id = $1", [deleted]);

    const asked = await ask({ scope: "read write" });
    const details = (await (await owner(asked.id)).json()) as ConnectDetails;
    expect(details.spaces.map((s) => s.id)).not.toContain(deleted);
    const seen = details.agents.find((a) => a.id === actorId)!.view_only_space_ids;
    expect([...seen].sort()).toEqual([kept, taken].sort());

    // While the page is open the owner takes the AI out of one space.
    await db.q("DELETE FROM space_members WHERE actor_id = $1 AND space_id = $2", [actorId, taken]);
    const answer = await owner(asked.id, allow({ ai: { actor_id: actorId }, access: "write", upgrade_space_ids: [...seen, deleted] }));
    expect(answer.status).toBe(200);
    const standing = (await db.q<{ space_id: string; permission: string }>(
      "SELECT space_id, permission FROM space_members WHERE actor_id = $1 AND space_id = ANY($2::uuid[])", [actorId, [kept, taken]])).rows;
    expect(standing).toEqual([{ space_id: kept, permission: "edit" }]);
  });

  it("a refusal tells the program no and makes nothing", async () => {
    const count = async () => (await db.q<{ n: number }>("SELECT count(*)::int AS n FROM actors WHERE workspace_id = $1", [ws])).rows[0]!.n;
    const before = await count();
    const asked = await ask();
    const answer = (await (await owner(asked.id, { allow: false })).json()) as { redirect_to: string };
    expect(new URL(answer.redirect_to).searchParams.get("error")).toBe("access_denied");
    expect((await owner(asked.id, allow())).status).toBe(404); // answered once
    expect(await count()).toBe(before);
  });

  it("an incomplete or unknown choice is refused and leaves nothing behind", async () => {
    const count = async () => (await db.q<{ n: number }>("SELECT count(*)::int AS n FROM actors WHERE workspace_id = $1", [ws])).rows[0]!.n;
    const before = await count();
    const asked = await ask();
    for (const choice of [{ access: undefined }, { access: "admin" }, { days: 0 }, { days: 36_500 }, { space_ids: undefined }, { space_ids: [randomUUID()] }]) {
      expect((await owner(asked.id, allow(choice))).status).toBeGreaterThanOrEqual(400);
    }
    expect(await count()).toBe(before);
    expect((await owner(asked.id)).status).toBe(200); // still waiting
  });

  it("only the owner decides: not signed out, not a member, not an AI's token, not a foreign page, not a removed member", async () => {
    const asked = await ask();
    const as = (headers: Record<string, string>) => call("answer", { id: asked.id, choice: allow() }, headers);
    expect((await as({})).status).toBe(401);
    expect((await as({ cookie: memberCookie })).status).toBe(403);
    const agentId = (await db.q<{ id: string }>("INSERT INTO actors(workspace_id,name,type) VALUES($1,'Writer','agent') RETURNING id", [ws])).rows[0]!.id;
    const agent = (await createToken(agentId, { access: "write", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).plaintext;
    expect((await as({ authorization: `Bearer ${agent}` })).status).toBe(403);
    expect((await as({ cookie, origin: "https://evil.example" })).status).toBe(403);
    const removed = await app.request(`/api/actors/${memberId}`, { method: "DELETE", headers: { cookie } });
    expect(removed.status).toBe(200);
    const after = await as({ cookie: memberCookie });
    expect(after.status).toBe(401);
    expect((await owner(asked.id)).status).toBe(200); // none of them answered it
  });

  it("sends nothing to an address that is not the program's, and a program it does not know gets nowhere", async () => {
    for (const redirect_uri of ["https://evil.example/callback", "http://127.0.0.1:4999/other", "http://127.0.0.1.evil.example/callback"]) {
      const { res, location } = await ask({ redirect_uri });
      expect([res.status, location]).toEqual([400, null]);
    }
    expect((await ask({}, "ondc_nobody")).res.status).toBe(400);
    for (const redirect_uris of [["http://evil.example/cb"], ["javascript:alert(1)"], ["https://a.example/#x"], []]) {
      expect((await register({ redirect_uris })).status).toBe(400);
    }
  });

  it("never sends a visitor to a website on a bad request: registering is open, so that would be an open redirect", async () => {
    const { client_id } = (await (await register({ redirect_uris: ["https://site.example/cb"] })).json()) as { client_id: string };
    const { res, location } = await ask({ redirect_uri: "https://site.example/cb", response_type: "token" }, client_id);
    expect([res.status, location]).toEqual([400, null]);
  });

  it("asks for PKCE (S256) and for this server as the resource", async () => {
    for (const [over, error] of [[{ code_challenge_method: "plain" }, "invalid_request"], [{ code_challenge: "" }, "invalid_request"],
      [{ resource: "https://other.example/mcp" }, "invalid_target"], [{ resource: "" }, "invalid_target"], [{ response_type: "token" }, "unsupported_response_type"]] as const) {
      const { location } = await ask(over);
      expect(new URL(location!).searchParams.get("error")).toBe(error);
    }
    expect((await (await post("token", { grant_type: "authorization_code", resource: "https://other.example/mcp" })).json() as Tokens).error).toBe("invalid_target");
  });

  it("an intercepted code is useless without the verifier; a code used twice ends the connection", async () => {
    const grant = await allowed();
    const wrong: Array<Record<string, string>> = [{ code_verifier: randomBytes(32).toString("base64url") }, { code_verifier: "" }, { client_id: "ondc_other" }, { redirect_uri: "http://127.0.0.1:1/callback" }];
    for (const extra of wrong) {
      expect((await tokensOf(await grant.collect(extra))).error).toBe("invalid_grant");
    }
    const first = await tokensOf(await grant.collect());
    expect((await tools(first.access_token)).status).toBe(200);
    const { id } = await connectionOf(first.access_token);
    expect((await tokensOf(await grant.collect())).error).toBe("invalid_grant");
    expect(await revoked(id)).toBe(true);
    expect((await tools(first.access_token)).status).toBe(401);
  });

  it("a code is good for a minute", async () => {
    const grant = await allowed();
    await db.q("UPDATE oauth_requests SET expires_at = now() - interval '1 second'");
    expect((await tokensOf(await grant.collect())).error).toBe("invalid_grant");
  });

  it("a paused AI's program keeps its code and refresh secret, and they work after resuming", async () => {
    const grant = await allowed();
    const actor = (await db.q<{ id: string }>("SELECT t.actor_id AS id FROM oauth_requests r JOIN agent_tokens t ON t.id = r.token_id ORDER BY r.expires_at DESC LIMIT 1")).rows[0]!.id;
    await pause(actor, false);
    expect((await tokensOf(await grant.collect())).error).toBe("temporarily_unavailable");
    await pause(actor, true);
    const first = await tokensOf(await grant.collect());
    await pause(actor, false);
    expect((await tools(first.access_token)).status).toBe(401);
    expect((await tokensOf(await renew(grant.client_id, first.refresh_token))).error).toBe("temporarily_unavailable");
    await pause(actor, true);
    const second = await tokensOf(await renew(grant.client_id, first.refresh_token));
    expect((await tools(second.access_token)).status).toBe(200);
  });

  it("an AI that has a name and was never turned on signs in; only pausing it stops the code and refresh entries", async () => {
    const actor = await namedAi();
    const grant = await allowed({ ai: { actor_id: actor } });
    const first = await tokensOf(await grant.collect());
    expect((await tools(first.access_token)).status).toBe(200);
    const second = await tokensOf(await renew(grant.client_id, first.refresh_token));
    expect((await tools(second.access_token)).status).toBe(200);
    await pause(actor, false);
    expect((await tools(second.access_token)).status).toBe(401);
    expect((await tokensOf(await renew(grant.client_id, second.refresh_token))).error).toBe("temporarily_unavailable");
    // and the consent page says so instead of handing out a connection that would not work
    const asked = await ask();
    expect((await owner(asked.id, allow({ ai: { actor_id: actor } }))).status).toBe(409);
    await pause(actor, true);
    expect((await tools((await tokensOf(await renew(grant.client_id, second.refresh_token))).access_token)).status).toBe(200);
  });

  it("a secret used twice also ends the work that connection had claimed", async () => {
    const grant = await allowed({ access: "write", space_ids: [openSpace] });
    const first = await tokensOf(await grant.collect());
    const { id, actor_id } = await connectionOf(first.access_token);
    const ownerId = (await db.q<{ id: string }>("SELECT owner_actor_id::text AS id FROM workspaces WHERE id = $1", [ws])).rows[0]!.id;
    const human = await resolveCurrentActor({ id: ownerId, tokenScope: undefined }, ws);
    await db.q("INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit') ON CONFLICT DO NOTHING", [openSpace, ownerId]);
    const handle = `h${randomBytes(3).toString("hex")}`;
    await configureRunner(ws, actor_id, { handle }, { actor: human });
    await setRunnerEnabled(ws, actor_id, true, { actor: human });
    const text = `@${handle} go`;
    const nodeId = (await createNote({ actor: human, workspaceId: ws, title: `work ${handle}`, markdown: text, spaceId: openSpace, event: { uiContext: "test" } })).node.id as string;
    const { session } = await startSession(ws, { actor: human, nodeId, target: { blockText: text } });
    await claimSession(session.id, { actor: (await resolveBearerActor(first.access_token, ws))! });
    await tokensOf(await renew(grant.client_id, first.refresh_token));
    await db.q("UPDATE agent_token_sign_ins SET rotated_at = now() - interval '1 minute' WHERE token_id = $1", [id]);
    await renew(grant.client_id, first.refresh_token);
    expect((await db.q("SELECT status, fail_code FROM agent_sessions WHERE id = $1", [session.id])).rows[0]).toEqual({ status: "cancelled", fail_code: "connection_revoked" });
  });

  it("renewing replaces both secrets; an earlier refresh secret ends the connection", async () => {
    const grant = await allowed();
    const first = await tokensOf(await grant.collect());
    const second = await tokensOf(await renew(grant.client_id, first.refresh_token));
    expect((await tools(first.access_token)).status).toBe(401);
    expect((await tools(second.access_token)).status).toBe(200);
    const { id } = await connectionOf(second.access_token);
    // At once: refused, the connection stays (two processes renewing together).
    expect((await tokensOf(await renew(grant.client_id, first.refresh_token))).error).toBe("invalid_grant");
    expect(await revoked(id)).toBe(false);
    const third = await tokensOf(await renew(grant.client_id, second.refresh_token));
    await db.q("UPDATE agent_token_sign_ins SET rotated_at = now() - interval '1 minute' WHERE token_id = $1", [id]);
    // Two renewals old, and later: someone else holds it.
    expect((await tokensOf(await renew(grant.client_id, first.refresh_token))).error).toBe("invalid_grant");
    expect(await revoked(id)).toBe(true);
    expect((await tools(third.access_token)).status).toBe(401);
    expect((await tokensOf(await renew(grant.client_id, third.refresh_token))).error).toBe("invalid_grant");
  });

  it("the hour-long secret stops by itself; the connection's own end and the AI's removal stop renewal", async () => {
    const grant = await allowed({ days: 1 });
    const first = await tokensOf(await grant.collect());
    expect(first.expires_in).toBeLessThanOrEqual(3600);
    const { id, actor_id } = await connectionOf(first.access_token);
    await db.q("UPDATE agent_token_sign_ins SET access_expires_at = now() WHERE token_id = $1", [id]);
    expect((await tools(first.access_token)).status).toBe(401);
    await db.q("UPDATE agent_tokens SET expires_at = now() WHERE id = $1", [id]);
    expect((await tokensOf(await renew(grant.client_id, first.refresh_token))).error).toBe("invalid_grant");
    await db.q("DELETE FROM actors WHERE id = $1", [actor_id]);
    expect((await tokensOf(await renew(grant.client_id, first.refresh_token))).error).toBe("invalid_grant");
  });

  it("registration open to anyone is rate limited, capped, and forgotten when nothing came of it", async () => {
    const from = (ip: string) => app.request("/api/oauth/register", { method: "POST", headers: { "x-real-ip": ip, "content-type": "application/json" }, body: JSON.stringify({ client_name: "x", redirect_uris: ["https://x.example/cb"] }) });
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await from("203.0.113.9")).status);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
    expect((await from("203.0.113.10")).status).toBe(201);
    expect((await register({ client_name: "x".repeat(9000) })).status).toBe(400);
    await db.q("INSERT INTO oauth_clients(client_id, workspace_id, client_name, redirect_uris) SELECT 'fill' || g, $1, 'x', '{}' FROM generate_series(1, 200) g", [ws]);
    // Full: an unused one makes way, and the cap holds.
    expect((await register()).status).toBe(201);
    expect((await db.q<{ n: number }>("SELECT count(*)::int AS n FROM oauth_clients WHERE workspace_id = $1", [ws])).rows[0]!.n).toBe(200);
    await db.q("UPDATE oauth_clients SET created_at = now() - interval '2 days'");
    expect((await register()).status).toBe(201);
    expect((await db.q<{ n: number }>("SELECT count(*)::int AS n FROM oauth_clients WHERE client_id LIKE 'fill%'")).rows[0]!.n).toBe(0);
  });

  // One address for everyone is what a reverse proxy or `tailscale serve` leaves until it is told the real one.
  describe("strangers on the owner's own address", () => {
    const registered = async () => ((await (await register()).json()) as { client_id: string }).client_id;
    const waiting = async () => (await db.q<{ n: number }>("SELECT count(*)::int AS n FROM oauth_requests WHERE status = 'waiting'")).rows[0]!.n;
    const unknownRefresh = () => renew("ondc_x", `ondr_${randomBytes(32).toString("base64url")}.${randomBytes(32).toString("base64url")}`);

    it("ten waiting requests from one address do not keep the next one from signing in", async () => {
      const client_id = await registered();
      for (let i = 0; i < 10; i++) expect((await ask({}, client_id)).res.status).toBe(302);
      const grant = await allowed();
      const tokens = await tokensOf(await grant.collect());
      expect((await tools(tokens.access_token)).status).toBe(200);
      // The address still holds no more than ten: its own oldest made room.
      expect(await waiting()).toBeLessThanOrEqual(10);
    });

    it("an address at its cap drops its own, never one the owner opened", async () => {
      const mine = await ask();
      expect((await owner(mine.id)).status).toBe(200);
      const client_id = await registered();
      for (let i = 0; i < 15; i++) expect((await ask({}, client_id)).res.status).toBe(302);
      expect(await waiting()).toBe(10);
      expect((await owner(mine.id, allow())).status).toBe(200);
    });

    it("an address whose ten are all opened is refused, and the cap holds", async () => {
      const client_id = await registered();
      for (let i = 0; i < 10; i++) expect((await owner((await ask({}, client_id)).id)).status).toBe(200);
      expect((await ask({}, client_id)).res.status).toBe(503);
      expect(await waiting()).toBe(10);
    });

    it("sixty guesses do not stop a connected program renewing, or a new sign-in collecting", async () => {
      const grant = await allowed();
      const first = await tokensOf(await grant.collect());
      const next = await allowed();
      const guessed = [];
      for (let i = 0; i < 61; i++) guessed.push((await unknownRefresh()).status);
      expect(guessed.at(-1)).toBe(429);
      const second = await tokensOf(await renew(grant.client_id, first.refresh_token));
      expect((await tools(second.access_token)).status).toBe(200);
      expect((await next.collect()).status).toBe(200);
      // Past the limit a secret this server holds, presented under another program's name, answers like any guess.
      const wrong = await renew("ondc_other", second.refresh_token);
      const guess = await unknownRefresh();
      expect([wrong.status, await wrong.json()]).toEqual([guess.status, await guess.json()]);
      expect(wrong.status).toBe(429);
    });

    it("a secret the server holds has a limit of its own", async () => {
      const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
      const client_id = ((await (await register({ redirect_uris: [], grant_types: [GRANT] })).json()) as { client_id: string }).client_id;
      const { device_code } = (await (await post("device_authorization", { client_id, resource: resource() })).json()) as { device_code: string };
      const polls = [];
      for (let i = 0; i < 61; i++) polls.push((await post("token", { grant_type: GRANT, client_id, device_code })).status);
      expect(polls.indexOf(429)).toBe(60);
    });
  });

  it("input no server should choke on is a bad request", async () => {
    const client_id = ((await (await register()).json()) as { client_id: string }).client_id;
    const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
    const odd: Array<[string, () => Promise<Response>]> = [
      ["a broken client_id address", async () => (await ask({}, "https://[")).res],
      ["NUL in client_id", async () => (await ask({}, "ondc_\u0000")).res],
      ["NUL in a client_id address", async () => (await ask({}, "https://app.example/\u0000")).res],
      ["NUL in state", async () => (await ask({ state: "a\u0000b" }, client_id)).res],
      ["NUL in redirect_uris", () => register({ redirect_uris: ["https://a.example/\u0000"] })],
      ["NUL in the device client_id", async () => post("device_authorization", { client_id: "ondc_\u0000", resource: resource() })],
      ["NUL in the token client_id", async () => post("token", { grant_type: GRANT, client_id: "ondc_\u0000", device_code: "x" })],
    ];
    for (const [what, send] of odd) expect([what, (await send()).status]).toEqual([what, 400]);
  });

  it("polling while the owner has not answered never takes the workspace's event lock", async () => {
    const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
    const client_id = ((await (await register({ redirect_uris: [], grant_types: [GRANT] })).json()) as { client_id: string }).client_id;
    const started = (await (await post("device_authorization", { client_id, resource: resource() })).json()) as { device_code: string; user_code: string };
    const poll = async () => tokensOf(await post("token", { grant_type: GRANT, client_id, device_code: started.device_code }));
    const before = locks.n;
    for (let i = 0; i < 20; i++) expect(["authorization_pending", "slow_down"]).toContain((await poll()).error);
    expect(locks.n).toBe(before);
    const { id } = (await (await byCode(started.user_code)).json()) as { id: string };
    await owner(id, allow());
    const atAllow = locks.n;
    expect((await poll()).access_token).toBeTruthy();
    expect(locks.n).toBe(atAllow + 1);
  });

  it("a claimed name is shown cleaned and as unverified; a published description shows its real host", async () => {
    const reg = (await (await register({ client_name: "Good‮emaN\u0000 App" })).json()) as { client_id: string; client_name: string };
    expect(reg.client_name).toBe("GoodemaN App");
    const published = await ask({ redirect_uri: "http://127.0.0.1:4999/callback" }, DOCUMENT);
    expect(await (await owner(published.id)).json()).toMatchObject({ client_name: "Example App", client_site: "app.example", returns_to: { this_computer: true } });
  });

  it("never reads a client description from the local network", async () => {
    for (const url of ["https://127.0.0.1/c.json", "https://localhost/c.json", "https://[::1]/c.json", "https://192.168.1.1/c.json", "https://169.254.169.254/latest"]) {
      expect((await ask({}, url)).res.status).toBe(400);
    }
  });

  describe("a program with no browser (device flow)", () => {
    const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
    async function start() {
      const client_id = ((await (await register({ redirect_uris: [], grant_types: [GRANT] })).json()) as { client_id: string }).client_id;
      const started = (await (await post("device_authorization", { client_id, resource: resource(), scope: "read write" })).json()) as { device_code: string; user_code: string; verification_uri: string };
      return { client_id, ...started, poll: async () => tokensOf(await post("token", { grant_type: GRANT, client_id, device_code: started.device_code })) };
    }

    it("shows a link and a short code; after the owner types it, the program gets the same kind of tokens", async () => {
      const device = await start();
      expect(device.verification_uri).toBe(`${base}/?connect=code`);
      expect((await device.poll()).error).toBe("authorization_pending");
      expect((await device.poll()).error).toBe("slow_down");
      const found = (await (await byCode(` ${device.user_code.toLowerCase().replace("-", " ")} `)).json()) as { id: string };
      expect(await (await owner(found.id)).json()).toMatchObject({ kind: "device", returns_to: null, asked_access: "write" });
      expect(await (await owner(found.id, allow())).json()).toEqual({ redirect_to: null });
      await db.q("UPDATE oauth_requests SET last_polled_at = NULL");
      const tokens = await device.poll();
      expect((await tools(tokens.access_token)).status).toBe(200);
      const { id } = await connectionOf(tokens.access_token);
      expect((await device.poll()).error).toBe("invalid_grant"); // twice: someone else has the device code
      expect(await revoked(id)).toBe(true);
    });

    it("a named AI that was never turned on collects; a paused one waits and collects after resuming", async () => {
      const actor = await namedAi();
      const connect = async () => {
        const device = await start();
        const { id } = (await (await byCode(device.user_code)).json()) as { id: string };
        await owner(id, allow({ ai: { actor_id: actor } }));
        return device;
      };
      expect((await tools((await (await connect()).poll()).access_token)).status).toBe(200);
      const waiting = await connect();
      await pause(actor, false);
      expect((await waiting.poll()).error).toBe("temporarily_unavailable");
      await pause(actor, true);
      await db.q("UPDATE oauth_requests SET last_polled_at = NULL");
      expect((await tools((await waiting.poll()).access_token)).status).toBe(200);
    });

    it("a refused or expired one gets nothing; a wrong code finds nothing; only the owner can look", async () => {
      const refused = await start();
      const { id } = (await (await byCode(refused.user_code)).json()) as { id: string };
      await owner(id, { allow: false });
      expect((await refused.poll()).error).toBe("access_denied");
      const late = await start();
      await db.q("UPDATE oauth_requests SET expires_at = now() - interval '1 second'");
      expect((await late.poll()).error).toBe("expired_token");
      expect((await byCode(late.user_code)).status).toBe(404);
      expect((await byCode("BBBB-BBBB")).status).toBe(404);
      expect((await call("read", { user_code: "BBBB-BBBB" }, {})).status).toBe(401);
    });
  });

  describe("strangers filling the lists do not keep another address out", () => {
    // Each index is its own IPv6 /64: what one caller with an ordinary allocation cannot do, a botnet or a /48 can.
    // `caller` changes with each test, so one test's rate limits are not another's.
    const stranger = (i: number) => `2001:db8:${caller.toString(16)}:${(i + 1).toString(16)}::1`;
    const registerFrom = (ip: string) => app.request("/api/oauth/register", {
      method: "POST", headers: { "x-real-ip": ip, "content-type": "application/json" },
      body: JSON.stringify({ client_name: "stranger", redirect_uris: ["http://127.0.0.1:1/callback"] }),
    });
    const askFrom = (ip: string, client_id: string) => app.request(`/api/oauth/authorize?${new URLSearchParams({
      response_type: "code", client_id, redirect_uri: "http://127.0.0.1:4999/callback", resource: resource(),
      code_challenge: "A".repeat(43), code_challenge_method: "S256",
    })}`, { headers: { "x-real-ip": ip } });
    const idFrom = async (ip: string) => ((await (await registerFrom(ip)).json()) as { client_id: string }).client_id;
    const registrations = async () => (await db.q<{ n: number }>("SELECT count(*)::int AS n FROM oauth_clients WHERE workspace_id = $1", [ws])).rows[0]!.n;
    const waiting = async () => (await db.q<{ n: number }>("SELECT count(*)::int AS n FROM oauth_requests WHERE status = 'waiting'")).rows[0]!.n;
    const signsIn = async () => {
      const grant = await allowed();
      const tokens = await tokensOf(await grant.collect());
      expect((await tools(tokens.access_token)).status).toBe(200);
    };
    beforeEach(async () => { await db.q("DELETE FROM oauth_clients"); });

    it("a full registry drops an unused registration, never one with a connection or a waiting request", async () => {
      const connected = await allowed();
      await connected.collect();
      const pending = await ask();
      for (let i = 0; i < 205; i++) expect((await registerFrom(stranger(i))).status).toBe(201);
      expect(await registrations()).toBe(200);
      const kept = (await db.q<{ n: number }>("SELECT count(*)::int AS n FROM oauth_clients WHERE client_id = ANY($1)", [[connected.client_id, pending.client_id]])).rows[0]!.n;
      expect(kept).toBe(2);
      await signsIn();
    }, 60_000);

    it("a flood from a few addresses cannot push out the registration the owner just made", async () => {
      const mine = ((await (await register()).json()) as { client_id: string }).client_id;
      // Older than everything the flood adds: "the oldest goes" alone would take it.
      await db.q("UPDATE oauth_clients SET created_at = now() - interval '1 hour' WHERE client_id = $1", [mine]);
      for (let i = 0; i < 25; i++) for (let j = 0; j < 10; j++) await registerFrom(stranger(i));
      expect((await ask({}, mine)).res.status).toBe(302);
    }, 60_000);

    it("a full waiting list drops the oldest of the address holding the most, and the owner signs in", async () => {
      const client = await idFrom(stranger(999));
      for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) expect((await askFrom(stranger(i), client)).status).toBe(302);
      expect(await waiting()).toBe(100);
      await signsIn();
      expect(await waiting()).toBeLessThanOrEqual(100);
    }, 60_000);

    it("a request the owner has opened is not pushed out, however many addresses ask", async () => {
      const mine = await ask();
      expect((await owner(mine.id)).status).toBe(200);
      const client = await idFrom(stranger(999));
      for (let i = 0; i < 130; i++) expect((await askFrom(stranger(i), client)).status).toBe(302);
      expect(await waiting()).toBe(100);
      expect((await owner(mine.id, allow())).status).toBe(200);
    }, 60_000);

    it("an IPv6 /64 is one address for the limits", async () => {
      const within = (i: number) => `2001:db8:aaaa:bbbb:${i.toString(16)}:2:3:4`;
      const statuses = [];
      for (let i = 1; i <= 12; i++) statuses.push((await registerFrom(within(i))).status);
      expect(statuses.filter((s) => s === 429)).toHaveLength(2);
      const client = await idFrom(stranger(1));
      for (let i = 1; i <= 12; i++) expect((await askFrom(within(i), client)).status).toBe(302);
      expect(await waiting()).toBe(10);
      expect((await askFrom("2001:db8:aaaa:bbbc::1", client)).status).toBe(302);
      expect(await waiting()).toBe(11);
    });

    it("registrations arriving together stay within the cap", async () => {
      for (let i = 0; i < 199; i++) await registerFrom(stranger(i));
      // Open the connections first: one still being dialled would arrive after the others have finished.
      await Promise.all(Array.from({ length: 8 }, () => db.q("SELECT pg_sleep(0.05)")));
      await Promise.all(Array.from({ length: 8 }, (_, i) => registerFrom(stranger(300 + i))));
      expect(await registrations()).toBe(200);
    }, 60_000);
  });

  it("an IPv4 address written as IPv6 counts as that IPv4 address", async () => {
    const from = (ip: string) => app.request("/api/oauth/register", {
      method: "POST", headers: { "x-real-ip": ip, "content-type": "application/json" },
      body: JSON.stringify({ client_name: "x", redirect_uris: ["https://x.example/cb"] }),
    });
    for (let i = 0; i < 10; i++) await from("192.0.2.77");
    expect((await from("::ffff:192.0.2.77")).status).toBe(429);
    expect((await from("::ffff:192.0.2.78")).status).toBe(201);
  });

  it("a thief who renews again and again is found out when the program comes back", async () => {
    const grant = await allowed();
    const mine = await tokensOf(await grant.collect());
    let stolen = mine;
    for (let i = 0; i < 3; i++) stolen = await tokensOf(await renew(grant.client_id, stolen.refresh_token));
    const { id } = await connectionOf(stolen.access_token);
    expect((await tokensOf(await renew(grant.client_id, mine.refresh_token))).error).toBe("invalid_grant");
    expect(await revoked(id)).toBe(true);
    expect((await tools(stolen.access_token)).status).toBe(401);
  });

  it("a name of characters nobody can see is no name", async () => {
    for (const client_name of ["\u3164", "\u2800\u2800", " \u115f\uffa0 ", "\u034f\ufe0f"]) {
      expect((await register({ client_name })).status).toBe(400);
    }
    const named = (await (await register({ client_name: "Study \u2764\ufe0f" })).json()) as { client_name: string };
    expect(named.client_name).toBe("Study \u2764\ufe0f");
  });

  it("a malformed choice is a bad request, not a server error", async () => {
    const asked = await ask();
    for (const over of [{ space_ids: ["abc"] }, { space_ids: [1] }, { ai: undefined }, { ai: null }, { ai: "a1" }, { ai: {} }, { ai: { new_name: 1 } }, { ai: { actor_id: 1 } }]) {
      expect([over, (await owner(asked.id, allow(over))).status]).toEqual([over, 400]);
    }
  });

  it("a /token call that matches nothing does not take the workspace's event lock", async () => {
    const before = locks.n;
    const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
    const guesses: Record<string, string>[] = [
      { grant_type: "authorization_code", code: "nope" },
      { grant_type: GRANT, device_code: "nope" },
      { grant_type: "refresh_token", refresh_token: `ondr_${"a".repeat(43)}.${"b".repeat(43)}` },
    ];
    for (const guess of guesses) expect((await tokensOf(await post("token", { client_id: "ondc_x", ...guess }))).error).toBe("invalid_grant");
    expect(locks.n).toBe(before);
  });

  it("a pasted connection code works as before, and a token from another server is nothing", async () => {
    const agentId = (await db.q<{ id: string }>("INSERT INTO actors(workspace_id,name,type) VALUES($1,'Pasted','agent') RETURNING id", [ws])).rows[0]!.id;
    const code = (await createToken(agentId, { access: "read", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).plaintext;
    expect((await tools(code)).status).toBe(200);
    expect((await tools(`ondt_${randomBytes(32).toString("base64url")}`)).status).toBe(401);
  });
});
