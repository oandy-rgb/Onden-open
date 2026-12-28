// External mode (external.mjs) against a stand-in server: the commands an external agent's schedule runs, one by one.
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main } from "./cli.mjs";
import { CONNECTION_CODE, SESSION_KEY, startFakeServer } from "./testing/fakeServer.mjs";

type Fake = Awaited<ReturnType<typeof startFakeServer>>;
let dir = "";
let keyFile = "";
let fake: Fake | null = null;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "external-test-"));
  keyFile = join(dir, "ai.key");
  await writeFile(keyFile, CONNECTION_CODE, { mode: 0o600 });
});
afterEach(async () => {
  await fake?.close();
  fake = null;
  await rm(dir, { recursive: true, force: true });
});

async function server(behaviour: Parameters<typeof startFakeServer>[0] = {}) {
  fake = await startFakeServer(behaviour);
  return fake!;
}

/** Run one external command as the agent would; returns the exit code and the one JSON line it printed. */
async function ext(args: string[], opts: { stdin?: string; now?: () => number; server?: string; flags?: string[] } = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  // The server and the state file come from the environment the owner installed, never from the arguments the agent writes.
  const env = { ONDEN_SERVER_URL: opts.server ?? fake!.url, ONDEN_AI_STATE_FILE: join(dir, "state.json") };
  const code = await main(["external", ...args, "--key-file", keyFile, "--wait", "0", ...(opts.flags ?? ["--name", "Muse"])], env, {
    out: (l) => lines.push(l), err: (l) => errors.push(l), readStdin: async () => opts.stdin ?? "", now: opts.now, sleep: async () => {},
  });
  return { code, json: lines.length ? JSON.parse(lines.join("\n")) : null, errors, printed: lines.join("\n") + errors.join("\n") };
}
const paths = (f: Fake) => f.requests.map((r: { method: string; path: string }) => `${r.method} ${r.path.split("?")[0]}`);

describe("external mode", () => {
  it("next → tools → call → finish answers one question, reporting the service name", async () => {
    const f = await server();
    const next = await ext(["next"]);
    expect(next.code).toBe(0);
    expect(next.json).toMatchObject({ id: "s1", instructions: "You answer in the note.", question: expect.stringContaining("What is due Friday?") });
    expect(Date.parse(next.json.answer_before)).toBeGreaterThan(Date.now());
    expect(f.requests[0].path).toContain("answerer_mode=external&answerer_name=Muse");

    expect((await ext(["tools"])).json).toEqual({ ok: true, tools: [{ name: "searchNodes", description: "Find notes" }] });
    const call = await ext(["call", "searchNodes", '{"query":"Friday"}']);
    expect(call.json).toEqual({ ok: true, result: { hits: [{ title: "Friday plan" }], query: "Friday" } });
    const finish = await ext(["finish"], { stdin: "Friday: the **plan**." });
    expect(finish.json).toEqual({ ok: true, status: "completed" });

    expect(paths(f)).toEqual([
      "GET /api/mcp/sessions/pending", "POST /api/mcp/sessions/s1/claim", "POST /api/mcp/sessions/s1/events",
      "GET /api/mcp/sessions/s1", "GET /api/mcp/tools",
      "GET /api/mcp/sessions/s1", "POST /api/mcp/sessions/s1/events", "POST /api/mcp/tools/searchNodes",
      "POST /api/mcp/sessions/s1/finish",
    ]);
    const events = f.requests.filter((r: { path: string }) => r.path.endsWith("/events")).map((r: { body: unknown }) => r.body);
    expect(events).toEqual([{ seq: 0, kind: "ack" }, { seq: 1, kind: "action", tool: "searchNodes" }]);
    expect(f.requests.at(-1)!.body).toEqual({ status: "completed", result_markdown: "Friday: the **plan**." });
    // The connection code only on pending and claim; the session key on everything after.
    for (const r of f.requests) expect(r.auth).toBe(`Bearer ${/pending|claim/.test(r.path) ? CONNECTION_CODE : SESSION_KEY}`);
    expect(((await stat(join(dir, "state.json"))).mode & 0o777).toString(8)).toBe("600");
    // The question is done: the next `next` looks for a new one.
    expect((await ext(["next"])).json).toEqual({ id: null });
  });

  it("a picture on the question is a private file next names, gone once the question is over", async () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
    for (const [end, stdin] of [["finish", "A cat."], ["fail", ""]] as const) {
      await server({ jpeg: bytes.toString("base64") });
      await rm(join(dir, "state.json"), { force: true });
      const next = await ext(["next"]);
      const path = next.json.image;
      expect(await readFile(path)).toEqual(bytes);
      expect(((await stat(path)).mode & 0o777).toString(8)).toBe("600");
      expect(next.json.instructions).toContain(path);
      expect(next.printed).not.toContain(bytes.toString("base64"));
      expect((await ext(["next"])).json).toEqual({ ...next.json, resumed: true });
      expect((await ext([end], { stdin })).json).toMatchObject({ ok: true });
      expect((await readdir(dir)).sort()).toEqual(["ai.key", "state.json"]);
      await fake!.close();
    }
  });

  it.each(["past its time", "cancelled"])("the picture of a question %s goes with it; the next question, without one, names none", async (how) => {
    const f = await server({ jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64") });
    const next = await ext(["next"]);
    if (how === "cancelled") f.state.status = "cancelled"; // only the next `next` finds out
    else await ext(["tools"], { now: () => Date.parse(next.json.answer_before) + 1 });
    f.state.jpeg = undefined;
    f.state.ids = ["s2"];
    const plain = await ext(["next"]);
    expect(plain.json).toMatchObject({ id: "s2", instructions: "You answer in the note." });
    expect(plain.json).not.toHaveProperty("image");
    expect((await readdir(dir)).sort()).toEqual(["ai.key", "state.json"]);
  });

  it("a second next before finishing prints the same question again without claiming another", async () => {
    const f = await server({ ids: ["s1", "s2"] });
    const first = await ext(["next"]);
    const again = await ext(["next"]);
    expect(again.json).toEqual({ ...first.json, resumed: true });
    expect(paths(f).filter((p: string) => p.endsWith("/claim"))).toHaveLength(1);
  });

  it("an answer the network could not carry is kept: the same finish can be run again", async () => {
    const f = await server({ finishFailures: 99 });
    await ext(["next"]);
    expect(await ext(["finish"], { stdin: "The answer." })).toMatchObject({ code: 2, json: { ok: false, error: "not_sent" } });
    f.state.finishFailures = 0;
    expect((await ext(["finish"], { stdin: "The answer." })).json).toEqual({ ok: true, status: "completed" });
    expect(f.requests.at(-1)!.body).toEqual({ status: "completed", result_markdown: "The answer." });
  });

  it("a question the person cancelled is not printed again by next; the next waiting one is", async () => {
    const f = await server();
    await ext(["next"]);
    f.state.status = "cancelled";
    f.state.ids = ["s2"];
    const again = await ext(["next"]);
    expect(again.json).toMatchObject({ id: "s2" });
    expect(again.json.resumed).toBeUndefined();
  });

  it("someone else claimed it: nothing to do", async () => {
    const f = await server({ claimStatus: 409 });
    expect(await ext(["next"])).toMatchObject({ code: 0, json: { id: null } });
    expect((await ext(["tools"])).json).toMatchObject({ ok: false, error: "no_question" });
    expect(paths(f).some((p: string) => p.endsWith("/events"))).toBe(false);
  });

  it("a busy AI (429) waits 10 s without asking the server again", async () => {
    const f = await server({ claimStatus: 429 });
    expect(await ext(["next"])).toMatchObject({ code: 2, json: { id: null, reason: "busy", retry_after_seconds: 10 } });
    const before = f.requests.length;
    expect((await ext(["next"])).json).toMatchObject({ id: null });
    expect(f.requests.length).toBe(before);
  });

  it("after the answer-before time every call is refused and the question is reported failed in time", async () => {
    const f = await server();
    const next = await ext(["next"]);
    const late = Date.parse(next.json.answer_before) + 1;
    const call = await ext(["call", "searchNodes", "{}"], { now: () => late });
    expect(call).toMatchObject({ code: 1, json: { ok: false, error: "deadline_passed" } });
    expect(paths(f)).not.toContain("POST /api/mcp/tools/searchNodes");
    expect(f.requests.at(-1)!).toMatchObject({ path: "/api/mcp/sessions/s1/finish", body: { status: "failed", fail_code: "timed_out" } });
    expect((await ext(["finish"], { stdin: "too late", now: () => late })).json).toMatchObject({ error: "no_question" });
  });

  it("answer-before keeps a margin before the server's deadline", async () => {
    await server({ deadlineInMs: 60_000 });
    const next = await ext(["next"]);
    expect(Date.parse(next.json.answer_before)).toBeLessThanOrEqual(Date.now() + 60_000 - 4_000);
  });

  it("a refused connection code waits a minute; a network failure 15 s", async () => {
    const f = await server({ pendingStatus: 401 });
    expect(await ext(["next"])).toMatchObject({ code: 2, json: { id: null, reason: "code_refused", retry_after_seconds: 60 } });
    const before = f.requests.length;
    expect((await ext(["next"])).json).toMatchObject({ id: null, retry_after_seconds: expect.any(Number) });
    expect(f.requests.length, "no second poll inside the wait").toBe(before);
    expect((await ext(["next"], { now: () => Date.now() + 61_000 })).json).toMatchObject({ reason: "code_refused" });
    // The same server, now gone (a state file only talks to the server it first used).
    await f.close();
    fake = { ...f, close: async () => {} } as Fake;
    expect((await ext(["next"], { now: () => Date.now() + 200_000 })).json).toMatchObject({ reason: "unreachable", retry_after_seconds: 15 });
  });

  it("finish with nothing on stdin reports failed; fail gives up; finish retries 3 times", async () => {
    const f = await server({ finishFailures: 2 });
    await ext(["next"]);
    expect((await ext(["finish"], { stdin: "  \n" })).json).toEqual({ ok: true, status: "failed" });
    expect(f.requests.filter((r: { path: string }) => r.path.endsWith("/finish")).map((r: { body: unknown }) => r.body))
      .toEqual(Array(3).fill({ status: "failed", fail_code: "agent_error" }));
    f.state.ids = ["s2"];
    await ext(["next"]);
    expect((await ext(["fail"])).json).toEqual({ ok: true, status: "failed" });
    expect(f.requests.at(-1)!).toMatchObject({ path: "/api/mcp/sessions/s2/finish", body: { status: "failed" } });
  });

  it("a question the person cancelled meanwhile is dropped at the next call", async () => {
    const f = await server();
    await ext(["next"]);
    f.state.status = "cancelled";
    expect((await ext(["call", "searchNodes", "{}"])).json).toMatchObject({ ok: false, error: "question_over" });
    expect(paths(f)).not.toContain("POST /api/mcp/tools/searchNodes");
    expect((await ext(["tools"])).json).toMatchObject({ error: "no_question" });
  });

  it("a state file other users can read is refused", async () => {
    await server();
    await writeFile(join(dir, "state.json"), "{}", { mode: 0o644 });
    const r = await ext(["next"]);
    expect(r.code).toBe(1);
    expect(r.errors.join("")).toContain("chmod 600");
  });

  it("always reports the external mode, with or without a name; --provider names the company", async () => {
    const f = await server();
    await ext(["next"], { flags: [] });
    expect(new URL(f.requests[0].path, "http://x").searchParams.get("answerer_mode")).toBe("external");
    await ext(["fail"], { flags: [] });
    f.state.ids = ["s2"];
    await ext(["next"], { flags: ["--name", "Muse", "--provider", "Meta"] });
    const query = new URL(f.requests.find((r: { path: string }) => r.path.includes("/s2/claim"))!.path, "http://x").searchParams;
    expect([query.get("answerer_mode"), query.get("answerer_name"), query.get("answerer_provider")]).toEqual(["external", "Muse", "Meta"]);
  });

  it("refuses a server or a state file given in the arguments, and sends nothing to that server", async () => {
    const f = await server();
    const elsewhere = await startFakeServer();
    try {
      for (const flags of [["--server", elsewhere.url], [`--server=${elsewhere.url}`], ["--state-file", join(dir, "other.json")]]) {
        const r = await ext(["next"], { flags });
        expect(r, flags.join(" ")).toMatchObject({ code: 1, json: { ok: false, error: "set_by_owner" } });
      }
      expect(elsewhere.requests).toEqual([]);
      expect(f.requests).toEqual([]);
      // Negative control: the same command without those arguments works.
      expect((await ext(["next"])).json).toMatchObject({ id: "s1" });
    } finally {
      await elsewhere.close();
    }
  });

  it("once a state file has a server it only talks to that one, even with no question held", async () => {
    const f = await server({ ids: [] });
    expect((await ext(["next"])).json).toEqual({ id: null });
    const elsewhere = await startFakeServer();
    try {
      const r = await ext(["next"], { server: elsewhere.url });
      expect(r).toMatchObject({ code: 1, json: { ok: false, error: "other_server" } });
      expect(elsewhere.requests).toEqual([]);
      expect((await ext(["next"])).json, "the pinned server still works").toEqual({ id: null });
      expect(f.requests.length).toBe(2);
    } finally {
      await elsewhere.close();
    }
  });

  it("a tool name that is not a plain name is refused before any call", async () => {
    const f = await server();
    await ext(["next"]);
    const before = f.requests.length;
    for (const tool of ["..", "a/b", "searchNodes?x=1", "1abc"]) {
      expect((await ext(["call", tool, "{}"])).json, tool).toMatchObject({ ok: false, error: "bad_tool" });
    }
    expect(f.requests.length).toBe(before);
  });

  it("a claim without a usable deadline is handed back failed, not left held", async () => {
    const f = await server({ noDeadline: true });
    const r = await ext(["next"]);
    expect(r.json).toEqual({ id: null });
    expect(f.requests.at(-1)!).toMatchObject({ path: "/api/mcp/sessions/s1/finish", body: { status: "failed", fail_code: "agent_error" } });
    expect((await ext(["tools"])).json).toMatchObject({ error: "no_question" });
  });

  it("help says the external mode is not watched", async () => {
    const lines: string[] = [];
    await main(["help"], {}, { out: (l) => lines.push(l) });
    expect(lines.join("\n")).toContain("外部模式不受看管");
  });
});
