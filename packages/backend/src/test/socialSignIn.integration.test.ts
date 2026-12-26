// Signing in with GitHub or Google, through the sign-in as it ships (auth.ts) with both providers configured, against stand-ins for the two providers'
// endpoints: the state and PKCE of a round trip, who a returning account is, and which ID tokens are believed.
// SAFETY: only runs against a *_test database; skips otherwise.
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { cookiesOf } from "./helpers/cookies.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const ORIGIN = "http://localhost:8787";
const GOOGLE_CLIENT = "onden-test.apps.googleusercontent.com";
vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
vi.stubEnv("ONDEN_SIGNUP", "open"); // the sign-up rule is signupMode.test.ts's
vi.stubEnv("GITHUB_CLIENT_ID", "github-client");
vi.stubEnv("GITHUB_CLIENT_SECRET", "github-secret");
vi.stubEnv("GOOGLE_CLIENT_ID", GOOGLE_CLIENT);
vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
const { auth } = await import("../auth.js");

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KEY = { ...publicKey.export({ format: "jwk" }), kid: "stand-in", alg: "RS256", use: "sig" };
const someoneElses = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** An ID token as Google would sign it (the certificates below hold the matching key). */
function idToken(claims: { sub: string; email: string; aud?: string }, signedWith = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "RS256", kid: "stand-in", typ: "JWT" })}.${b64({ iss: "https://accounts.google.com", aud: GOOGLE_CLIENT, iat: now, exp: now + 600, email_verified: true, name: "Google person", ...claims })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), signedWith).toString("base64url")}`;
}

interface ProviderPerson { id: string; email: string; aud?: string; forged?: true }
/** Who the provider says is at the keyboard, and what the last code exchange sent. */
let atProvider: ProviderPerson;
let exchanges: URLSearchParams[];

async function providers(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  if (url === "https://www.googleapis.com/oauth2/v3/certs") return json({ keys: [KEY] });
  if (url === "https://oauth2.googleapis.com/token" || url === "https://github.com/login/oauth/access_token") {
    exchanges.push(new URLSearchParams(String(init?.body ?? "")));
    return json({ access_token: "access", token_type: "bearer", ...(url.includes("google") ? { id_token: idToken({ sub: atProvider.id, email: atProvider.email, aud: atProvider.aud ?? GOOGLE_CLIENT }, atProvider.forged ? someoneElses : privateKey) } : {}) });
  }
  if (url === "https://api.github.com/user") return json({ id: atProvider.id, login: "gh", name: "GitHub person", email: atProvider.email });
  if (url === "https://api.github.com/user/emails") return json([{ email: atProvider.email, primary: true, verified: true }]);
  throw new Error(`no stand-in for ${url}`);
}

type Provider = "github" | "google";

describe.skipIf(!isTestDatabase())("signing in with GitHub or Google", () => {
  beforeAll(async () => { await (await auth.$context).runMigrations(); }, 60_000);
  beforeEach(() => {
    vi.stubGlobal("fetch", providers);
    exchanges = [];
    atProvider = { id: randomUUID(), email: `${randomUUID()}@social.test` };
  });

  const post = (path: string, body: unknown, cookie = "") => auth.handler(new Request(`${ORIGIN}/api/auth${path}`, {
    method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
  }));
  /** What the button does: the address the browser is sent to, and the cookie that browser now holds. */
  async function start(provider: Provider) {
    const res = await post("/sign-in/social", { provider, callbackURL: "/" });
    expect(res.status).toBe(200);
    const to = new URL(((await res.json()) as { url: string }).url);
    return { provider, to, state: to.searchParams.get("state")!, cookie: cookiesOf(res) };
  }
  /** The provider sends the browser back. Who is then signed in, if anyone. */
  async function back(provider: Provider, state: string, cookie: string): Promise<string | null> {
    const res = await auth.handler(new Request(`${ORIGIN}/api/auth/callback/${provider}?code=${randomUUID()}&state=${encodeURIComponent(state)}`, { headers: cookie ? { cookie } : {} }));
    return (await auth.api.getSession({ headers: new Headers({ cookie: cookiesOf(res) }) }))?.user.id ?? null;
  }
  const signInAs = async (provider: Provider, person: ProviderPerson) => {
    atProvider = person;
    const s = await start(provider);
    return back(provider, s.state, s.cookie);
  };
  const newPerson = (): ProviderPerson => ({ id: randomBytes(8).readUInt32BE().toString(), email: `${randomUUID()}@social.test` });
  const accountsOf = async (userId: string) => (await q<{ providerId: string }>(`SELECT "providerId" FROM "account" WHERE "userId" = $1 ORDER BY 1`, [userId])).rows.map((r) => r.providerId);

  it.each(["github", "google"] as const)("%s: each round trip has its own state and S256 code challenge, its own return address, and proves the challenge when it redeems the code", async (provider) => {
    const first = await start(provider), second = await start(provider);
    expect(first.state.length).toBeGreaterThanOrEqual(32);
    expect(second.state).not.toBe(first.state);
    expect(first.to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(second.to.searchParams.get("code_challenge")).not.toBe(first.to.searchParams.get("code_challenge"));
    expect(first.to.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/${provider}`);
    expect(await back(provider, first.state, first.cookie)).not.toBeNull();
    const verifier = exchanges[0]!.get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(first.to.searchParams.get("code_challenge"));
  });

  it.each(["github", "google"] as const)("%s: a made-up state, a return in a browser that did not start it, and a state used before sign nobody in and redeem nothing", async (provider) => {
    const mine = await start(provider);
    const theirs = await start(provider);
    expect(await back(provider, "made-up-state-".repeat(3), mine.cookie)).toBeNull();
    expect(await back(provider, theirs.state, "")).toBeNull();
    expect(await back(provider, theirs.state, mine.cookie)).toBeNull();
    expect(exchanges).toEqual([]);
    expect(await back(provider, mine.state, mine.cookie)).not.toBeNull(); // the round trip itself works
    expect(await back(provider, mine.state, mine.cookie)).toBeNull();
    expect(exchanges).toHaveLength(1);
  });

  it.each(["github", "google"] as const)("%s: a returning account is known by the provider's id for it, not by its email", async (provider) => {
    const person = newPerson();
    const first = await signInAs(provider, person);
    expect(first).not.toBeNull();
    expect(await signInAs(provider, { ...person, email: `${randomUUID()}@social.test` })).toBe(first);
  });

  it("the same id at the other provider is another person", async () => {
    const person = newPerson();
    const atGithub = await signInAs("github", person);
    const atGoogle = await signInAs("google", { id: person.id, email: `${randomUUID()}@social.test` });
    expect(atGoogle).not.toBeNull();
    expect(atGoogle).not.toBe(atGithub);
  });

  it.each(["github", "google"] as const)("%s: an account with a password is not taken over by a provider that reports the same email", async (provider) => {
    const email = `${randomUUID()}@social.test`;
    const up = await auth.api.signUpEmail({ body: { name: "Password person", email, password: "a password of my own" } });
    expect(await signInAs(provider, { ...newPerson(), email })).toBeNull();
    expect(await accountsOf(up.user.id)).toEqual(["credential"]);
  });

  it("an ID token handed over by the page is refused, even a genuine one for this app: neither to sign in nor to add to an account", async () => {
    const person = newPerson();
    const token = idToken({ sub: person.id, email: person.email });
    const signedIn = await post("/sign-in/social", { provider: "google", idToken: { token } });
    expect(signedIn.status).toBe(404);
    expect(signedIn.headers.getSetCookie()).toEqual([]);
    expect((await q(`SELECT 1 FROM "user" WHERE email = $1`, [person.email])).rows).toEqual([]);

    const up = await auth.api.signUpEmail({ body: { name: "Linking", email: `${randomUUID()}@social.test`, password: "a password of my own" }, asResponse: true });
    const { user } = (await up.json()) as { user: { id: string; email: string } };
    const linked = await post("/link-social", { provider: "google", idToken: { token: idToken({ sub: person.id, email: user.email }) } }, cookiesOf(up));
    expect(linked.status).toBe(404);
    expect(await accountsOf(user.id)).toEqual(["credential"]);
  });

  it("an ID token issued to another app signs nobody in", async () => {
    const person = newPerson();
    expect(await signInAs("google", { ...person, aud: "another-app.apps.googleusercontent.com" })).toBeNull();
    expect((await q(`SELECT 1 FROM "user" WHERE email = $1`, [person.email])).rows).toEqual([]);
  });

  it("an ID token that Google's published keys did not sign signs nobody in", async () => {
    const person = newPerson();
    expect(await signInAs("google", { ...person, forged: true })).toBeNull();
    expect((await q(`SELECT 1 FROM "user" WHERE email = $1`, [person.email])).rows).toEqual([]);
  });
});
