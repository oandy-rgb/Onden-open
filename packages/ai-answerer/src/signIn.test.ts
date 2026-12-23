import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClient } from "./protocol.mjs";
import { connectionSource, signIn } from "./signIn.mjs";
import { signInName } from "./cli.mjs";

const SERVER = "https://onden.example";
let dir = "";
let file = "";
let asked: Array<{ url: string; body: string; auth: string | null }> = [];

/** A server that answers each path from a queue of [status, body]. */
function server(answers: Record<string, Array<[number, object]>>): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    asked.push({ url, body: String(init?.body ?? ""), auth: new Headers(init?.headers).get("authorization") });
    const [status, body] = answers[path]!.shift()!;
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}
const tokens = (n: number) => ({ access_token: `ondt_${n}`, refresh_token: `ondr_${n}`, expires_in: 3600 });

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "sign-in-")); file = join(dir, "ai.key"); asked = []; });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("signing in instead of pasting", () => {
  const device = () => server({
    "/api/oauth/register": [[201, { client_id: "c1" }]],
    "/api/oauth/device_authorization": [[200, { device_code: "d", user_code: "BCDF-GHJK", verification_uri: `${SERVER}/?connect=code`, expires_in: 600, interval: 5 }]],
    "/api/oauth/token": [[400, { error: "authorization_pending" }], [200, tokens(1)]],
  });

  it("shows the link and code, waits, and writes a file only the owner can read", async () => {
    const said: string[] = [];
    await signIn({ keyFile: file, baseUrl: SERVER, name: "box", out: (l) => said.push(l), fetch: device(), now: () => 1000, sleep: async () => {} });
    expect(said.join("\n")).toContain("BCDF-GHJK");
    expect(said.join("\n")).not.toContain("ondt_");
    expect((await stat(file)).mode & 0o077).toBe(0);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ server: SERVER, client_id: "c1", access_token: "ondt_1" });
  });

  it("says so when the owner refuses, and writes nothing", async () => {
    const fetch = server({
      "/api/oauth/register": [[201, { client_id: "c1" }]],
      "/api/oauth/device_authorization": [[200, { device_code: "d", user_code: "X", verification_uri: "v", expires_in: 600 }]],
      "/api/oauth/token": [[400, { error: "access_denied" }]],
    });
    await expect(signIn({ keyFile: file, baseUrl: SERVER, name: "box", out: () => {}, fetch, sleep: async () => {} })).rejects.toThrow("拒絕");
    await expect(stat(file)).rejects.toThrow();
  });

  it("renews before the secret stops and keeps the new one", async () => {
    await writeFile(file, JSON.stringify({ server: SERVER, client_id: "c1", ...tokens(1), expires_at: 100_000 }), { mode: 0o600 });
    const fetch = server({ "/api/oauth/token": [[200, tokens(2)]], "/api/mcp/sessions/pending": [[200, { sessions: [] }]] });
    const client = createClient({ baseUrl: SERVER, connectionCode: connectionSource({ keyFile: file, baseUrl: SERVER, fetch, now: () => 0 }), fetch });
    await client.pending(0);
    expect(asked[0]!.body).toContain("refresh_token=ondr_1");
    expect(asked[1]!.auth).toBe("Bearer ondt_2");
    expect(JSON.parse(await readFile(file, "utf8")).refresh_token).toBe("ondr_2");
  });

  it("a connection that was ended reads as a refused code; the secret never goes to another server", async () => {
    await writeFile(file, JSON.stringify({ server: SERVER, client_id: "c1", ...tokens(1), expires_at: 0 }), { mode: 0o600 });
    const fetch = server({ "/api/oauth/token": [[400, { error: "invalid_grant" }]] });
    await expect(connectionSource({ keyFile: file, baseUrl: SERVER, fetch })()).rejects.toMatchObject({ status: 401 });
    asked = [];
    await expect(connectionSource({ keyFile: file, baseUrl: "https://other.example", fetch })()).rejects.toMatchObject({ status: 401 });
    expect(asked).toEqual([]);
  });

  it("a pasted code is used as it is", async () => {
    await writeFile(file, "ondt_pasted\n", { mode: 0o600 });
    expect(await connectionSource({ keyFile: file, baseUrl: SERVER })()).toBe("ondt_pasted");
  });
});

it("names itself by tool and computer, for the person who allows it", () => {
  expect(signInName("codex", undefined, "書房電腦")).toBe("Codex CLI (書房電腦)");
  expect(signInName(undefined, "/usr/bin/claude", "vm")).toBe("Claude Code (vm)");
  expect(signInName(undefined, undefined, "vm")).toBe("回答程式 (vm)");
});
