// When the browser worker saves its database (src/browser/saveLoop.ts), with fake time, fake files and a fake store.
// "writes" are the saves the store took (a whole image or a change record); "copies" the times the loop took something
// from the database's files.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeSaveState } from "@onden/markdown";
import { createSerialQueue } from "../browser/queue.js";
import { COMPACT_IDLE_MS, createSaveLoop, IDLE_BEFORE_SAVE_MS, MAX_UNSAVED_CHANGES, MAX_UNSAVED_MS, savingJobRunner } from "../browser/saveLoop.js";
import { imageDue, type SnapshotStore, type StoredSizes } from "../browser/snapshotStore.js";
import type { FileChange } from "../browser/fileFormats.js";

type Written = { kind: "image" | "change"; label: string; journalSeq: number };

function setup(options: { kind?: SnapshotStore["kind"]; writeFails?: () => boolean; failure?: () => Error; hold?: () => Promise<void>; recordBytes?: number; imageBytes?: number; hasImage?: boolean; beforeImage?: () => Promise<void> } = {}) {
  let mark = 1;
  const writes: Written[] = [];
  const states: BridgeSaveState[] = [];
  let copies = 0;
  let taken = 0;
  // `hasImage`: the store already holds an image (a later start), so saves are change records from the first one.
  const sizes: StoredSizes = { image: options.hasImage ? (options.imageBytes ?? 64 * 1024 * 1024) : null, records: 0, broken: false };
  const store: SnapshotStore = {
    kind: options.kind ?? "opfs",
    read: async () => undefined,
    async writeImage(_image, meta) {
      await options.hold?.();
      if (options.writeFails?.()) { sizes.broken = true; throw options.failure?.() ?? new Error("full"); }
      writes.push({ kind: "image", label: `image-${writes.length + 1}`, journalSeq: meta.journalSeq });
      Object.assign(sizes, { image: options.imageBytes ?? 64 * 1024 * 1024, records: 0, broken: false });
    },
    async appendChange(change, meta) {
      await options.hold?.();
      if (options.writeFails?.() || sizes.broken || sizes.image === null) { sizes.broken = true; throw options.failure?.() ?? new Error("full"); }
      writes.push({ kind: "change", label: change.ops[0]?.path ?? "", journalSeq: meta.journalSeq });
      sizes.records += options.recordBytes ?? 1000;
      return options.recordBytes ?? 1000;
    },
    sizes: () => ({ ...sizes }),
    clear: async () => {},
  };
  const queue = createSerialQueue();
  const loop = createSaveLoop({
    queue,
    store,
    files: {
      pendingBytes: () => 1000,
      takeChange: (): FileChange => { copies++; taken++; return { ops: [{ op: "mkdir", path: `/taken-${taken}` }], files: [] }; },
      image: () => { copies++; return { parts: [], bytes: 1 }; },
    },
    writeMark: async () => String(mark),
    report: (state) => states.push(state),
    meta: () => ({ journalSeq: mark, schema: "x" }),
    ...(options.beforeImage ? { beforeImage: options.beforeImage } : {}),
  });
  return { loop, queue, writes, states, sizes, write: () => { mark++; }, mark: () => mark, copies: () => copies };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("a background job's writes (savingJobRunner)", () => {
  it("count as unsaved once the job ends, and are saved a moment later; run through the bare queue (as before), nobody noticed them", async () => {
    const bare = setup();
    await bare.queue.run(() => bare.loop.afterJob()); // the mark as the worker starts
    await bare.queue.run(async () => { bare.write(); });
    expect(bare.loop.state().unsaved).toBe(false);
    await vi.advanceTimersByTimeAsync(MAX_UNSAVED_MS * 2);
    expect(bare.writes).toEqual([]);

    const t = setup();
    await t.queue.run(() => t.loop.afterJob());
    await savingJobRunner(t.queue, t.loop)(async () => { t.write(); });
    expect(t.loop.state().unsaved).toBe(true);
    await vi.advanceTimersByTimeAsync(IDLE_BEFORE_SAVE_MS + 10);
    expect(t.writes.length).toBe(1);
    expect(t.loop.state().unsaved).toBe(false);
  });
});

describe("save loop", () => {
  it("saves a moment after the last change, not before", async () => {
    const t = setup();
    await t.loop.afterJob(); // the first look only learns the starting mark
    t.write();
    await t.loop.afterJob();
    expect(t.loop.state().unsaved).toBe(true);
    await vi.advanceTimersByTimeAsync(IDLE_BEFORE_SAVE_MS - 1);
    expect(t.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(t.writes).toHaveLength(1);
    expect(t.loop.state()).toMatchObject({ unsaved: false, failed: false, store: "opfs" });
    expect(t.loop.state().lastSavedAt).not.toBeNull();
  });

  it("after stop() nothing is written, and a copy being written finishes first (start over must not be undone by a late save)", async () => {
    let release!: () => void;
    const t = setup({ hold: () => new Promise<void>((resolve) => { release = resolve; }) });
    await t.loop.afterJob();
    t.write();
    await t.loop.afterJob();
    await vi.advanceTimersByTimeAsync(IDLE_BEFORE_SAVE_MS + 10); // the copy is being written, held by the store
    let stopped = false;
    const stopping = t.loop.stop().then(() => { stopped = true; });
    await vi.advanceTimersByTimeAsync(50);
    expect(stopped).toBe(false); // waits for the write in flight
    release();
    await stopping;
    expect(t.writes).toHaveLength(1);
    t.write();
    await t.loop.afterJob();
    t.loop.markUnsaved();
    await vi.advanceTimersByTimeAsync(MAX_UNSAVED_MS + 1_000);
    expect(t.writes).toHaveLength(1); // later changes are not saved
  });

  it("a whole image already past the start of its job when stop(\"damaged\") is called is not written (a damaged database must not replace the kept copy)", async () => {
    // The damage check stops the loop from outside the queue while a save job is running: here, during the checkpoint before the image.
    let stopping: Promise<void> | undefined;
    const t = setup({ beforeImage: async () => { stopping = t.loop.stop("damaged"); } });
    await t.loop.afterJob();
    t.write();
    await t.loop.afterJob();
    await t.loop.flush(); // no image stored yet: this save is a whole image
    await stopping;
    expect(stopping).toBeDefined();
    expect(t.writes).toEqual([]);
    expect(t.loop.state()).toMatchObject({ failed: true, unsaved: true });
  });

  it("a flush after stop() writes nothing, nor one that was waiting in the queue when stop() was called (a file the screen said was not kept: worker.ts joinFile)", async () => {
    let failing = true;
    const t = setup({ writeFails: () => failing });
    await t.loop.afterJob();
    t.write();
    await t.loop.afterJob();
    // the job that takes the file in: its own save fails, then a flush (the page being hidden) is asked for while the job still holds the queue
    let waiting!: Promise<void>;
    await t.queue.run(async () => {
      await t.loop.flushInJob();
      expect(t.loop.state()).toMatchObject({ unsaved: true, failed: true });
      waiting = t.loop.flush();
      await t.loop.stop();
    });
    failing = false; // the browser would store again
    await waiting;
    await t.loop.flush();
    await vi.advanceTimersByTimeAsync(MAX_UNSAVED_MS + 1_000);
    expect(t.writes).toHaveLength(0);
    expect(t.loop.state().unsaved).toBe(true);
  });

  it("markUnsaved makes a copy due even though the write mark did not move (a first open)", async () => {
    const t = setup();
    await t.loop.afterJob();
    t.loop.markUnsaved();
    expect(t.loop.state().unsaved).toBe(true);
    await vi.advanceTimersByTimeAsync(IDLE_BEFORE_SAVE_MS + 10);
    expect(t.writes).toHaveLength(1);
    expect(t.loop.state().unsaved).toBe(false);
  });

  it("does not write a copy when nothing was written to the database", async () => {
    const t = setup();
    await t.loop.afterJob();
    await t.loop.afterJob();
    await vi.advanceTimersByTimeAsync(MAX_UNSAVED_MS * 2);
    expect(t.writes).toHaveLength(0);
    expect(t.loop.state().unsaved).toBe(false);
  });

  it("keeps typing from postponing the save for ever: at most MAX_UNSAVED_MS of changes are unsaved", async () => {
    const t = setup();
    await t.loop.afterJob();
    for (let elapsed = 0; elapsed < MAX_UNSAVED_MS + 1_000; elapsed += 1_000) {
      t.write();
      await t.loop.afterJob();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(t.writes.length).toBeGreaterThanOrEqual(1);
  });

  it("a copy is not made to wait behind a backlog of requests: the timer's save goes ahead of the waiting jobs", async () => {
    const t = setup();
    await t.loop.afterJob();
    let release!: () => void;
    const backlog: Array<Promise<void>> = [];
    // One request is running and 50 more are waiting, as when a script sends them without waiting for answers.
    backlog.push(t.queue.run(() => new Promise<void>((resolve) => { release = resolve; })));
    for (let i = 0; i < 50; i++) backlog.push(t.queue.run(async () => { t.write(); await t.loop.afterJob(); await new Promise((r) => setTimeout(r, 400)); }));
    t.write();
    await t.loop.afterJob();
    release();
    // 50 waiting jobs of 400 ms each are 20 s of work; the copy (due after MAX_UNSAVED_MS) must not wait for the last of them.
    await vi.advanceTimersByTimeAsync(MAX_UNSAVED_MS + 1_000);
    expect(t.writes.length).toBeGreaterThanOrEqual(1);
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all(backlog);
  });

  it("with writes that never pause, the last copy is never older than MAX_UNSAVED_MS plus one request and one copy", async () => {
    const t = setup();
    await t.loop.afterJob();
    const saveTimes: number[] = [Date.now()]; // a gap is measured from the moment the writes start
    let stop = false;
    const lane = async () => { while (!stop) { await t.queue.run(async () => { t.write(); await t.loop.afterJob(); await new Promise((r) => setTimeout(r, 300)); }); } };
    const lanes = Array.from({ length: 100 }, lane); // 100 requests always waiting
    for (let elapsed = 0; elapsed < 60_000; elapsed += 500) {
      await vi.advanceTimersByTimeAsync(500);
      if (t.loop.state().lastSavedAt !== null && saveTimes[saveTimes.length - 1] !== t.loop.state().lastSavedAt) saveTimes.push(t.loop.state().lastSavedAt!);
    }
    stop = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all(lanes);
    expect(saveTimes.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < saveTimes.length; i++) expect(saveTimes[i] - saveTimes[i - 1]).toBeLessThanOrEqual(MAX_UNSAVED_MS + 1_000);
  });

  it("with a write every 200 ms and a copy that takes 800 ms, copies come about every MAX_UNSAVED_MS, not back to back and not rarer", async () => {
    const t = setup({ hasImage: true, hold: () => new Promise<void>((resolve) => { setTimeout(resolve, 800); }) });
    await t.loop.afterJob();
    for (let elapsed = 0; elapsed < 60_000; elapsed += 200) {
      t.write();
      await t.queue.run(() => t.loop.afterJob());
      await vi.advanceTimersByTimeAsync(200);
    }
    // 60 s: about one save per MAX_UNSAVED_MS plus the 800 ms write; many more would be the loop saving all the time, fewer a
    // gap above the limit.
    expect(t.writes.length).toBeGreaterThanOrEqual(Math.floor(60_000 / (MAX_UNSAVED_MS + 1_000)));
    expect(t.writes.length).toBeLessThanOrEqual(Math.ceil(60_000 / MAX_UNSAVED_MS) + 1);
  });

  it("makes a copy once MAX_UNSAVED_CHANGES changes are not in one, long before the time limit (the log a reopen must replay stays short)", async () => {
    const t = setup();
    await t.loop.afterJob();
    for (let i = 0; i < MAX_UNSAVED_CHANGES + 1; i++) { t.write(); await t.loop.afterJob(); }
    await vi.advanceTimersByTimeAsync(0);
    expect(t.writes).toHaveLength(1);
  });

  it("a store that refuses is not asked for a whole copy after every change past the limit: once per MAX_UNSAVED_CHANGES, and a moment after the next change", async () => {
    const t = setup({ writeFails: () => true });
    await t.loop.afterJob();
    for (let i = 0; i < MAX_UNSAVED_CHANGES * 3; i++) { t.write(); await t.loop.afterJob(); await vi.advanceTimersByTimeAsync(0); }
    expect(t.copies()).toBe(3);
    expect(t.loop.state()).toMatchObject({ unsaved: true, failed: true });
    t.write();
    await t.loop.afterJob();
    await vi.advanceTimersByTimeAsync(IDLE_BEFORE_SAVE_MS + 10); // the idle timer still tries again
    expect(t.copies()).toBe(4);
  });

  it("flushInJob, called inside a queue job (a restore holding the queue), makes the copy there and returns only once the store has it", async () => {
    const t = setup();
    await t.loop.afterJob();
    await t.queue.run(async () => {
      t.write(); // the restore's changes
      await t.loop.afterJob();
      expect(t.loop.state().unsaved).toBe(true);
      await t.loop.flushInJob(); // would wait for itself for ever if it went through the queue again
      expect(t.writes).toHaveLength(1);
      expect(t.loop.state()).toMatchObject({ unsaved: false, failed: false });
    });
    await vi.advanceTimersByTimeAsync(IDLE_BEFORE_SAVE_MS * 3);
    expect(t.writes).toHaveLength(1); // and nothing is left to save afterwards
  });

  it("flush saves right away (the page is hidden or closing) and does nothing when nothing is unsaved", async () => {
    const t = setup();
    await t.loop.afterJob();
    await t.loop.flush();
    expect(t.writes).toHaveLength(0);
    t.write();
    await t.loop.afterJob();
    await t.loop.flush();
    expect(t.writes).toHaveLength(1);
    expect(t.loop.state().unsaved).toBe(false);
  });

  it("says so when the store refuses, keeps the changes marked unsaved, and recovers on the next try", async () => {
    let fail = true;
    const t = setup({ writeFails: () => fail });
    await t.loop.afterJob();
    t.write();
    await t.loop.afterJob();
    await t.loop.flush();
    expect(t.loop.state()).toMatchObject({ unsaved: true, failed: true });
    fail = false;
    await t.loop.flush();
    expect(t.loop.state()).toMatchObject({ unsaved: false, failed: false });
    expect(t.writes).toHaveLength(1);
  });

  it("says it is full only when the browser says there is no room (the program kept on the device gives way only then)", async () => {
    let fail = true;
    let name = "InvalidStateError";
    const t = setup({ writeFails: () => fail, failure: () => Object.assign(new Error("refused"), { name }) });
    await t.loop.afterJob();
    t.write();
    await t.loop.afterJob();
    await t.loop.flush();
    expect(t.loop.state().full).toBeUndefined();
    name = "QuotaExceededError";
    await t.loop.flush();
    expect(t.loop.state()).toMatchObject({ failed: true, full: true });
    fail = false;
    await t.loop.flush();
    expect(t.loop.state().full).toBeUndefined();
  });

  it("is not 'saved' while the copy is still being written, nor for changes made during the write", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const t = setup({ hold: () => gate });
    await t.loop.afterJob();
    t.write();
    await t.loop.afterJob();
    const flushing = t.loop.flush();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.loop.state().unsaved).toBe(true); // the store has not got it yet
    t.write();
    await t.loop.afterJob(); // an edit while the copy is on its way
    release();
    await flushing;
    expect(t.writes).toHaveLength(1);
    expect(t.loop.state().unsaved).toBe(true); // the copy did not include that edit
    await vi.advanceTimersByTimeAsync(IDLE_BEFORE_SAVE_MS + 10);
    expect(t.writes).toHaveLength(2);
    expect(t.loop.state().unsaved).toBe(false);
  });

  it("the first save is a whole image (the store has none); the saves after it are change records", async () => {
    const t = setup();
    await t.loop.afterJob();
    for (let i = 0; i < 3; i++) { t.write(); await t.loop.afterJob(); await t.loop.flush(); }
    expect(t.writes.map((w) => w.kind)).toEqual(["image", "change", "change"]);
    expect(t.loop.state()).toMatchObject({ unsaved: false, failed: false, lastCopyBytes: 1000 });
  });

  it("after a change record could not be written, the next save is a whole image (the records no longer lead to the database)", async () => {
    let fail = false;
    const t = setup({ writeFails: () => fail });
    await t.loop.afterJob();
    t.write(); await t.loop.afterJob(); await t.loop.flush(); // the image
    t.write(); await t.loop.afterJob();
    fail = true;
    await t.loop.flush();
    expect(t.loop.state()).toMatchObject({ unsaved: true, failed: true });
    fail = false;
    await t.loop.flush();
    expect(t.writes.map((w) => w.kind)).toEqual(["image", "image"]);
    expect(t.loop.state()).toMatchObject({ unsaved: false, failed: false });
    t.write(); await t.loop.afterJob(); await t.loop.flush();
    expect(t.writes.map((w) => w.kind)).toEqual(["image", "image", "change"]);
  });

  it("records reach the store in the order they were taken, even when the first one is slow to write", async () => {
    let release!: () => void;
    let slow = false;
    const t = setup({ hold: () => (slow ? new Promise<void>((resolve) => { release = resolve; }) : Promise.resolve()) });
    await t.loop.afterJob();
    t.write(); await t.loop.afterJob(); await t.loop.flush(); // the image
    slow = true;
    t.write(); await t.loop.afterJob();
    const first = t.loop.flush(); // taken now, its write held
    await vi.advanceTimersByTimeAsync(5);
    slow = false;
    t.write(); await t.loop.afterJob();
    const second = t.loop.flush(); // taken after the first, must be written after it
    await vi.advanceTimersByTimeAsync(5);
    expect(t.writes.map((w) => w.label)).toEqual(["image-1"]);
    release();
    await Promise.all([first, second]);
    expect(t.writes.map((w) => w.label)).toEqual(["image-1", "/taken-1", "/taken-2"]);
  });

  it("records that have grown big are folded into a new image only once the page has been quiet for COMPACT_IDLE_MS", async () => {
    // Each record is a quarter of the image: after one, an image is due "soon".
    const t = setup({ imageBytes: 64 * 1024 * 1024, recordBytes: 16 * 1024 * 1024 });
    await t.loop.afterJob();
    t.write(); await t.loop.afterJob(); await t.loop.flush(); // the image
    t.write(); await t.loop.afterJob(); await t.loop.flush(); // a big record
    expect(imageDue(t.sizes, 0)).toBe("soon");
    // Typing goes on: every change starts the quiet wait again, so no image yet.
    for (let i = 0; i < 4; i++) { await vi.advanceTimersByTimeAsync(COMPACT_IDLE_MS - 1_000); t.write(); await t.loop.afterJob(); }
    expect(t.writes.filter((w) => w.kind === "image")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(COMPACT_IDLE_MS + IDLE_BEFORE_SAVE_MS + 100);
    expect(t.writes.map((w) => w.kind).slice(-1)).toEqual(["image"]);
    expect(t.writes.filter((w) => w.kind === "image")).toHaveLength(2);
    expect(t.loop.state()).toMatchObject({ unsaved: false, failed: false });
  });

  it("with no place to keep a copy it reports that and never claims a save", async () => {
    const t = setup({ kind: "none" });
    await t.loop.afterJob();
    t.write();
    await t.loop.afterJob();
    await t.loop.flush();
    expect(t.writes).toHaveLength(0);
    expect(t.loop.state()).toMatchObject({ store: "none", lastSavedAt: null });
  });
});
