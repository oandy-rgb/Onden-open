// What the server records about access (accessLog.ts, ASVS 5.0 V16.2.1, V16.3.1, V16.4.1): the assembled app, real
// better-auth accounts and a real agent token; isolated *_test database only.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import * as db from "../db.js";
import { Hono } from "hono";
import { authLibraryLog, requestLog } from "../accessLog.js";
import type { ActorCtx } from "../types.js";
import { createToken } from "../services/agentTokens.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { deleteWorkspaceActors, setWorkspaceOwner } from "./helpers/setOwner.js";

let ws: string;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));
const { auth } = await import("../auth.js");
// The suite runs without the request log; this file is about it, so the app is assembled as outside the suite.
vi.stubEnv("NODE_ENV", "development");
const { app } = await import("../app.js");
vi.unstubAllEnvs();

const FROM = "203.0.113.7";

describe.skipIf(!isTestDatabase())("the server's access records", () => {
  let lines: string[] = [];
  const email = `${randomUUID()}@access-log.test`;
  const password = `Secret-${randomUUID()}!`;
  let tokenId = "", token = "", ownerId = "";

  const send = (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", origin: "http://localhost:4321", "x-real-ip": FROM, ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const signIn = (pw: string, as = email) => send("/api/auth/sign-in/email", { method: "POST", body: { email: as, password: pw } });
  const signUp = async (as: string) => {
    const res = await send("/api/auth/sign-up/email", { method: "POST", body: { name: "Owner", email: as, password } });
    expect(res.status).toBe(200);
    return ((await res.json()) as { user: { id: string } }).user.id;
  };
  const cookieOf = (res: Response) => res.headers.getSetCookie().map((v) => v.split(";", 1)[0]).join("; ");
  const line = (part: string) => lines.filter((l) => l.includes(part));

  beforeAll(async () => {
    await (await auth.$context).runMigrations();
    ws = (await db.q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Access log',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    const userId = await signUp(email);
    ownerId = (await db.q<{ id: string }>("INSERT INTO actors(workspace_id,name,type,external_id) VALUES($1,'Owner','human',$2) RETURNING id", [ws, userId])).rows[0]!.id;
    await setWorkspaceOwner(ws, ownerId);
    const agentId = (await db.q<{ id: string }>("INSERT INTO actors(workspace_id,name,type) VALUES($1,'Agent','agent') RETURNING id", [ws])).rows[0]!.id;
    ({ id: tokenId, plaintext: token } = await createToken(agentId, { name: "reader", access: "read", issuedBy: ownerId, allowedTools: null, expiresAt: null, sessionId: null }));
  }, 30_000);
  afterAll(async () => { if (ws) await deleteWorkspaceActors(ws); });
  beforeEach(() => {
    lines = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(`${level} ${args.map((a) => (typeof a === "string" ? a : inspect(a))).join(" ")}`); });
    }
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("records an account created, sign-ins that succeed and fail, and sign-out, with no email, password or session token", async () => {
    const newEmail = `${randomUUID()}@access-log.test`;
    const userId = await signUp(newEmail);
    expect(line(`[auth] account created user=${userId}`)).toHaveLength(1);
    lines = [];

    const wrong = await signIn(`${password}-wrong`, newEmail);
    expect(wrong.status).toBe(401);
    const [refused] = line("[http] POST /api/auth/sign-in/email 401");
    expect(refused).toMatch(/^warn /);
    expect(refused).toContain(`ip=${FROM}`);
    expect(line("signed in")).toEqual([]);
    lines = [];

    const ok = await signIn(password, newEmail);
    expect(ok.status).toBe(200);
    expect(line(`[auth] signed in user=${userId} via=/sign-in/email ip=${FROM}`)).toHaveLength(1);
    const cookie = cookieOf(ok);
    const out = await send("/api/auth/sign-out", { method: "POST", headers: { cookie }, body: {} });
    expect(out.status).toBe(200);
    expect(line(`[auth] session ended user=${userId}`)).toHaveLength(1);

    const all = lines.join("\n");
    for (const secret of [newEmail, password, cookie.split("=")[1]!.split(".")[0]!]) expect(all).not.toContain(secret);
  });

  it("each request's line has its UTC time, the client's address and who asked, never the query or the token", async () => {
    const cookie = cookieOf(await signIn(password));
    lines = [];

    expect((await send("/api/me/prefs/nav?probe=words-searched", { headers: { cookie } })).status).toBe(200);
    const [person] = line("[http] GET /api/me/prefs/nav 200");
    expect(person).toMatch(/^log \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[http\] /);
    expect(person).toContain(`ip=${FROM} actor=${ownerId}`);

    await send("/api/me/prefs/nav", { headers: { authorization: `Bearer ${token}` } });
    expect(line(`token_id=${tokenId}`)).toHaveLength(1);
    const all = lines.join("\n");
    for (const secret of ["words-searched", token, email]) expect(all).not.toContain(secret);
  });

  it("records a refused request as a warning: not signed in, an unknown token, a write an agent's token does not allow", async () => {
    expect((await send("/api/me/prefs/nav")).status).toBe(401);
    expect((await send("/api/me/prefs/nav", { headers: { authorization: `Bearer ondt_${"A".repeat(43)}` } })).status).toBe(401);
    const write = await send("/api/me/prefs/nav", { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: { value: { order: ["tasks"], phone: 1 } } });
    expect(write.status).toBe(403);
    expect(line("warn ").filter((l) => l.includes("[http] GET /api/me/prefs/nav 401") && l.includes(`ip=${FROM}`))).toHaveLength(2);
    const [denied] = line("[http] PUT /api/me/prefs/nav 403");
    expect(denied).toMatch(/^warn /);
    expect(denied).toContain(`token_id=${tokenId}`);
    expect(lines.join("\n")).not.toContain("ondt_");
  });

  it("records a sign-in through another site that fails, which answers with a redirect, as a warning", async () => {
    const res = await send("/api/auth/callback/github?state=unknown&code=made-up-code");
    expect(res.status).toBe(302);
    const [failed] = line("[http] GET /api/auth/callback/github 302");
    expect(failed).toMatch(/^warn /);
    expect(lines.join("\n")).not.toContain("made-up-code");
  });

  it("the sign-in library's messages keep an Error and drop what was submitted", async () => {
    authLibraryLog("error", "Failed to create user", { email, password }, new Error("insert refused"), password);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[auth] Failed to create user err=Error: insert refused");
    expect(lines[0]).not.toContain(password);
    lines = [];

    // Some of the library's routes hand the Error over as the message itself.
    authLibraryLog("error", new Error("database went away"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("err=Error: database went away");
    lines = [];

    const submitted = `made-up-provider-${randomUUID()}`;
    await send("/api/auth/sign-in/social", { method: "POST", body: { provider: submitted } });
    expect(line("[auth] Provider not found")).toHaveLength(1);
    expect(lines.join("\n")).not.toContain(submitted);
  });

  it("a temporary session's requests are recorded by its session, not as the person", async () => {
    const session: ActorCtx = { id: randomUUID(), name: "Lab computer", type: "session", sessionScope: { sessionId: randomUUID(), openedBy: ownerId, expiresAt: new Date() } };
    const world = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    world.use("*", requestLog);
    world.get("/x", (c) => { c.set("actor", session); return c.text("ok"); });
    await world.request("/x");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`session_id=${session.sessionScope!.sessionId}`);
    expect(lines[0]).not.toContain("actor=");
  });

  it("a path or an address header cannot write a line of its own, or pose as another part of one", async () => {
    await send("/api/x%0A2026-01-01T00:00:00.000Z%20[auth]%20signed%20in%20user=1", { headers: { "x-real-ip": "1.2.3.4 actor=someone" } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("\n");
    expect(lines[0]).not.toContain("[auth] signed in");
    expect(lines[0]).not.toContain("actor=someone");
  });
});
