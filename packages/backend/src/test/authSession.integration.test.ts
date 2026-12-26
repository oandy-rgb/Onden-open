// The sign-in a person holds (ASVS V3.3, V7): what its cookie says, what of it a page script can read, how long it lasts,
// what ends it and what can create one. The shipped `auth` and the assembled app over HTTP, on the compose default address
// (http). Isolated *_test database only.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import * as db from "../db.js";
import { cookiesOf } from "./helpers/cookies.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { createToken, generateRawToken } from "../services/agentTokens.js";
import { deleteWorkspaceActors, setWorkspaceOwner } from "./helpers/setOwner.js";

let ws: string;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));
const { auth } = await import("../auth.js");
const { app } = await import("../app.js");

const DAY = 24 * 3600_000;
/** A request only a signed-in person gets an answer to. */
const PREF = "/api/me/prefs/nav";

type Answer = { status: number; body: any; cookies: string[]; cookie: string };

async function call(path: string, init: { method?: string; cookie?: string; body?: unknown; origin?: string } = {}): Promise<Answer> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.origin) headers.origin = init.origin;
  const res = await app.request(path, { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const text = await res.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body, cookies: res.headers.getSetCookie(), cookie: cookiesOf(res) };
}

describe.skipIf(!isTestDatabase())("a person's sign-in", () => {
  let email = "", password = "", userId = "";

  const signIn = async (cookie?: string): Promise<Answer> => {
    const res = await call("/api/auth/sign-in/email", { cookie, body: { email, password } });
    expect(res.status).toBe(200);
    return res;
  };
  const works = async (cookie: string) => (await call(PREF, { cookie })).status;
  const sessions = async () => (await db.q<{ token: string; expiresAt: Date }>(`SELECT token, "expiresAt" FROM session WHERE "userId"=$1`, [userId])).rows;
  const allSessions = async () => (await db.q<{ n: string }>("SELECT count(*) AS n FROM session")).rows[0]!.n;

  beforeAll(async () => {
    await (await auth.$context).runMigrations();
    ws = (await db.q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Sign-in sessions',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    email = `${randomUUID()}@auth-session.test`;
    password = `Test-${randomUUID()}!`;
    userId = (await auth.api.signUpEmail({ body: { name: "Owner", email, password } })).user.id;
    const owner = (await db.q<{ id: string }>("INSERT INTO actors(workspace_id,name,type,external_id) VALUES($1,'Owner','human',$2) RETURNING id", [ws, userId])).rows[0]!.id;
    await setWorkspaceOwner(ws, owner);
  }, 30_000);
  afterAll(async () => { if (ws) await deleteWorkspaceActors(ws); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("the sign-in cookie is HttpOnly, SameSite=Lax, for the whole site and no other host", async () => {
    const { cookies } = await signIn();
    const session = cookies.find((c) => c.startsWith("better-auth.session_token="))!;
    expect(session).toMatch(/; HttpOnly/i);
    expect(session).toMatch(/; SameSite=Lax/i);
    expect(session).toMatch(/; Path=\//i);
    expect(session).not.toMatch(/; Domain=/i);
  });

  it("no answer of the sign-in routes carries a session token: it travels only in the cookie", async () => {
    const signedIn = await signIn();
    const answers = [
      signedIn,
      await call("/api/auth/sign-up/email", { body: { name: "Second", email: `${randomUUID()}@auth-session.test`, password } }),
      await call("/api/auth/get-session", { cookie: signedIn.cookie }),
      await call("/api/auth/list-sessions", { cookie: signedIn.cookie }),
    ];
    const tokens = (await db.q<{ token: string }>("SELECT token FROM session")).rows.map((r) => r.token);
    for (const answer of answers) {
      expect(answer.status).toBe(200);
      const said = JSON.stringify(answer.body);
      for (const token of tokens) expect(said).not.toContain(token);
    }
    // The answers still say who is signed in.
    expect(answers[2]!.body.user.email).toBe(email);
    expect(answers[2]!.body.session.expiresAt).toBeTruthy();
    expect(answers[3]!.body.length).toBeGreaterThan(0);
  });

  it("each sign-in gets a new token of 32 random characters that does not come from Math.random", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const before = new Set((await sessions()).map((s) => s.token));
    for (let i = 0; i < 5; i++) await signIn();
    const made = (await sessions()).map((s) => s.token).filter((t) => !before.has(t));
    expect(new Set(made).size).toBe(5);
    for (const token of made) expect(token).toMatch(/^[A-Za-z0-9]{32}$/);
    const keys = [generateRawToken(), generateRawToken()];
    expect(keys[0]).not.toBe(keys[1]);
    for (const key of keys) expect(Buffer.from(key.slice(key.indexOf("_") + 1), "base64url").length).toBe(32);
  });

  it("signing in again in the same browser ends the sign-in it replaces, and no other", async () => {
    const elsewhere = await signIn();
    const first = await signIn();
    const second = await signIn(first.cookie);
    expect(second.cookie).not.toBe(first.cookie);
    expect(await works(first.cookie)).toBe(401);
    expect(await works(second.cookie)).toBe(200);
    expect(await works(elsewhere.cookie)).toBe(200);
  });

  it("a sign-in that fails leaves the one the browser holds", async () => {
    const held = await signIn();
    expect((await call("/api/auth/sign-in/email", { cookie: held.cookie, body: { email, password: "not-the-password" } })).status).toBe(401);
    expect(await works(held.cookie)).toBe(200);
  });

  it("an unused sign-in stops after 7 days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { cookie } = await signIn();
    vi.setSystemTime(Date.now() + 7 * DAY + 60_000);
    expect(await works(cookie)).toBe(401);
  });

  // The server's row only: this test keeps sending the cookie itself. A browser drops its copy at the cookie's own
  // Max-Age unless an answer sets it again (authSession.ts).
  it("the server keeps a sign-in used within 7 days for 7 more from that use", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { cookie } = await signIn();
    const start = Date.now();
    vi.setSystemTime(start + 6 * DAY);
    expect(await works(cookie)).toBe(200);
    vi.setSystemTime(start + 12 * DAY);
    expect(await works(cookie)).toBe(200);
    vi.setSystemTime(start + 19 * DAY + 60_000);
    expect(await works(cookie)).toBe(401);
  });

  it("after signing out the old cookie is refused", async () => {
    const { cookie } = await signIn();
    expect(await works(cookie)).toBe(200);
    expect((await call("/api/auth/sign-out", { cookie, body: {} })).status).toBe(200);
    expect(await works(cookie)).toBe(401);
  });

  it("holding a sign-in is not enough to change the email, the password or the linked accounts", async () => {
    const mine = { email: `${randomUUID()}@auth-session.test`, password: `Test-${randomUUID()}!` };
    const { cookie } = await call("/api/auth/sign-up/email", { body: { name: "Account", ...mine } });
    const other = `${randomUUID()}@auth-session.test`, next = `New-${randomUUID()}`;
    const stored = async () => (await db.q<{ email: string }>(`SELECT email FROM "user" WHERE email = ANY($1)`, [[mine.email, other]])).rows.map((r) => r.email);
    const signsIn = async (pass: string) => (await call("/api/auth/sign-in/email", { body: { email: mine.email, password: pass } })).status;
    expect((await call("/api/auth/change-email", { cookie, body: { newEmail: other } })).status).toBe(400);
    expect((await call("/api/auth/update-user", { cookie, body: { email: other } })).status).toBe(400);
    expect((await call("/api/auth/change-password", { cookie, body: { newPassword: next } })).status).toBe(400);
    expect((await call("/api/auth/change-password", { cookie, body: { currentPassword: "not-the-password", newPassword: next } })).status).toBe(400);
    expect((await call("/api/auth/link-social", { cookie, body: { provider: "github" } })).status).toBe(404);
    expect((await call("/api/auth/unlink-account", { cookie, body: { providerId: "credential" } })).status).toBe(404);
    expect(await stored()).toEqual([mine.email]);
    expect(await signsIn(next)).toBe(401);
    // With the current password the same request goes through: the refusals above are about what was missing.
    expect((await call("/api/auth/change-password", { cookie, body: { currentPassword: mine.password, newPassword: next } })).status).toBe(200);
    expect(await signsIn(next)).toBe(200);
  });

  it("asking about or calling the sign-in routes without signing in creates no sign-in", async () => {
    const before = await allSessions();
    await call("/api/auth/get-session");
    await call("/api/auth/callback/github?code=x&state=made-up");
    await call("/api/auth/verify-email?token=made-up");
    await call(`/api/auth/sign-in/email?email=${encodeURIComponent(email)}&password=${encodeURIComponent(password)}`);
    expect(await allSessions()).toBe(before);
  });

  it("another site's page cannot sign a browser in", async () => {
    const before = await allSessions();
    const res = await call("/api/auth/sign-in/email", { origin: "https://evil.example", body: { email, password } });
    expect(res.status).toBe(403);
    expect(res.cookies).toEqual([]);
    expect(await allSessions()).toBe(before);
  });
});
