// The thread around a program: one run at a time, the newest inputs win, and a run that does not come back is ended.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "./runner";
import type { RunResult } from "./interpret";
import type { FromWorker, ToWorker } from "./worker";

class FakeWorker {
  sent: ToWorker[] = [];
  terminated = false;
  onmessage: ((event: { data: FromWorker }) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage(message: ToWorker) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  say(data: FromWorker) { this.onmessage?.({ data }); }
}

// runner.ts's two limits.
const KILL_MS = 3000;
const LOAD_MS = 20_000;
const drawn: RunResult = { ok: true, frame: { items: [], controls: [] } };
let workers: FakeWorker[];
let results: RunResult[];
const program = () => createProgram("say(1)", (r) => results.push(r), () => { const w = new FakeWorker(); workers.push(w); return w as unknown as Worker; });

beforeEach(() => { vi.useFakeTimers(); workers = []; results = []; });
afterEach(() => vi.useRealTimers());

describe("createProgram", () => {
  it("starts no thread until the first update", () => {
    program();
    expect(workers).toHaveLength(0);
  });

  it("sends the newest inputs only, one run at a time", () => {
    const p = program();
    p.update({ n: 1 });
    workers[0].say({ ready: true });
    p.update({ n: 2 });
    p.update({ n: 3 });
    expect(workers[0].sent.map((m) => m.inputs)).toEqual([{ n: 1 }]);
    workers[0].say({ result: drawn });
    expect(workers[0].sent.map((m) => m.inputs)).toEqual([{ n: 1 }, { n: 3 }]);
  });

  it("ends a thread whose run does not come back, and starts a new one next time", () => {
    const p = program();
    p.update({});
    workers[0].say({ ready: true });
    vi.advanceTimersByTime(KILL_MS);
    expect(workers[0].terminated).toBe(true);
    expect(results).toEqual([{ ok: false, reason: "time" }]);
    p.update({});
    expect(workers).toHaveLength(2);
  });

  it("ends the thread after a failed run", () => {
    program().update({});
    workers[0].say({ ready: true });
    workers[0].say({ result: { ok: false, reason: "memory" } });
    expect(workers[0].terminated).toBe(true);
  });

  it("says so when the interpreter does not load", () => {
    program().update({});
    vi.advanceTimersByTime(LOAD_MS);
    expect(results).toEqual([{ ok: false, reason: "unavailable" }]);
  });

  it("answers nothing after stop", () => {
    const p = program();
    p.update({});
    workers[0].say({ ready: true });
    p.stop();
    expect(workers[0].terminated).toBe(true);
    vi.advanceTimersByTime(LOAD_MS);
    expect(results).toEqual([]);
  });
});
