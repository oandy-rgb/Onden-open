// createAutosave's promises to the screens that use it (tag schema, view builder, website studio): what each
// document's status says, that flush answers honestly, and that a dropped or refused draft is never sent again.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutosave, type AutosaveStatus } from "../lib/data/autosave";
import { ApiError } from "../lib/api";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const accepted = async () => ({ status: "accepted" as const });
const queued = async () => ({ status: "queued" as const });
const refusedByServer = () => new ApiError(422, JSON.stringify({ error: "invalid" }));
const notStored = () => new TypeError("fetch failed");

/** A save that settles when the test says. */
function held() {
  let resolve!: (status?: "accepted" | "queued") => void, reject!: (error: unknown) => void;
  const promise = new Promise<{ status: "accepted" | "queued" }>((ok, no) => {
    resolve = (status = "accepted") => ok({ status });
    reject = no;
  });
  const save = vi.fn((_: { keepalive: boolean }) => promise);
  return { save, resolve, reject };
}

function setup() {
  const seen: AutosaveStatus[] = [];
  return { seen, autosave: createAutosave((status) => seen.push(status)) };
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe("what the screen is told", () => {
  it("one document goes idle, unsaved, saving, then what the server or queue said", async () => {
    const { seen, autosave } = setup();
    expect(autosave.statusOf("a")).toBe("idle");
    expect(autosave.isOpen("a")).toBe(false);
    const job = held();
    autosave.schedule("a", job.save, 100);
    expect(autosave.statusOf("a")).toBe("unsaved");
    expect(seen.at(-1)).toBe("unsaved");
    expect(autosave.isOpen("a")).toBe(true);
    await tick(100);
    expect(autosave.statusOf("a")).toBe("saving");
    expect(seen.at(-1)).toBe("saving");
    job.resolve("queued");
    await tick();
    expect(autosave.statusOf("a")).toBe("queued");
    expect(seen.at(-1)).toBe("queued");
    expect(autosave.isOpen("a")).toBe(false);
  });

  it("one document's failure says nothing about another, but the overall status says error", async () => {
    const { seen, autosave } = setup();
    autosave.schedule("bad", async () => { throw notStored(); }, 100);
    autosave.schedule("good", accepted, 100);
    await tick(100);
    expect(autosave.statusOf("bad")).toBe("error");
    expect(autosave.statusOf("good")).toBe("accepted");
    expect(seen.at(-1)).toBe("error");
    expect(autosave.isOpen("good")).toBe(false);
    expect(autosave.isOpen("bad")).toBe(true);
  });

  it("flush says false while a draft could not be saved, and true once it lands", async () => {
    const { autosave } = setup();
    let fail = true;
    const save = vi.fn(async () => { if (fail) throw notStored(); return { status: "accepted" as const }; });
    autosave.schedule("a", save, 100);
    expect(await autosave.flush()).toBe(false);
    fail = false;
    expect(await autosave.flush()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(autosave.statusOf("a")).toBe("accepted");
  });

  it("flush waits for a save already in flight", async () => {
    const { autosave } = setup();
    const job = held();
    autosave.schedule("a", job.save, 100);
    await tick(100);
    let done: boolean | undefined;
    void autosave.flush().then((value) => { done = value; });
    await tick();
    expect(done).toBeUndefined();
    job.resolve();
    await tick();
    expect(done).toBe(true);
  });

  it("leaving the page passes keepalive to a draft that has not gone out, and to one waiting its turn", async () => {
    const { autosave } = setup();
    const first = held(), second = held();
    autosave.schedule("a", first.save, 100);
    await tick(100);
    autosave.schedule("a", second.save, 100);
    await tick(100);
    expect(second.save).not.toHaveBeenCalled();
    void autosave.flush(true);
    expect(second.save).toHaveBeenCalledWith({ keepalive: true });
    first.resolve(); second.resolve();
    await tick(10_000);
    expect(second.save).toHaveBeenCalledTimes(1);
    expect(first.save).toHaveBeenCalledWith({ keepalive: false });
  });

  it("an earlier refusal does not stick once a newer save of the same document lands", async () => {
    const { autosave } = setup();
    autosave.schedule("a", async () => { throw refusedByServer(); }, 100);
    await tick(100);
    expect(autosave.statusOf("a")).toBe("error");
    autosave.schedule("a", accepted, 100);
    await tick(100);
    expect(autosave.statusOf("a")).toBe("accepted");
    expect(await autosave.flush()).toBe(true);
  });
});

describe("discard (the editor reloaded the current copy)", () => {
  it("drops the failed draft: no more error, and nothing is sent again", async () => {
    const { seen, autosave } = setup();
    const save = vi.fn(async () => { throw refusedByServer(); });
    autosave.schedule("a", save, 100);
    await tick(100);
    autosave.discard("a");
    expect(autosave.statusOf("a")).toBe("idle");
    expect(seen.at(-1)).toBe("idle");
    expect(autosave.isOpen("a")).toBe(false);
    expect(await autosave.flush()).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("drops a draft still waiting for its timer", async () => {
    const { autosave } = setup();
    const save = vi.fn(accepted);
    autosave.schedule("a", save, 100);
    autosave.discard("a");
    await tick(10_000);
    await autosave.flush();
    expect(save).not.toHaveBeenCalled();
    expect(autosave.isOpen("a")).toBe(false);
  });

  it("drops a draft waiting behind one in flight, and leaves that one to finish", async () => {
    const { autosave } = setup();
    const first = held();
    const second = vi.fn(accepted);
    autosave.schedule("a", first.save, 100);
    await tick(100);
    autosave.schedule("a", second, 100);
    await tick(100);
    autosave.discard("a");
    first.resolve();
    await tick(10_000);
    expect(second).not.toHaveBeenCalled();
    expect(autosave.statusOf("a")).toBe("accepted");
    expect(autosave.isOpen("a")).toBe(false);
  });

  it("does nothing to a draft that is already being sent, or to a document with none", async () => {
    const { autosave } = setup();
    autosave.discard("none");
    const job = held();
    autosave.schedule("a", job.save, 100);
    await tick(100);
    autosave.discard("a");
    expect(autosave.statusOf("a")).toBe("saving");
    job.reject(notStored());
    await tick();
    expect(autosave.statusOf("a")).toBe("error");
    expect(await autosave.flush()).toBe(false);
    expect(job.save).toHaveBeenCalledTimes(2);
  });

  it("a draft typed after a discard is saved", async () => {
    const { autosave } = setup();
    const first = held();
    const dropped = vi.fn(accepted), after = vi.fn(accepted);
    autosave.schedule("a", first.save, 100);
    await tick(100);
    autosave.schedule("a", dropped, 100);
    await tick(100);
    autosave.discard("a");
    autosave.schedule("a", after, 100);
    first.resolve();
    await tick(10_000);
    expect(dropped).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
  });
});

describe("supersede (the server refused a save made from an old copy)", () => {
  it("drops the waiting draft and the refused one, and ignores drafts until the current copy was read", async () => {
    const { seen, autosave } = setup();
    let release!: () => void;
    const reread = new Promise<void>((resolve) => { release = resolve; });
    const stale = held();
    const waiting = vi.fn(accepted), during = vi.fn(accepted), after = vi.fn(accepted);
    autosave.schedule("a", stale.save, 100);
    await tick(100);
    autosave.schedule("a", waiting, 100);
    autosave.supersede("a", reread);
    stale.reject(refusedByServer());
    autosave.schedule("a", during, 100);
    await tick(10_000);
    expect(await autosave.flush()).toBe(true);
    expect(stale.save).toHaveBeenCalledTimes(1);
    expect(waiting).not.toHaveBeenCalled();
    expect(during).not.toHaveBeenCalled();
    expect(autosave.statusOf("a")).toBe("idle");
    expect(seen.at(-1)).not.toBe("error");

    release();
    await tick();
    autosave.schedule("a", after, 100);
    await tick(100);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("drops an error already shown", async () => {
    const { seen, autosave } = setup();
    autosave.schedule("a", async () => { throw refusedByServer(); }, 100);
    await tick(100);
    autosave.supersede("a", Promise.resolve());
    expect(autosave.statusOf("a")).toBe("idle");
    expect(seen.at(-1)).toBe("idle");
    expect(autosave.isOpen("a")).toBe(false);
  });

  it("waits for every outstanding reread, even a failed one", async () => {
    const { autosave } = setup();
    let first!: () => void, second!: () => void;
    autosave.supersede("a", new Promise<void>((resolve) => { first = resolve; }));
    autosave.supersede("a", new Promise<void>((_, reject) => { second = () => reject(new Error("offline")); }));
    const early = vi.fn(accepted), late = vi.fn(accepted);
    first();
    await tick();
    autosave.schedule("a", early, 100);
    await tick(100);
    expect(early).not.toHaveBeenCalled();
    second();
    await tick();
    autosave.schedule("a", late, 100);
    await tick(100);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("leaves other documents alone", async () => {
    const { autosave } = setup();
    const other = vi.fn(accepted);
    autosave.schedule("b", other, 100);
    autosave.supersede("a", Promise.resolve());
    await tick(100);
    expect(other).toHaveBeenCalledTimes(1);
  });
});

describe("amend (a draft that is a set of changes)", () => {
  type Changes = Record<string, string>;
  const merge = (change: Changes) => (waiting: Changes | undefined): Changes => ({ ...waiting, ...change });

  it("sends every change made since the last send, once", async () => {
    const { autosave } = setup();
    const sent: Changes[] = [];
    const send = async (changes: Changes) => { sent.push(changes); return accepted(); };
    autosave.amend("a", merge({ x: "1" }), send, 100);
    autosave.amend("a", merge({ y: "2" }), send, 100);
    await tick(100);
    autosave.amend("a", merge({ z: "3" }), send, 100);
    await tick(100);
    expect(sent).toEqual([{ x: "1", y: "2" }, { z: "3" }]);
  });

  it("keeps changes that could not be stored, under anything newer, and sends them with the next", async () => {
    const { autosave } = setup();
    const sent: Changes[] = [];
    let fail = true;
    const send = async (changes: Changes) => { if (fail) throw notStored(); sent.push(changes); return queued(); };
    autosave.amend("a", merge({ x: "old", y: "kept" }), send, 100);
    await tick(100);
    expect(autosave.statusOf("a")).toBe("error");
    fail = false;
    autosave.amend("a", merge({ x: "new" }), send, 100);
    await tick(100);
    expect(sent).toEqual([{ x: "new", y: "kept" }]);
    expect(autosave.statusOf("a")).toBe("queued");
  });

  it("a change typed while its save is on the way wins over that save's copy when the save fails", async () => {
    const { autosave } = setup();
    const sent: Changes[] = [];
    let failFirst!: (error: unknown) => void;
    const send = (changes: Changes) => {
      sent.push(changes);
      if (sent.length === 1) return new Promise<{ status: "accepted" }>((_, reject) => { failFirst = reject; });
      return accepted();
    };
    autosave.amend("a", merge({ x: "old", y: "kept" }), send, 100);
    await tick(100);
    autosave.amend("a", merge({ x: "new" }), send, 100);
    failFirst(notStored());
    await tick(100);
    expect(sent.at(-1)).toEqual({ x: "new", y: "kept" });
  });

  it("flush retries changes that could not be stored", async () => {
    const { autosave } = setup();
    const sent: Changes[] = [];
    let fail = true;
    const send = async (changes: Changes) => { if (fail) throw notStored(); sent.push(changes); return accepted(); };
    autosave.amend("a", merge({ x: "1" }), send, 100);
    await tick(100);
    fail = false;
    expect(await autosave.flush()).toBe(true);
    expect(sent).toEqual([{ x: "1" }]);
  });

  it("does not send a set the server refused again, but does send what was changed afterwards", async () => {
    const { autosave } = setup();
    const sent: Changes[] = [];
    let refuse = true;
    const send = async (changes: Changes) => { sent.push(changes); if (refuse) throw refusedByServer(); return accepted(); };
    autosave.amend("a", merge({ x: "bad" }), send, 100);
    await tick(100);
    expect(await autosave.flush()).toBe(false); // the retry stays an error
    expect(sent).toEqual([{ x: "bad" }]);
    expect(autosave.statusOf("a")).toBe("error");
    refuse = false;
    autosave.amend("a", merge({ y: "good" }), send, 100);
    await tick(100);
    expect(sent).toEqual([{ x: "bad" }, { y: "good" }]);
    expect(autosave.statusOf("a")).toBe("accepted");
  });

  it("does not put an older set back when a later one already went out beside it", async () => {
    const { autosave } = setup();
    const sent: Changes[] = [];
    let failFirst!: (error: unknown) => void;
    const send = (changes: Changes) => {
      sent.push(changes);
      if (sent.length === 1) return new Promise<{ status: "accepted" }>((_, reject) => { failFirst = reject; });
      return accepted();
    };
    autosave.amend("a", merge({ x: "old" }), send, 100);
    await tick(100);
    autosave.amend("a", merge({ x: "new" }), send, 100);
    void autosave.flush(true);
    await tick();
    failFirst(notStored());
    await tick();
    autosave.amend("a", merge({ z: "later" }), send, 100);
    await tick(100);
    expect(sent).toEqual([{ x: "old" }, { x: "new" }, { z: "later" }]);
  });

  it("forgets unsent changes when the copy they came from was refused", async () => {
    const { autosave } = setup();
    const sent: Changes[] = [];
    const send = async (changes: Changes) => { sent.push(changes); return accepted(); };
    autosave.amend("a", merge({ x: "stale" }), send, 100);
    let release!: () => void;
    autosave.supersede("a", new Promise<void>((resolve) => { release = resolve; }));
    autosave.amend("a", merge({ y: "typed over the old copy" }), send, 100);
    release();
    await tick();
    autosave.amend("a", merge({ z: "fresh" }), send, 100);
    await tick(100);
    expect(sent).toEqual([{ z: "fresh" }]);
  });
});

describe("what one document's answers say about it", () => {
  it("another document in flight does not make this one busy", async () => {
    const { autosave } = setup();
    const job = held();
    autosave.schedule("a", job.save, 100);
    await tick(100);
    expect(autosave.statusOf("b")).toBe("idle");
    expect(autosave.isOpen("b")).toBe(false);
    job.resolve();
  });

  it("an older answer arriving late does not replace what the newer one said", async () => {
    const { autosave } = setup();
    const older = held(), newer = held();
    autosave.schedule("a", older.save, 100);
    await tick(100);
    autosave.schedule("a", newer.save, 100);
    void autosave.flush(true);
    newer.resolve("queued");
    await tick();
    older.resolve("accepted");
    await tick();
    expect(autosave.statusOf("a")).toBe("queued");
  });

  it("an older success does not clear the newer refusal, also once a next draft replaces the refused one", async () => {
    const { seen, autosave } = setup();
    const older = held(), newer = held();
    autosave.schedule("a", older.save, 100);
    await tick(100);
    autosave.schedule("a", newer.save, 100);
    void autosave.flush(true);
    newer.reject(refusedByServer());
    await tick();
    older.resolve();
    await tick();
    autosave.schedule("a", accepted, 100);
    expect(autosave.statusOf("a")).toBe("error");
    expect(seen.at(-1)).toBe("error");
    await tick(100);
    expect(autosave.statusOf("a")).toBe("accepted");
  });
});

describe("superseded drafts never go out", () => {
  it("a draft already due and waiting behind the save in flight is not sent", async () => {
    const { autosave } = setup();
    const stale = held();
    const waiting = vi.fn(accepted);
    autosave.schedule("a", stale.save, 100);
    await tick(100);
    autosave.schedule("a", waiting, 100);
    await tick(100);
    autosave.supersede("a", Promise.resolve());
    stale.reject(refusedByServer());
    await tick(10_000);
    expect(waiting).not.toHaveBeenCalled();
    expect(autosave.isOpen("a")).toBe(false);
    expect(await autosave.flush()).toBe(true);
  });

  it("the refused save alone is forgotten: flushing does not send it again", async () => {
    const { seen, autosave } = setup();
    const stale = held();
    autosave.schedule("a", stale.save, 100);
    await tick(100);
    autosave.supersede("a", Promise.resolve());
    stale.reject(refusedByServer());
    await tick();
    expect(autosave.isOpen("a")).toBe(false);
    expect(seen.at(-1)).not.toBe("error");
    expect(await autosave.flush()).toBe(true);
    expect(stale.save).toHaveBeenCalledTimes(1);
  });
});
