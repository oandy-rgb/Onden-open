// Where the browser's notes live (src/browser/notesHome.ts): the copy that exists wins, a remembered copy that cannot be seen
// refuses the start, two copies are both kept, and the log is replayed onto and cleared by its own copy only.
// The same promises in a real browser: packages/frontend/e2e/browser-app/storeStays.mjs.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openNotesHome, type NotesHomeOptions } from "../browser/notesHome.js";
import { openJournal, unnamedEntries } from "../browser/journal.js";
import { createIndexedDbStore, createOpfsStore, type SnapshotStore } from "../browser/snapshotStore.js";
import { tarParts } from "../browser/fileFormats.js";
import { CrashingDisk } from "./helpers/crashingDisk.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

const rng = makeRng(PROPS_SEED);
let disk: CrashingDisk;
/** What this start's `navigator.storage` offers. */
let opfs: "there" | "absent" | "broken" | "read-only";

const image = () => tarParts([["/PG_VERSION", new TextEncoder().encode("17\n")]]);
const request = { method: "PATCH", path: "/api/nodes/x", headers: [] as Array<[string, string]>, body: null };

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  disk = new CrashingDisk();
  opfs = "there";
  vi.stubGlobal("navigator", {
    get storage() {
      if (opfs === "absent") return {};
      return {
        getDirectory: async () => {
          if (opfs === "broken") throw new Error("SecurityError");
          const directory = disk.directory(rng);
          const guarded = opfs !== "read-only" ? directory : { ...directory, getFileHandle: async (name: string, options?: { create?: boolean }) => {
            if (name === "probe") throw new Error("QuotaExceededError");
            return directory.getFileHandle(name, options);
          } };
          return { getDirectoryHandle: async () => guarded };
        },
      };
    },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

const open = (options?: NotesHomeOptions) => openNotesHome(options);
/** A start that writes one image, as the first save does. */
async function save(options?: NotesHomeOptions, journalSeq = 0) {
  const home = await open(options);
  const meta = home.stamp(journalSeq, "s");
  await home.store.writeImage(image(), meta);
  await home.durable(meta);
  return home;
}
const plant = async (store: SnapshotStore, journalSeq = 0) => { await store.writeImage(image(), { journalSeq, schema: "s" }); };
const logged = async (home: Awaited<ReturnType<typeof open>>) => (await home.journal!.after(0)).map((entry) => entry.seq);

describe("where this browser's notes live", () => {
  it("a first start takes OPFS, and IndexedDB where OPFS cannot be used or written", async () => {
    expect((await open()).store.kind).toBe("opfs");
    for (const without of ["absent", "broken", "read-only"] as const) {
      vi.stubGlobal("indexedDB", new IDBFactory());
      opfs = without;
      expect((await open()).store.kind).toBe("indexeddb");
    }
  });

  it("a copy that exists is opened, whatever else is available", async () => {
    await save({ withoutOpfs: true });
    expect((await open()).store.kind).toBe("indexeddb");
    vi.stubGlobal("indexedDB", new IDBFactory());
    await save();
    opfs = "read-only"; // a full quota fails the probe write: the notes are still there to read
    expect((await open()).store.kind).toBe("opfs");
  });

  it("a remembered copy that cannot be seen refuses the start, and nothing is written", async () => {
    const first = await save();
    await first.journal!.append(request);
    for (const without of ["absent", "broken"] as const) {
      opfs = without;
      await expect(open()).rejects.toMatchObject({ bootFailureKind: "unreachable-copy" });
    }
    opfs = "there";
    expect(await (await createIndexedDbStore()).read()).toBeUndefined();
    expect(await logged(await open())).toHaveLength(1);
  });

  it("a copy never saved whose only trace is its log waits for its place; with no log any place will do", async () => {
    const first = await open();
    opfs = "absent";
    expect((await open()).store.kind).toBe("indexeddb");

    vi.stubGlobal("indexedDB", new IDBFactory());
    opfs = "there";
    const again = await open();
    await again.journal!.append(request);
    opfs = "absent";
    await expect(open()).rejects.toMatchObject({ bootFailureKind: "unreachable-copy" });
    opfs = "there";
    const back = await open();
    expect(back.stamp(0, "s").copy).toBe(again.stamp(0, "s").copy);
    expect(back.stamp(0, "s").copy).not.toBe(first.stamp(0, "s").copy);
    expect(await logged(back)).toHaveLength(1);
  });

  it("a browser that has held notes is not started afresh while one place cannot be seen (a profile from before the record)", async () => {
    opfs = "absent";
    // IndexedDB cleared too (no log of an earlier start): the notes are gone, and a browser without OPFS must still open.
    expect((await open({ hadNotes: true })).store.kind).toBe("indexeddb");
    vi.stubGlobal("indexedDB", new IDBFactory());
    await openJournal(); // what every earlier start left
    await expect(open({ hadNotes: true })).rejects.toMatchObject({ bootFailureKind: "unreachable-copy" });
    opfs = "there"; // both looked at, both empty: the notes are gone, and a new start is right
    expect((await open({ hadNotes: true })).store.kind).toBe("opfs");
  });

  it("two copies: the later save is opened, undated ones give OPFS, and neither is ever thrown away", async () => {
    await plant(await createIndexedDbStore());
    await plant(await createOpfsStore(disk.directory(rng)));
    const home = await open();
    expect(home).toMatchObject({ otherCopy: "readable", store: { kind: "opfs" } });
    await home.useOtherCopy();
    const other = await open();
    expect(other).toMatchObject({ otherCopy: "readable", store: { kind: "indexeddb" } });
    await other.startOver();
    expect((await open()).store.kind).toBe("indexeddb"); // afresh where it was, not on top of the other
    expect(await (await createIndexedDbStore()).read()).toBeUndefined();
    expect(await (await createOpfsStore(disk.directory(rng))).read()).toBeDefined();
  });

  it("two copies with dates: the newer one", async () => {
    await (await createOpfsStore(disk.directory(rng))).writeImage(image(), { journalSeq: 0, schema: "s", savedAt: 1 });
    await (await createIndexedDbStore()).writeImage(image(), { journalSeq: 0, schema: "s", savedAt: 2 });
    expect((await open()).store.kind).toBe("indexeddb");
  });

  it("the log is replayed onto its own copy only, and only that copy clears it", async () => {
    await plant(await createOpfsStore(disk.directory(rng)));
    await plant(await createIndexedDbStore());
    const one = await open();
    await one.journal!.append(request); // 1
    await one.useOtherCopy();
    const two = await open();
    two.journal!.startAfter(0);
    expect(await logged(two)).toEqual([]);
    await two.journal!.append(request); // 2
    await two.durable(two.stamp(2, "s"));
    await two.journal!.clear();
    await two.useOtherCopy();
    expect(await logged(await open())).toEqual([1]);
  });

  it("entries logged before copies had names go to the copy whose save they follow on", async () => {
    await (await createIndexedDbStore()).writeImage(image(), { journalSeq: 1, schema: "s" });
    await (await createOpfsStore(disk.directory(rng))).writeImage(image(), { journalSeq: 2, schema: "s" });
    const j = (await openJournal())!; j.startAfter(2); await j.append(request); // 3, written for the OPFS copy
    const home = await open();
    expect((await home.journal!.after(2)).map((e) => e.seq)).toEqual([3]);
  });

  it("entries logged before copies had names go to the only copy there is", async () => {
    await plant(await createIndexedDbStore(), 1);
    const j = (await openJournal())!; j.startAfter(1); await j.append(request); // 2
    opfs = "absent";
    const home = await open();
    expect(home).toMatchObject({ store: { kind: "indexeddb" }, unsureOfCopy: 0 });
    expect(await logged(home)).toEqual([2]);
  });

  it("a log holding entries of both copies: each copy gets those above its save, and they stay until the other has them too", async () => {
    await plant(await createIndexedDbStore(), 2);
    await plant(await createOpfsStore(disk.directory(rng)), 10);
    const j = (await openJournal())!;
    j.startAfter(2); await j.append(request); // 3, made to the IndexedDB copy
    j.startAfter(10); await j.append(request); await j.append(request); // 11, 12, made to the OPFS copy
    const home = await open();
    // 3 is at or below the OPFS save: never replayed there; 11 and 12 are above both saves, so either copy's
    expect(home).toMatchObject({ store: { kind: "opfs" }, unsureOfCopy: 0, forOtherCopy: 3 });
    expect((await home.journal!.after(10)).map((e) => e.seq)).toEqual([11, 12]);
    const meta = home.stamp(12, "s");
    await home.store.writeImage(image(), meta);
    await home.durable(meta);
    expect((await (await openJournal())!.after(0)).map((e) => e.seq)).toEqual([3, 11, 12]);
    await home.useOtherCopy();
    const other = await open();
    expect(other).toMatchObject({ store: { kind: "indexeddb" }, unsureOfCopy: 0, forOtherCopy: 0 });
    expect(await logged(other)).toEqual([3, 11, 12]);
    await other.durable(other.stamp(13, "s"));
    expect(await (await openJournal())!.after(0)).toEqual([]);
  });

  it("while OPFS cannot be seen, the entries that follow on the IndexedDB copy go to it; the others stay", async () => {
    await plant(await createIndexedDbStore(), 4);
    const j = (await openJournal())!;
    await j.append(request); await j.append(request); // 1, 2: follow on no copy that can be seen
    j.startAfter(4); await j.append(request); // 5, made to the IndexedDB copy
    opfs = "broken";
    const home = await open();
    // 1 and 2 are at or below the IndexedDB save: not this copy's to replay, so not "not applied" either
    expect(home).toMatchObject({ store: { kind: "indexeddb" }, unsureOfCopy: 0, forOtherCopy: 0 });
    expect(await logged(home)).toEqual([5]);
    await home.durable(home.stamp(9, "s"));
    // OPFS cannot be seen: it may hold a copy that needs any of them, so none is forgotten
    expect((await (await openJournal())!.after(0)).map((e) => e.seq)).toEqual([1, 2, 5]);
  });

  it("…and stay untouched by the other copy, which is opened first, until the person opens theirs", async () => {
    await (await createOpfsStore(disk.directory(rng))).writeImage(image(), { journalSeq: 5, schema: "s" });
    await (await createIndexedDbStore()).writeImage(image(), { journalSeq: 2, schema: "s" });
    const j = (await openJournal())!; j.startAfter(2); await j.append(request); // 3, made to the IndexedDB copy
    const first = await open();
    expect(first).toMatchObject({ store: { kind: "opfs" }, unsureOfCopy: 0, forOtherCopy: 1 });
    expect(await logged(first)).toEqual([]);
    await first.durable(first.stamp(99, "s"));
    expect(await (await openJournal())!.after(0)).toHaveLength(1);
    await first.useOtherCopy();
    const second = await open();
    expect(second).toMatchObject({ store: { kind: "indexeddb" }, unsureOfCopy: 0, forOtherCopy: 0 });
    expect((await second.journal!.after(2)).map((e) => e.seq)).toEqual([3]);
    await second.durable(second.stamp(3, "s"));
    expect(await (await openJournal())!.after(0)).toEqual([]); // at or below the OPFS save too: no one needs it now
  });

  it("while the place of another copy cannot be seen, an unnamed entry above this copy's save is replayed here, said to be unsure, and kept for that place", async () => {
    await (await createIndexedDbStore()).writeImage(image(), { journalSeq: 1, schema: "s", savedAt: 2 });
    await (await createOpfsStore(disk.directory(rng))).writeImage(image(), { journalSeq: 2, schema: "s", savedAt: 1 });
    const j = (await openJournal())!; j.startAfter(2); await j.append(request); // 3, written for the OPFS copy
    opfs = "broken";
    const home = await open();
    // as an older build would: not doing it now would leave it behind what this copy is about to be written with
    expect(home).toMatchObject({ store: { kind: "indexeddb" }, unsureOfCopy: 1, forOtherCopy: 0 });
    expect(await logged(home)).toEqual([3]);
    await home.durable(home.stamp(5, "s"));
    expect((await (await openJournal())!.after(0)).map((e) => e.seq)).toEqual([3]); // still there for its own copy
    // (that save was not written: the copy still ends at 1, as if the page went away before it)
    opfs = "there";
    // Both seen: 3 is above both saves, so it may be either copy's. It is replayed here and kept for OPFS.
    const seen = await open();
    expect(seen).toMatchObject({ store: { kind: "indexeddb" }, otherCopy: "readable", unsureOfCopy: 0, forOtherCopy: 1 });
    expect(await logged(seen)).toEqual([3]);
    await seen.durable(seen.stamp(5, "s"));
    expect((await (await openJournal())!.after(0)).map((e) => e.seq)).toEqual([3]);
    await seen.useOtherCopy();
    const back = await open();
    expect(back).toMatchObject({ store: { kind: "opfs" }, unsureOfCopy: 0 });
    expect(await logged(back)).toEqual([3]);
  });

  it("when both copies or neither end right before the unnamed entries: each takes those above its save; ones below both are forgotten", async () => {
    await plant(await createOpfsStore(disk.directory(rng)), 0);
    await plant(await createIndexedDbStore(), 0);
    const j = (await openJournal())!; await j.append(request); // 1: both copies end at 0
    const both = await open();
    expect(both).toMatchObject({ store: { kind: "opfs" }, unsureOfCopy: 0, forOtherCopy: 1 });
    expect(await logged(both)).toEqual([1]);
    await both.useOtherCopy();
    const bothOther = await open();
    expect(bothOther).toMatchObject({ store: { kind: "indexeddb" }, unsureOfCopy: 0, forOtherCopy: 1 }); // OPFS never saved past it
    expect(await logged(bothOther)).toEqual([1]);

    vi.stubGlobal("indexedDB", new IDBFactory());
    await plant(await createOpfsStore(disk.directory(rng)), 4);
    await plant(await createIndexedDbStore(), 6);
    const k = (await openJournal())!; for (let i = 0; i < 6; i++) await k.append(request); // 1..6: neither ends at 0
    const neither = await open();
    expect(neither).toMatchObject({ store: { kind: "opfs" }, unsureOfCopy: 0, forOtherCopy: 0 });
    expect(await logged(neither)).toEqual([5, 6]);
    await neither.durable(neither.stamp(6, "s"));
    // 1–4 are at or below both saves, 5 and 6 below the IndexedDB one: once OPFS holds them no copy needs any
    expect(await (await openJournal())!.after(0)).toEqual([]);
  });

  it("an older build killed twice between the copies: a run that may be either copy's is replayed onto each, and kept until both have it", async () => {
    // The review's five steps: (1) two copies, IndexedDB saved later in the numbering; (2) an edit to IndexedDB, killed before
    // its save; (3) an older build opens OPFS and replays that edit onto it, unsaved; (4) an edit to OPFS in that window,
    // killed; (5) this build opens. 16 is IndexedDB's, 17–19 are OPFS's: nothing in the numbers says so.
    await plant(await createOpfsStore(disk.directory(rng)), 5);
    await plant(await createIndexedDbStore(), 15);
    const j = (await openJournal())!;
    j.startAfter(15); await j.append(request); // 16, made to the IndexedDB copy
    for (let i = 0; i < 3; i++) await j.append(request); // 17–19, made to the OPFS copy on top of 16 replayed
    const saveAt = async (home: Awaited<ReturnType<typeof open>>, seq: number) => {
      const meta = home.stamp(seq, "s");
      await home.store.writeImage(image(), meta);
      await home.durable(meta);
    };
    const opfsFirst = await open();
    expect(opfsFirst).toMatchObject({ store: { kind: "opfs" }, unsureOfCopy: 0, forOtherCopy: 4 });
    expect((await opfsFirst.journal!.after(5)).map((e) => e.seq)).toEqual([16, 17, 18, 19]);
    await saveAt(opfsFirst, 19);
    expect(await (await openJournal())!.after(0)).toHaveLength(4); // the IndexedDB copy has not had them yet

    // The same copy again: nothing is replayed twice, and what was written after stays the last word.
    const opfsAgain = await open();
    expect(opfsAgain).toMatchObject({ store: { kind: "opfs" }, unsureOfCopy: 0, forOtherCopy: 4 });
    opfsAgain.journal!.startAfter(19);
    expect(await opfsAgain.journal!.after(19)).toEqual([]);
    expect(await opfsAgain.journal!.append(request)).toBe(20);
    await saveAt(opfsAgain, 20);
    expect((await (await openJournal())!.after(0)).map((e) => e.seq)).toEqual([16, 17, 18, 19]);
    await opfsAgain.useOtherCopy();

    const idb = await open();
    expect(idb).toMatchObject({ store: { kind: "indexeddb" }, unsureOfCopy: 0, forOtherCopy: 0 });
    expect((await idb.journal!.after(15)).map((e) => e.seq)).toEqual([16, 17, 18, 19]); // not 20: that is the OPFS copy's
    await saveAt(idb, 21);
    expect(await (await openJournal())!.after(0)).toEqual([]); // both copies have 16–19 now
    await idb.useOtherCopy();
    const back = await open();
    expect(back).toMatchObject({ store: { kind: "opfs" }, unsureOfCopy: 0, forOtherCopy: 0 });
    expect(await back.journal!.after(20)).toEqual([]);
  });

  // Entries without a copy name are for the copies an older build saved. One this build made, by "start over" above all, gets none.
  const saveNow = async (home: Awaited<ReturnType<typeof open>>, seq: number) => {
    const meta = home.stamp(seq, "s");
    await home.store.writeImage(image(), meta);
    await home.durable(meta);
  };

  it("after \"start over\", an older build's log does not come back into the emptied copy", async () => {
    await plant(await createOpfsStore(disk.directory(rng)), 3);
    await plant(await createIndexedDbStore(), 5);
    const j = (await openJournal())!; j.startAfter(5); await j.append(request); // 6, names no copy
    await (await open()).startOver();
    const fresh = await open();
    expect(await logged(fresh)).toEqual([]);
    await saveNow(fresh, 0); // the first save: the sample notes
    expect(await logged(await open())).toEqual([]);
    // the other copy still gets it
    await (await open()).useOtherCopy();
    const other = await open();
    expect(await logged(other)).toContain(6);
  });

  it("…nor when the other place cannot be seen at that moment", async () => {
    await plant(await createOpfsStore(disk.directory(rng)), 3);
    await plant(await createIndexedDbStore(), 5);
    const j = (await openJournal())!; j.startAfter(5); await j.append(request); // 6
    opfs = "broken";
    await (await open()).startOver();
    const fresh = await open();
    expect(await logged(fresh)).toEqual([]);
    await saveNow(fresh, 0);
    expect(await logged(await open())).toEqual([]);
    expect(await unnamedEntries()).toEqual([6]); // kept for OPFS
  });

  it("a save made part-way through an older build's log keeps the rest for that copy", async () => {
    await plant(await createIndexedDbStore(), 1);
    const j = (await openJournal())!; j.startAfter(1); await j.append(request); await j.append(request); // 2, 3
    await saveNow(await open(), 2); // the page went away before 3 ran
    const again = await open();
    expect((await again.journal!.after(2)).map((e) => e.seq)).toEqual([3]);
    await saveNow(again, 3);
    expect(await unnamedEntries()).toEqual([]);
  });

  it("a first start with nothing saved anywhere takes an older build's log, until a save holds it", async () => {
    const j = (await openJournal())!; await j.append(request); await j.append(request); // 1, 2: an older build never saved
    expect(await logged(await open())).toEqual([1, 2]);
    const killed = await open(); // gone before any save: still its own to take
    expect(await logged(killed)).toEqual([1, 2]);
    await saveNow(killed, 0); // a save before the log was run
    const part = await open();
    expect(await logged(part)).toEqual([1, 2]);
    await saveNow(part, 2);
    expect(await unnamedEntries()).toEqual([]);
  });

  it("…also when a save lands part-way through that first start's replay", async () => {
    const j = (await openJournal())!; for (let i = 0; i < 5; i++) await j.append(request); // 1..5, never saved by the older build
    await saveNow(await open(), 2);
    const again = await open();
    expect((await again.journal!.after(2)).map((e) => e.seq)).toEqual([3, 4, 5]);
  });

  it("says whether the other copy can be read", async () => {
    await plant(await createOpfsStore(disk.directory(rng)));
    await plant(await createIndexedDbStore());
    expect((await open()).otherCopy).toBe("readable");
    // the image gone, its tombstone left: what the review damaged by hand
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("onden-browser-app"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const tx = db.transaction("copies", "readwrite");
    tx.objectStore("copies").delete("image");
    await new Promise((resolve) => { tx.oncomplete = resolve; });
    db.close();
    expect((await open()).otherCopy).toBe("damaged");
  });

  it("a temporary session keeps nothing and looks at nothing", async () => {
    await save();
    const home = await open({ temporary: true });
    expect(home).toMatchObject({ otherCopy: "none", unsureOfCopy: 0, journal: undefined, store: { kind: "none" }, media: { kind: "none" } });
  });
});

type Place = "opfs" | "indexeddb";
/** What one copy holds in the random rounds below: its save's number and the log entries it has run, in order. */
type Held = { jseq: number; applied: number[] };

/**
 * Random histories of an older build moving between the two places, killed at random (more often than real use: the counts are
 * no rate), then this build opening each copy. An older build is the same log without names (`openJournal()` with no owner), the
 * place it opened (OPFS when it works, else IndexedDB, even when that one is empty), replaying everything above that copy's save,
 * and trimming through each save. "main" goes on as an older build would: it opens OPFS (IndexedDB first while OPFS fails).
 * An edit is kept when the copy it was made to holds it at the end (made to a place that held no saved copy: when any copy does).
 */
describe("older builds' logs, at random", () => {
  const roundsPerCase = 150;

  async function round(r: ReturnType<typeof makeRng>, atUpgrade: "there" | "broken") {
    vi.stubGlobal("indexedDB", new IDBFactory());
    disk = new CrashingDisk();
    opfs = "there";
    const saved: Record<Place, Held | undefined> = { opfs: undefined, indexeddb: undefined };
    const madeTo = new Map<number, Place>();
    const kill = 0.3;

    for (let session = 2 + r.int(5); session > 0; session--) {
      const place: Place = r.chance(0.5) ? "opfs" : "indexeddb";
      const store = place === "opfs" ? await createOpfsStore(disk.directory(rng)) : await createIndexedDbStore();
      const j = (await openJournal())!;
      const from = saved[place]?.jseq ?? 0;
      j.startAfter(from);
      const live = [...(saved[place]?.applied ?? [])];
      let executed = from;
      const saveNow = async () => {
        await store.writeImage(image(), { journalSeq: executed, schema: "s" });
        saved[place] = { jseq: executed, applied: [...live] };
        if (r.chance(0.15)) return false; // killed between the save and the trim
        await j.trimThrough(executed);
        return true;
      };
      let killed = false;
      for (const entry of await j.after(from)) {
        if (r.chance(kill / 3)) { killed = true; break; }
        live.push(entry.seq);
        executed = entry.seq;
      }
      if (killed) continue;
      if (executed > from && r.chance(0.5) && !(await saveNow())) continue;
      for (let step = r.int(6); step > 0; step--) {
        const roll = r.next();
        if (roll < kill / 2) break;
        if (roll < 0.7) {
          const seq = await j.append(request);
          live.push(seq);
          executed = seq;
          madeTo.set(seq, place);
        } else if (!(await saveNow())) break;
      }
    }

    const left = (await unnamedEntries()).slice();
    // main: an older build opening on from here
    const main: Record<Place, Held | undefined> = { opfs: saved.opfs && { ...saved.opfs }, indexeddb: saved.indexeddb && { ...saved.indexeddb } };
    let mainLog = [...left];
    const mainOpen = (place: Place) => {
      const from = main[place]?.jseq ?? 0;
      const applied = [...(main[place]?.applied ?? [])];
      let executed = from;
      for (const seq of mainLog) if (seq > from) { applied.push(seq); executed = seq; }
      main[place] = { jseq: executed, applied };
      mainLog = mainLog.filter((seq) => seq > executed);
    };
    if (atUpgrade === "broken") mainOpen("indexeddb");
    mainOpen("opfs");

    // this build: open, run what the log gives this copy, write once, save; then the other copy, then back again
    const here: Record<Place, Held | undefined> = { opfs: saved.opfs && { ...saved.opfs }, indexeddb: saved.indexeddb && { ...saved.indexeddb } };
    const written = new Set<number>();
    const problems: string[] = [];
    const openHere = async (write: boolean) => {
      const home = await open();
      const place = home.store.kind as Place;
      const from = here[place]?.jseq ?? 0;
      home.journal!.startAfter(from);
      const applied = [...(here[place]?.applied ?? [])];
      let executed = from;
      for (const entry of await home.journal!.after(from)) {
        if (applied.includes(entry.seq)) problems.push(`${entry.seq} run twice on ${place}`);
        if (applied.some((seq) => written.has(seq))) problems.push(`${entry.seq} run on ${place} after this build wrote there`);
        applied.push(entry.seq);
        executed = entry.seq;
      }
      if (write) { const seq = await home.journal!.append(request); applied.push(seq); executed = seq; written.add(seq); }
      const meta = home.stamp(executed, "s");
      await home.store.writeImage(image(), meta);
      await home.durable(meta);
      here[place] = { jseq: executed, applied };
      return home;
    };
    opfs = atUpgrade;
    let home = await openHere(true);
    opfs = "there";
    if (atUpgrade === "broken") home = await openHere(true);
    if (home.otherCopy === "readable") {
      await home.useOtherCopy();
      await (await openHere(true)).useOtherCopy();
      home = await openHere(false);
    }
    const leftAtEnd = (await unnamedEntries()).length;
    let mainOnly = 0, hereOnly = 0;
    const lost: number[] = [];
    for (const [seq, place] of madeTo) {
      // made to a place that held no saved copy at the upgrade: no copy there is that one ("a copy that exists is the home"),
      // so the edit counts wherever it went
      const holds = (world: typeof here) => (saved[place] ? !!world[place]?.applied.includes(seq) : Object.values(world).some((held) => held?.applied.includes(seq)));
      const inMain = holds(main), inHere = holds(here);
      if (inMain && !inHere) { mainOnly++; lost.push(seq); }
      if (inHere && !inMain) hereOnly++;
    }
    return { edits: madeTo.size, mainOnly, hereOnly, problems, leftAtEnd, both: home.otherCopy !== "none", lost, saved, left };
  }

  for (const atUpgrade of ["there", "broken"] as const) {
    it(`OPFS ${atUpgrade === "there" ? "seen" : "failing"} at the upgrade: nothing main keeps is lost, nothing runs twice, the old log empties`, async () => {
      const r = makeRng(PROPS_SEED + (atUpgrade === "there" ? 0 : 1));
      const total = { edits: 0, mainOnly: 0, hereOnly: 0, rounds: 0 };
      const examples: string[] = [];
      for (let i = 0; i < roundsPerCase; i++) {
        const result = await round(r, atUpgrade);
        total.edits += result.edits; total.mainOnly += result.mainOnly; total.hereOnly += result.hereOnly; total.rounds++;
        if ((result.mainOnly || result.problems.length) && examples.length < 3) examples.push(JSON.stringify({ lost: result.lost, problems: result.problems, saved: result.saved, left: result.left }));
        if (result.both) expect(result.leftAtEnd).toBe(0);
      }
      console.log(`[old logs, OPFS ${atUpgrade}] ${JSON.stringify(total)}`);
      expect(examples).toEqual([]);
    }, 60_000);
  }
});
