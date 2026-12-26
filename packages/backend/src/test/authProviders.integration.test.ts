// The sign-in a provider gives (ASVS V3.3, V7.6.2, V10.1.1): what its cookies say on an https address, which browser it signs
// in, and what of the provider's tokens reaches the page. The shipped `auth` and app, through GitHub; only the provider's own
// endpoints (token, profile) are answered here. Isolated *_test database only.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import * as db from "../db.js";
import { cookiesOf } from "./helpers/cookies.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { deleteWorkspaceActors } from "./helpers/setOwner.js";

process.env.BETTER_AUTH_URL = "https://onden.example";
process.env.GITHUB_CLIENT_ID = "github-client";
process.env.GITHUB_CLIENT_SECRET = "github-secret";
let ws: string;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));
const { auth } = await import("../auth.js");
const { app } = await import("../app.js");

/** What GitHub answers at its token endpoint. */
let tokenAnswer: Record<string, unknown> = {};
const githubEmail = `${randomUUID()}@providers.test`;
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
async function providerFetch(input: RequestInfo | URL): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  if (url === "https://github.com/login/oauth/access_token") return json(tokenAnswer);
  if (url === "https://api.github.com/user") return json({ id: githubEmail, login: "g", name: "G", email: githubEmail });
  if (url === "https://api.github.com/user/emails") return json([{ email: githubEmail, primary: true, verified: true }]);
  throw new Error(`unexpected fetch: ${url}`);
}

/** Press the GitHub button, then come back from GitHub with a code: what a browser does. `held` is a sign-in it already has. */
async function comeBack(opts: { dropStateCookie?: boolean; held?: string } = {}) {
  const started = await app.request("/api/auth/sign-in/social", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "github", callbackURL: "/" }) });
  const state = new URL(((await started.json()) as { url: string }).url).searchParams.get("state")!;
  const cookie = [opts.dropStateCookie ? "" : cookiesOf(started), opts.held ?? ""].filter(Boolean).join("; ");
  const back = await app.request(`/api/auth/callback/github?code=c&state=${encodeURIComponent(state)}`, { headers: cookie ? { cookie } : {} });
  const session = back.headers.getSetCookie().find((c) => c.startsWith("__Secure-better-auth.session_token=") && !/max-age=0/i.test(c));
  return { stateCookies: started.headers.getSetCookie(), session, cookie: cookiesOf(back) };
}

describe.skipIf(!isTestDatabase())("signing in through a provider", () => {
  const allSessions = async () => (await db.q<{ n: string }>("SELECT count(*) AS n FROM session")).rows[0]!.n;

  beforeAll(async () => {
    await (await auth.$context).runMigrations();
    ws = (await db.q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Providers',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    vi.stubGlobal("fetch", providerFetch);
  }, 30_000);
  afterAll(async () => { vi.unstubAllGlobals(); if (ws) await deleteWorkspaceActors(ws); });

  it("on https the sign-in cookies are Secure, HttpOnly and SameSite=Lax", async () => {
    tokenAnswer = { access_token: "github-access", token_type: "bearer" };
    const back = await comeBack();
    expect(back.session).toBeTruthy();
    const set = [...back.stateCookies, back.session!];
    expect(set.length).toBeGreaterThan(1);
    for (const cookie of set) {
      expect(cookie.startsWith("__Secure-")).toBe(true);
      expect(cookie).toMatch(/; Secure/i);
      expect(cookie).toMatch(/; HttpOnly/i);
      expect(cookie).toMatch(/; SameSite=Lax/i);
    }
  });

  it("coming back from a provider signs in only the browser that pressed its button", async () => {
    const before = await allSessions();
    tokenAnswer = { access_token: "github-access", token_type: "bearer" };
    const elsewhere = await comeBack({ dropStateCookie: true });
    expect(elsewhere.session).toBeUndefined();
    expect(await allSessions()).toBe(before);
    expect((await comeBack()).session).toBeTruthy();
  });

  it("coming back over a sign-in this browser holds ends that one on the server", async () => {
    tokenAnswer = { access_token: "github-access", token_type: "bearer" };
    const works = async (cookie: string) => (await app.request("/api/me/prefs/nav", { headers: { cookie } })).status;
    const first = await comeBack();
    expect(await works(first.cookie)).toBe(200);
    const second = await comeBack({ held: first.cookie });
    expect(await works(first.cookie)).toBe(401);
    expect(await works(second.cookie)).toBe(200);
  });

  it("the provider's access token stays on the server: no route gives it out", async () => {
    tokenAnswer = { access_token: "github-access-secret", refresh_token: "github-refresh-secret", token_type: "bearer" };
    const { cookie, session } = await comeBack();
    expect(session).toBeTruthy();
    // It is stored (so a route could have given it out).
    expect((await db.q(`SELECT 1 FROM account WHERE "accessToken"='github-access-secret'`)).rows.length).toBeGreaterThan(0);
    const headers = { cookie, "content-type": "application/json" };
    for (const path of ["get-access-token", "refresh-token"]) {
      const res = await app.request(`/api/auth/${path}`, { method: "POST", headers, body: JSON.stringify({ providerId: "github" }) });
      expect(res.status).toBe(404);
    }
    expect((await app.request("/api/auth/account-info", { headers })).status).toBe(404);
    for (const path of ["get-session", "list-accounts", "list-sessions"]) {
      const said = await (await app.request(`/api/auth/${path}`, { headers })).text();
      expect(said).not.toContain("github-access-secret");
      expect(said).not.toContain("github-refresh-secret");
    }
  });
});
