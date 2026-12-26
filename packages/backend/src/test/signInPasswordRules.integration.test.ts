// The password rules of the sign-in as it ships (auth.ts), asked over the HTTP surface the app serves under /api/auth: how short and how long a password
// may be, that any characters are accepted, that it is compared whole, that changing it takes the current one, the limit on guesses, and how it is hashed.
// NODE_ENV is "production" here, as in the Dockerfile: the library only limits requests there.
// SAFETY: only runs against a *_test database; skips otherwise.
import { randomUUID, scryptSync } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { cookiesOf } from "./helpers/cookies.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const ORIGIN = "http://localhost:8787";
vi.stubEnv("NODE_ENV", "production");
vi.stubEnv("BETTER_AUTH_SECRET", "test-only-secret-".repeat(3));
vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
vi.stubEnv("ONDEN_SIGNUP", "open"); // the sign-up rule is signupMode.test.ts's
const { auth } = await import("../auth.js");

describe.skipIf(!isTestDatabase())("password rules of the shipped sign-in", () => {
  let lastAddress = 0;
  /** A client address no request has used: the limit on guesses is per address, and only the test of it wants to meet it. */
  const newAddress = () => `203.0.113.${++lastAddress}`;
  async function post(path: string, body: unknown, { cookie = "", address = newAddress() } = {}) {
    const res = await auth.handler(new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-real-ip": address, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    }));
    const text = await res.text();
    const answer = (text ? JSON.parse(text) : {}) as { code?: string };
    return { status: res.status, code: answer.code, cookie: cookiesOf(res) };
  }
  const newEmail = () => `${randomUUID()}@password-rules.test`;
  const signUp = (password: string, email = newEmail()) => post("/sign-up/email", { name: "Rules", email, password });
  const signIn = (email: string, password: string, from?: string) => post("/sign-in/email", { email, password }, { address: from ?? newAddress() });
  async function account(password: string) {
    const email = newEmail();
    const up = await signUp(password, email);
    expect(up.status).toBe(200);
    return { email, password, cookie: up.cookie };
  }

  beforeAll(async () => { await (await auth.$context).runMigrations(); }, 60_000);

  it("sign-up refuses 7 characters and accepts 8", async () => {
    expect(await signUp("abcdefg")).toMatchObject({ status: 400, code: "PASSWORD_TOO_SHORT" });
    expect((await signUp("abcdefgh")).status).toBe(200);
  });

  it("passwords of 64 and of 128 characters register and sign in; 129 is refused, not cut short", async () => {
    for (const length of [64, 128]) {
      const a = await account("long passphrase ".repeat(8).slice(0, length));
      expect(a.password).toHaveLength(length);
      expect((await signIn(a.email, a.password)).status).toBe(200);
    }
    expect(await signUp("x".repeat(129))).toMatchObject({ status: 400, code: "PASSWORD_TOO_LONG" });
    const a = await account("y".repeat(128));
    expect((await signIn(a.email, `${a.password}z`)).status).not.toBe(200);
  });

  it("any mix of characters is a password: no rule about kinds of characters", async () => {
    for (const password of ["aaaaaaaa", "00000000", "ABCDEFGH", "        ", "!@#$%^&*", "中文密碼也可以喔呀", "🙂🙂🙂🙂"]) {
      const a = await account(password);
      expect((await signIn(a.email, password)).status, JSON.stringify(password)).toBe(200);
    }
  });

  it("the password is compared as typed: case, outer spaces and the last character all count", async () => {
    const a = await account(`  Mixed Case ${"p".repeat(90)}Q  `);
    for (const other of [a.password.toLowerCase(), a.password.toUpperCase(), a.password.trim(), a.password.slice(0, -1), a.password.slice(0, 72)]) {
      expect((await signIn(a.email, other)).status, JSON.stringify(other)).toBe(401);
    }
    expect((await signIn(a.email, a.password)).status).toBe(200);
  });

  it("changing the password takes the current one and a new one within the same length rules", async () => {
    const a = await account("first password");
    const change = (body: object) => post("/change-password", body, { cookie: a.cookie });
    expect((await change({ newPassword: "second password" })).status).toBe(400);
    expect(await change({ currentPassword: "not the password", newPassword: "second password" })).toMatchObject({ status: 400, code: "INVALID_PASSWORD" });
    expect(await change({ currentPassword: a.password, newPassword: "short" })).toMatchObject({ status: 400, code: "PASSWORD_TOO_SHORT" });
    expect((await post("/change-password", { currentPassword: a.password, newPassword: "second password" })).status).toBe(401); // nobody signed in
    expect((await signIn(a.email, a.password)).status).toBe(200); // none of the refusals changed it
    expect((await change({ currentPassword: a.password, newPassword: "second password" })).status).toBe(200);
    expect((await signIn(a.email, a.password)).status).toBe(401);
    expect((await signIn(a.email, "second password")).status).toBe(200);
  });

  it("the fourth sign-in from one address within ten seconds is refused, even with the right password; another address is not", async () => {
    const a = await account("the right password");
    const guesser = newAddress();
    for (let i = 0; i < 3; i++) expect((await signIn(a.email, "a wrong guess", guesser)).status).toBe(401);
    expect((await signIn(a.email, a.password, guesser)).status).toBe(429);
    expect((await signIn(a.email, a.password)).status).toBe(200);
  });

  it("attempts add up while each comes under ten seconds after the last one let through; ten seconds without one starts the count again", async () => {
    const a = await account("the right password");
    const guesser = newAddress();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const after = async (seconds: number, password: string) => {
        vi.setSystemTime(Date.now() + seconds * 1000);
        return (await signIn(a.email, password, guesser)).status;
      };
      for (const seconds of [0, 9, 9]) expect(await after(seconds, "a wrong guess")).toBe(401);
      expect(await after(9, a.password)).toBe(429); // 27 seconds after the first
      expect(await after(1, a.password)).toBe(200); // ten after the third: a refused one does not move the clock
    } finally {
      vi.useRealTimers();
    }
  });

  // Not yet what current guidance asks for (V11.4.2 stays open): this keeps a library update from making new hashes weaker unseen.
  it("a new password hash is scrypt with N=16384, r=16, p=1, a 16-byte salt and a 64-byte key", async () => {
    const stored = await (await auth.$context).password.hash("hash parameters");
    const [salt, key] = stored.split(":");
    expect(salt).toMatch(/^[0-9a-f]{32}$/);
    expect(key).toBe(scryptSync("hash parameters", salt!, 64, { N: 16384, r: 16, p: 1, maxmem: 128 * 16384 * 16 * 2 }).toString("hex"));
  });
});
