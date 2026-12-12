import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runLoop } from "./loop.mjs";
import { ProtocolError } from "./protocol.mjs";
import { desktopNotify, REFUSED_NOTICE } from "./notify.mjs";
import { createStateRecorder, readState } from "./stateFile.mjs";
import { readConnectionCode, writeConnectionCode } from "./keyFile.mjs";
import { main } from "./cli.mjs";

const adapter = { id: "x", label: "x", detect: async () => ({ ok: true as const, command: "x" }), run: async () => ({ ok: false as const, reason: "empty" as const }) };

/** Runs the loop over scripted poll results ("refused" → 401, "ok" → no questions) and counts the notifications. */
async function runScript(script: Array<"refused" | "ok">) {
  const controller = new AbortController();
  let notified = 0;
  const client = { pending: async () => {
    const next = script.shift();
    if (next === undefined) { controller.abort(); return []; }
    if (next === "refused") throw new ProtocolError(401, "unauthorized");
    return [];
  } };
  await runLoop({ client: client as never, adapter, baseUrl: "http://127.0.0.1:1", signal: controller.signal, sleep: async () => {}, now: (() => { let t = 0; return () => (t += 5000); })(), onRefusedStreak: () => { notified++; } });
  return notified;
}

describe("a refused key is told once per streak", () => {
  it("three refusals in a row: one notification", async () => {
    expect(await runScript(["refused", "refused", "refused"])).toBe(1);
  });
  it("a poll that gets through clears the streak: the next refusal notifies again", async () => {
    expect(await runScript(["refused", "refused", "ok", "refused"])).toBe(2);
  });
  it("never refused: no notification (negative control)", async () => {
    expect(await runScript(["ok", "ok"])).toBe(0);
  });
  it("a notification that throws does not stop the loop", async () => {
    const controller = new AbortController();
    let polls = 0;
    const client = { pending: async () => { if (++polls > 3) { controller.abort(); return []; } throw new ProtocolError(403, "forbidden"); } };
    await runLoop({ client: client as never, adapter, baseUrl: "http://127.0.0.1:1", signal: controller.signal, sleep: async () => {}, onRefusedStreak: () => { throw new Error("no tool"); } });
    expect(polls).toBe(4);
  });
});

describe("desktopNotify", () => {
  it("uses notify-send on Linux and osascript on macOS, with the plain-words notice", async () => {
    const calls: Array<[string, string[]]> = [];
    const run = async (file: string, args: string[]) => { calls.push([file, args]); };
    await desktopNotify(REFUSED_NOTICE, { platform: "linux", run });
    await desktopNotify(REFUSED_NOTICE, { platform: "darwin", run });
    expect(calls.map(([file]) => file)).toEqual(["notify-send", "osascript"]);
    expect(calls[0]![1].join(" ")).toContain("設定 › AI");
  });
  it("does nothing on Windows and never throws when the tool is missing", async () => {
    const calls: string[] = [];
    await desktopNotify(REFUSED_NOTICE, { platform: "win32", run: async (file) => { calls.push(file); } });
    expect(calls).toEqual([]);
    await expect(desktopNotify(REFUSED_NOTICE, { platform: "linux", run: async () => { throw new Error("ENOENT"); } })).resolves.toBeUndefined();
  });
});

describe("state file and status", () => {
  it("records the state with the time it began, keeping the first time while it repeats", async () => {
    const dir = await mkdtemp(join(tmpdir(), "state-"));
    const path = join(dir, "s", "state.json");
    let tick = 0;
    const record = createStateRecorder(path, () => new Date(Date.UTC(2026, 11, 2, 0, 0, tick++)));
    await record("refused"); await record("refused");
    const first = await readState(path);
    expect(first?.state).toBe("refused");
    await record("waiting");
    expect((await readState(path))?.since).not.toBe(first?.since);
    expect(await readState(join(dir, "none.json"))).toBeNull();
  });
  it("status prints refused and since when, and says where to get a new key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "state-"));
    await createStateRecorder(join(dir, "onden-ai-answerer", "state.json"))("refused");
    const lines: string[] = [];
    const code = await main(["status"], { XDG_STATE_HOME: dir } as never, { out: (l) => lines.push(l), err: (l) => lines.push(l) });
    expect(lines.join("\n")).toMatch(/連線碼被拒絕（.+ 起）/);
    expect(lines.join("\n")).toContain("設定 › AI");
    expect(code).not.toBe(0);
  });
});

describe("rekey", () => {
  it("replaces the code in place with owner-only permissions, and the answerer reads the new one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "key-"));
    const file = join(dir, "key");
    await writeFile(file, "old-code\n", { mode: 0o600 });
    const lines: string[] = [];
    const code = await main(["rekey", "--key-file", file], {} as never, { out: (l) => lines.push(l), err: (l) => lines.push(l), readCode: async () => "  ondt_new_code \n" });
    expect(code).toBe(0);
    expect(await readConnectionCode(file)).toBe("ondt_new_code");
    expect((await stat(file)).mode & 0o077).toBe(0);
    expect(lines.join("\n")).not.toContain("ondt_new_code");
  });
  it("refuses an empty or broken code and leaves the old file alone (negative control)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "key-"));
    const file = join(dir, "key");
    await writeFile(file, "old-code\n", { mode: 0o600 });
    await expect(writeConnectionCode(file, "   ")).rejects.toThrow();
    await expect(writeConnectionCode(file, "two words")).rejects.toThrow();
    expect((await readFile(file, "utf8")).trim()).toBe("old-code");
  });
});
