import { beforeAll, describe, expect, it, vi } from "vitest";

// better-auth leaves its origin check off when it sees a test run; it decides while it starts, so it starts here as it
// does on a server.
vi.stubEnv("NODE_ENV", "production");
vi.stubEnv("TEST", "");
vi.stubEnv("BETTER_AUTH_SECRET", "only-for-this-test-0123456789abcdef");
const { auth } = await import("../auth.js");
const context = await auth.$context;
vi.unstubAllEnvs();

// A new caller address each time, or the sign-in limit answers before the check under test.
let caller = 0;
const signIn = (callbackURL: string) => auth.handler(new Request("http://localhost:8787/api/auth/sign-in/email", {
  method: "POST",
  headers: { "content-type": "application/json", origin: "http://localhost:4321", cookie: "a=b", "x-real-ip": `203.0.113.${++caller}` },
  body: JSON.stringify({ email: "nobody@example.com", password: "not-a-real-password", callbackURL }),
}));

// The sign-in library reads its tables before it looks at a request.
describe.skipIf(!/_test\b/.test(process.env.DATABASE_URL ?? ""))("the address sign-in may send the browser back to", () => {
  // The library's own tables, which a server creates as it starts.
  beforeAll(() => context.runMigrations());

  it.each([
    "https://evil.example/",
    "//evil.example/",
    "http://localhost.evil.example/",
    "http://localhost:4321@evil.example/",
    "/\\evil.example",
    "javascript:alert(1)",
  ])("refuses %s", async (url) => {
    const res = await signIn(url);
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/INVALID_CALLBACK_?URL/i);
  });

  it.each(["/", "http://localhost:4321/"])("accepts its own page %s", async (url) => {
    // The account does not exist, so a request that passes the address check is answered about the password.
    expect((await signIn(url)).status).toBe(401);
  });
});
