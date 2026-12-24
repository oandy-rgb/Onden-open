// The browser app's damage check (src/browser/integrityCheck.ts) and what happens when it finds damage
// (src/browser/integrityWatch.ts): on a real PGlite with about 400 notes, a sound database is called sound (no false alarm),
// one whose index or table file was overwritten on purpose is called damaged, and once damage is found the good copy in the
// store is never replaced.
//
// The damaged databases are made the way damage reaches a browser: the saved copy (dumpDataDir's tar) has bytes of one of
// its files changed, and is then opened. Which bytes is random: INTEGRITY_SEED=<n> repeats a run (the seed is printed).
import "fake-indexeddb/auto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { nextTurn } from "../backgroundJobs.js";
import { onHeldConnection, openPglite } from "../dbPglite.js";
import { checkDatabase, checkSavedDatabase, type RunSlice } from "../browser/integrityCheck.js";
import {
  checkIsDue, CHECK_EVERY_MS, createIntegrityWatch, damageRefusal, FIRST_LOOK_AFTER_MS, LOOK_EVERY_MS, memoryIntegrityMarks, openIntegrityMarks, QUIET_BEFORE_CHECK_MS,
} from "../browser/integrityWatch.js";
import { createSerialQueue } from "../browser/queue.js";
import { memoryIsStored, createSaveLoop } from "../browser/saveLoop.js";
import type { CopyMeta, SnapshotStore } from "../browser/snapshotStore.js";
import { seedFrom } from "./helpers/propsConfig.js";

const SEED = seedFrom("INTEGRITY_SEED");
console.log(`[integrity] seed=${SEED} (INTEGRITY_SEED=${SEED} repeats this run)`);
/** mulberry32: small, seeded, good enough to pick offsets. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = seeded(SEED);

const NOTES = 400;
const PAGE = 8192;

/** A slice straight on a PGlite of its own (nothing else uses it). */
const sliceOn = (database: PGlite): RunSlice => (work) => work(onHeldConnection(database));

/** A tar entry's bytes, found by the end of its name (PGlite's tar names start with its own folder). */
function tarEntry(tar: Uint8Array, nameEnd: string): { start: number; size: number } {
  const text = (from: number, length: number) => new TextDecoder().decode(tar.subarray(from, from + length)).replace(/\0.*$/s, "");
  for (let at = 0; at + 512 <= tar.length;) {
    const name = text(at, 100);
    if (!name) break;
    const prefix = text(at + 345, 155);
    const size = parseInt(text(at + 124, 12).trim() || "0", 8);
    const full = prefix ? `${prefix}/${name}` : name;
    if (full.endsWith(`/${nameEnd}`) || full === nameEnd) return { start: at + 512, size };
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${nameEnd} is not in the copy`);
}

/** Overwrites 16 bytes (more than any alignment padding, so they always hit data) in page `page` of the file, inside
 *  [from, to) of that page as `range` picks it from the page header. */
function damage(tar: Uint8Array, file: string, page: number, range: (header: DataView) => [number, number]): Uint8Array {
  const out = tar.slice();
  const entry = tarEntry(out, file);
  expect(entry.size).toBeGreaterThanOrEqual((page + 1) * PAGE);
  const pageStart = entry.start + page * PAGE;
  const [from, to] = range(new DataView(out.buffer, pageStart, PAGE));
  expect(to - from).toBeGreaterThan(16);
  const at = pageStart + from + Math.floor(random() * (to - from - 16));
  for (let i = 0; i < 16; i++) out[at + i] ^= 0xff;
  return out;
}
// Page header: pd_lower at 12, pd_upper at 14, pd_special at 16 (little-endian uint16); line pointers from 24 to pd_lower.
const tuples = (header: DataView): [number, number] => [header.getUint16(14, true), header.getUint16(16, true)];
const linePointers = (header: DataView): [number, number] => [24, header.getUint16(12, true)];

const open = (tar?: Uint8Array) => openPglite({ dataDir: "memory://", ...(tar ? { loadDataDir: async () => new Blob([tar as BlobPart], { type: "application/x-tar" }) } : {}) });

let sound: PGlite;
let soundTar: Uint8Array;
let indexFile: string;
let heapFile: string;

beforeAll(async () => {
  sound = await open();
  await sound.exec(`
    CREATE TABLE notes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, body text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX notes_title ON notes (title);
    CREATE INDEX notes_updated ON notes (updated_at);`);
  // Bodies of a few KB, some long enough to go to TOAST, like real notes.
  await sound.query(`INSERT INTO notes (title, body) SELECT 'note ' || g, repeat('筆記內容 [[連結]] #標籤 ' || g, 20 + (g % 7) * 40) FROM generate_series(1, $1) g`, [NOTES]);
  await sound.exec("CHECKPOINT");
  const path = async (relation: string) => (await sound.query<{ p: string }>(`SELECT pg_relation_filepath($1) AS p`, [relation])).rows[0]!.p;
  indexFile = await path("notes_title");
  heapFile = await path("notes");
  soundTar = new Uint8Array(await (await sound.dumpDataDir("none")).arrayBuffer());
}, 120_000);
afterAll(async () => { await sound?.close(); });

describe("the damage check", () => {
  it("calls a sound database sound, in slices that each hold it briefly", async () => {
    const verdict = await checkDatabase(sliceOn(sound), nextTurn);
    console.log(`[integrity] ${NOTES} notes: ${JSON.stringify(verdict)}`);
    expect(verdict.kind).toBe("sound");
    if (verdict.kind !== "sound") return;
    expect(verdict.slices).toBeGreaterThan(1);
    // The budget is 50 ms; one step past it may finish. Generous here (CI machines are slow); the browser numbers are in browser-app.md.
    expect(verdict.longestSliceMs).toBeLessThan(1000);
  });

  it("calls the untouched saved copy sound once it is opened (no false alarm from the round trip)", async () => {
    const copy = await open(soundTar);
    try { expect((await checkDatabase(sliceOn(copy), nextTurn)).kind).toBe("sound"); } finally { await copy.close(); }
  });

  it("finds an index whose entries were overwritten", async () => {
    const copy = await open(damage(soundTar, indexFile, 1, tuples));
    try {
      const verdict = await checkDatabase(sliceOn(copy), nextTurn);
      expect(verdict).toMatchObject({ kind: "damaged" });
    } finally { await copy.close(); }
  });

  it("finds a table whose row pointers were overwritten", async () => {
    const copy = await open(damage(soundTar, heapFile, 0, linePointers));
    try {
      const verdict = await checkDatabase(sliceOn(copy), nextTurn);
      expect(verdict).toMatchObject({ kind: "damaged" });
    } finally { await copy.close(); }
  });

  it("lets a request that arrives during the check run between two slices, not after the whole check", async () => {
    // As in the worker: every slice is a job of the one queue, and a request arrives as a message (a macrotask), not a promise.
    const queue = createSerialQueue();
    let slicesDone = 0;
    let slicesWhenAnswered = -1;
    const checking = checkDatabase((work) => queue.run(async () => { const result = await work(onHeldConnection(sound)); slicesDone++; return result; }), nextTurn);
    setTimeout(() => { void queue.run(async () => { slicesWhenAnswered = slicesDone; }); }, 0);
    const verdict = await checking;
    expect(verdict.kind).toBe("sound");
    expect(slicesWhenAnswered).toBeGreaterThanOrEqual(0);
    expect(slicesWhenAnswered).toBeLessThanOrEqual(2);
    expect(slicesDone).toBeGreaterThan(2);
  });

  it("without a turn of the event loop between slices that same request waits for the whole check (why nextTurn is required)", async () => {
    const queue = createSerialQueue();
    let slicesDone = 0;
    let slicesWhenAnswered = -1;
    const checking = checkDatabase((work) => queue.run(async () => { const result = await work(onHeldConnection(sound)); slicesDone++; return result; }), async () => {});
    setTimeout(() => { void queue.run(async () => { slicesWhenAnswered = slicesDone; }); }, 0);
    await checking;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await queue.run(async () => {});
    expect(slicesWhenAnswered).toBe(slicesDone);
  });

  it("does not call a check that could not run damage", async () => {
    const failing: RunSlice = async () => { throw Object.assign(new Error("extension \"amcheck\" is not available"), { code: "0A000" }); };
    expect(await checkDatabase(failing, nextTurn)).toMatchObject({ kind: "unchecked" });
  });
});

/** A store in memory that remembers every save written to it: a whole image, or a change after it. */
function memoryStore() {
  const writes: Array<{ bytes: Uint8Array; meta: CopyMeta }> = [];
  let image: { bytes: Uint8Array; meta: CopyMeta } | undefined;
  const store: SnapshotStore = {
    kind: "opfs",
    read: async () => (image ? { image: new Blob([image.bytes as BlobPart], { type: "application/x-tar" }), changes: [], meta: image.meta } : undefined),
    writeImage: async ({ parts }, meta) => {
      image = { bytes: new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()), meta };
      writes.push(image);
    },
    appendChange: async (_change, meta) => { writes.push({ bytes: new Uint8Array(0), meta }); return 0; },
    sizes: () => ({ image: image ? image.bytes.byteLength : null, records: 0, broken: false }),
    clear: async () => { image = undefined; writes.length = 0; },
  };
  return { store, writes };
}

/** The save loop's database files: any whole image is the sound copy (no case here saves what the database in use holds). */
const files = {
  pendingBytes: () => 0,
  takeChange: () => ({ ops: [], files: [] }),
  image: () => ({ parts: [soundTar], bytes: soundTar.byteLength }),
};

describe("when damage is found", () => {
  it("saving stops, the good copy in the store stays as it was, the browser remembers it, and the page is told the stored copy is sound", async () => {
    // The database in use is damaged; the store holds a good copy saved earlier.
    const live = await open(damage(soundTar, indexFile, 1, tuples));
    const { store, writes } = memoryStore();
    await store.writeImage(files.image(), { journalSeq: 7, schema: "x" });
    let mark = 1;
    const queue = createSerialQueue();
    const saveLoop = createSaveLoop({
      queue, store, files,
      writeMark: async () => String(mark),
      report: () => {},
      meta: () => ({ journalSeq: 8, schema: "x" }),
    });
    const marks = memoryIntegrityMarks();
    const told: string[] = [];
    const watch = createIntegrityWatch({
      check: () => checkDatabase((work) => queue.run(() => work(onHeldConnection(live))), nextTurn),
      marks,
      stopSaving: () => saveLoop.stop("damaged"),
      checkStoredCopy: async () => {
        const saved = await store.read();
        if (!saved) return "none";
        return checkSavedDatabase(saved, nextTurn);
      },
      report: (found) => told.push(found),
      quietForMs: () => Infinity,
      log: () => {},
    });
    try {
      await saveLoop.afterJob();
      expect((await watch.checkNow()).kind).toBe("damaged");
      // A change after the damage was found, then a save on the page going away: nothing reaches the store.
      mark++;
      await saveLoop.afterJob();
      await saveLoop.flush();
      expect(writes).toHaveLength(1);
      expect(Buffer.from(writes[0]!.bytes).equals(Buffer.from(soundTar))).toBe(true);
      expect(await marks.read()).toMatchObject({ suspect: true });
      expect(told).toEqual(["saved-copy-intact"]);
      expect(watch.damage()).toBe("saved-copy-intact");
      // What a restore and a file taken in wait for (worker.ts): a copy made inside the job, then "is it kept?". Nothing was
      // written, so the answer must be no: "kept" here would report a restore as done that is gone at the next load.
      mark++;
      await queue.run(async () => { await saveLoop.afterJob(); await saveLoop.flushInJob(); });
      expect(writes).toHaveLength(1);
      expect(saveLoop.state()).toMatchObject({ unsaved: true, failed: true });
      expect(memoryIsStored(saveLoop.state())).toBe(false);
    } finally { await live.close(); }
  }, 120_000);

  it("the same harness does save when nothing is damaged (the control): the check is sound and the next change is written", async () => {
    const { store, writes } = memoryStore();
    let mark = 1;
    const queue = createSerialQueue();
    const saveLoop = createSaveLoop({
      queue, store, files,
      writeMark: async () => String(mark),
      report: () => {},
      meta: () => ({ journalSeq: 1, schema: "x" }),
    });
    const marks = memoryIntegrityMarks({ lastCheckedAt: null, suspect: true });
    const told: string[] = [];
    const watch = createIntegrityWatch({
      check: () => checkDatabase((work) => queue.run(() => work(onHeldConnection(sound))), nextTurn),
      marks, stopSaving: () => saveLoop.stop(), checkStoredCopy: async () => "sound",
      report: (found) => told.push(found), quietForMs: () => Infinity, log: () => {}, now: () => 1_000,
    });
    await saveLoop.afterJob();
    expect((await watch.checkNow()).kind).toBe("sound");
    mark++;
    await saveLoop.afterJob();
    await saveLoop.flush();
    expect(writes).toHaveLength(1);
    expect(await marks.read()).toEqual({ lastCheckedAt: 1_000, suspect: false });
    expect(told).toEqual([]);
    expect(watch.damage()).toBeUndefined();
  }, 120_000);

  it("the stored copy damaged too is said as such", async () => {
    const told: string[] = [];
    const watch = createIntegrityWatch({
      check: async () => ({ kind: "damaged", relation: "notes" }),
      marks: memoryIntegrityMarks(), stopSaving: async () => {}, checkStoredCopy: async () => { throw new Error("cannot be opened"); },
      report: (found) => told.push(found), quietForMs: () => Infinity, log: () => {},
    });
    await watch.checkNow();
    expect(told).toEqual(["saved-copy-damaged"]);
  });

  // "Start over" deletes the kept copy: a refusal may send someone there only once that copy was found damaged too.
  it("a refused restore says start over only when the kept copy is damaged too; otherwise it says reload", () => {
    expect(damageRefusal("saved-copy-damaged").error).toBe("browser_copy_damaged");
    expect(damageRefusal("saved-copy-intact").error).toBe("browser_copy_damaged_reload");
    // Found damage, the kept copy's own check not finished yet: reloading loses nothing, starting over might.
    expect(damageRefusal(undefined).error).toBe("browser_copy_damaged_reload");
  });
});

describe("when the check runs", () => {
  it("is due once a day, at once when never run, and when the clock went back", () => {
    expect(checkIsDue({ lastCheckedAt: null, suspect: false }, 5)).toBe(true);
    expect(checkIsDue({ lastCheckedAt: 1_000, suspect: false }, 1_000 + CHECK_EVERY_MS - 1)).toBe(false);
    expect(checkIsDue({ lastCheckedAt: 1_000, suspect: false }, 1_000 + CHECK_EVERY_MS)).toBe(true);
    expect(checkIsDue({ lastCheckedAt: 10_000, suspect: false }, 5_000)).toBe(true);
  });

  it("waits for the first look and for a quiet page, then checks once and not again the same day", async () => {
    vi.useFakeTimers();
    try {
      let quiet = 1_000;
      let checks = 0;
      let clock = 50_000;
      const marks = memoryIntegrityMarks();
      const watch = createIntegrityWatch({
        check: async () => { checks++; return { kind: "sound", relations: 1, slices: 1, totalMs: 1, longestSliceMs: 1 }; },
        marks, stopSaving: async () => {}, checkStoredCopy: async () => "sound", report: () => {},
        quietForMs: () => quiet, log: () => {}, now: () => clock,
      });
      watch.start();
      await vi.advanceTimersByTimeAsync(FIRST_LOOK_AFTER_MS - 1);
      expect(checks).toBe(0);
      await vi.advanceTimersByTimeAsync(1); // first look: the page is busy (it asked something 1 s ago)
      expect(checks).toBe(0);
      // Busy is not "wait another minute": the page's own once-a-minute polls would land just before every look.
      quiet = QUIET_BEFORE_CHECK_MS;
      await vi.advanceTimersByTimeAsync(QUIET_BEFORE_CHECK_MS);
      expect(checks).toBe(1);
      clock += CHECK_EVERY_MS - 1;
      await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS * 3);
      expect(checks).toBe(1);
      clock += 1;
      await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS);
      expect(checks).toBe(2);
      watch.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("remembers the last check in IndexedDB across starts, and forgets it on start over", async () => {
    const first = await openIntegrityMarks();
    await first.write({ lastCheckedAt: 123, suspect: true });
    expect(await (await openIntegrityMarks()).read()).toEqual({ lastCheckedAt: 123, suspect: true });
    await first.clear();
    expect(await (await openIntegrityMarks()).read()).toEqual({ lastCheckedAt: null, suspect: false });
  });
});
