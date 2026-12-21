// The browser worker's saved database survives being killed at any moment (src/browser/databaseFiles.ts, snapshotStore.ts):
// a real PGlite on the worker's tracked files, saves made the way saveLoop.ts makes them (a change record, or a whole image
// when one is due or at random), and a fake OPFS that dies after a random number of operations — in the middle of an image,
// of a record, of a pointer — with unflushed writes reaching the disk or not, the last one maybe torn.
// After every death the database is opened again from what is on the disk, and it must be exactly the database of one save:
// the last one that finished, or the one that was being written. Never older, never a mix, always openable.
// Now and then the table is cut short (VACUUM) and grown back (COPY) between two saves: the case PGlite flags `truncate`;
// and now and then a CHECKPOINT runs between two saves (PglitePool.recycleWal), deleting a WAL file. PGlite runs with the
// worker's own start parameters (dbPglite.ts openPglite).
// The seed is random (owner's rule: a red run is a finding); SEED=<n> replays one.
import { fixedCase, seedFrom } from "./helpers/propsConfig.js";
import { describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { openDatabaseFiles, savedTree, wholeCopy, type DatabaseFiles, type DatabaseImage } from "../browser/databaseFiles.js";
import { createOpfsStore, imageDue, type SnapshotStore } from "../browser/snapshotStore.js";
import { applyChange, crc32, readTar, tarParts, treeEntries, type FileChange, type FileTree } from "../browser/fileFormats.js";
import { openPglite } from "../dbPglite.js";
import { CrashingDisk, Crashed } from "./helpers/crashingDisk.js";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";

type Rows = Map<number, string>;

/** PGlite on the tracked files, opened the way the worker opens it (dbPglite.ts openPglite: its start parameters, so
 *  wal_recycle is off and a CHECKPOINT deletes the WAL files it no longer needs instead of renaming them). */
const pgliteOn = (files: Pick<DatabaseFiles, "filesystem">) => openPglite({ dataDir: "memory://", fs: () => files.filesystem });

async function rowsOf(db: PGlite): Promise<Rows> {
  const { rows } = await db.query<{ id: number; v: string }>("SELECT id, v FROM t ORDER BY id");
  return new Map(rows.map((r) => [r.id, r.v]));
}

const text = (rng: Rng) => "x".repeat(rng.int(4000)) + String(rng.int(1e9));

/** One page's life: open from the disk, check it is the database of one save, then edit and save until the disk dies. */
async function life(disk: CrashingDisk, rng: Rng, history: { saves: Rows[]; lastDurable: number }, budget: number): Promise<{ crashed: boolean; saves: number; images: number }> {
  const directory = disk.directory(rng, budget);
  let store: SnapshotStore;
  let db: PGlite | undefined;
  let saves = 0;
  let images = 0;
  try {
    store = await createOpfsStore(directory);
    const saved = await store.read();
    if (!saved) {
      // Only before the first save ever finished.
      expect(history.lastDurable).toBe(-1);
      history.saves = [];
    } else {
      const at = saved.meta.journalSeq;
      expect([history.lastDurable, history.lastDurable + 1]).toContain(at);
      expect(at).toBeLessThan(history.saves.length);
      history.saves = history.saves.slice(0, at + 1);
      history.lastDurable = at;
    }
    const files = await openDatabaseFiles(saved);
    db = await pgliteOn(files);
    await db.waitReady;
    await db.exec("CREATE TABLE IF NOT EXISTS t (id int PRIMARY KEY, v text NOT NULL)");
    const model: Rows = history.saves.length ? new Map(history.saves[history.saves.length - 1]) : new Map();
    expect(await rowsOf(db)).toEqual(model);

    const save = async (forceImage: boolean) => {
      const k = history.saves.length;
      history.saves.push(new Map(model));
      const meta = { journalSeq: k, schema: "test" };
      if (forceImage || imageDue(store.sizes(), files.pendingBytes()) === "now") {
        await db!.exec("CHECKPOINT");
        await store.writeImage(files.image(), meta);
        images++;
      } else {
        await store.appendChange(files.takeChange(), meta);
      }
      history.lastDurable = k;
      saves++;
    };
    // The first save after a start with nothing on the disk (or a table just made) goes in before any edit.
    await save(false);
    for (let step = 0; step < 40; step++) {
      const ids = [...model.keys()];
      const roll = rng.next();
      if (rng.chance(0.05)) {
        // What PglitePool's recycleWal does between two saves (not before an image): a new WAL segment, then a CHECKPOINT
        // that writes the pages back and, with wal_recycle off, deletes the old segment. The next record carries all of it.
        await db.exec("SELECT pg_switch_wal()");
        await db.exec("CHECKPOINT");
      }
      if (roll < 0.04) {
        // Cut the table short and grow it back in one interval: VACUUM truncates, COPY extends with fallocate.
        await db.exec("DELETE FROM t");
        await db.exec("VACUUM t");
        model.clear();
        const batch = Array.from({ length: 200 + rng.int(800) }, (_, i) => [i + 1, text(rng)] as const);
        await db.query("COPY t FROM '/dev/blob'", [], { blob: new Blob([batch.map(([id, v]) => `${id}\t${v}\n`).join("")]) });
        for (const [id, v] of batch) model.set(id, v);
      } else if (roll < 0.5 || ids.length === 0) {
        const id = 1 + rng.int(1_000_000);
        const v = text(rng);
        await db.query("INSERT INTO t (id, v) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v", [id, v]);
        model.set(id, v);
      } else if (roll < 0.85) {
        const id = rng.pick(ids);
        const v = text(rng);
        await db.query("UPDATE t SET v = $2 WHERE id = $1", [id, v]);
        model.set(id, v);
      } else {
        const id = rng.pick(ids);
        await db.query("DELETE FROM t WHERE id = $1", [id]);
        model.delete(id);
      }
      if (rng.chance(0.5)) await save(rng.chance(0.1));
    }
    directory.kill();
    return { crashed: false, saves, images };
  } catch (error) {
    if (!(error instanceof Crashed)) throw error;
    return { crashed: true, saves, images };
  } finally {
    await db?.close().catch(() => {});
  }
}

describe("the browser worker's saved database, killed at random moments", () => {
  it("always opens as exactly the database of the last finished save (or of the one being written)", async () => {
    const seed = seedFrom("SEED");
    console.log(`[crash-safety] seed ${seed} (SEED=${seed} replays it)`);
    const rng = makeRng(seed);
    const disk = new CrashingDisk();
    const history = { saves: [] as Rows[], lastDurable: -1 };
    let crashes = 0;
    let saves = 0;
    let images = 0;
    for (let round = 0; round < 16; round++) {
      // Most lives end in the middle of something: an image is thousands of operations, a record or a pointer a handful.
      const budget = rng.pick([1 + rng.int(80), 1 + rng.int(400), 1 + rng.int(8_000), 8_000 + rng.int(40_000), Infinity]);
      const result = await life(disk, rng, history, budget);
      crashes += result.crashed ? 1 : 0;
      saves += result.saves;
      images += result.images;
    }
    // A last, undisturbed start checks what the last death left.
    await life(disk, rng, history, 0).catch((error) => { if (!(error instanceof Crashed)) throw error; });
    const directory = disk.directory(rng);
    const store = await createOpfsStore(directory);
    const saved = await store.read();
    if (saved && history.saves.length) {
      const files = await openDatabaseFiles(saved);
      const db = await pgliteOn(files);
      expect(await rowsOf(db)).toEqual(history.saves[saved.meta.journalSeq]);
      await db.close();
      // The download of the stored database (when a start fails) is one tar with every record applied.
      const tree = readTar(new Uint8Array(await (await wholeCopy(saved)).arrayBuffer()));
      expect(tree.has("/PG_VERSION")).toBe(true);
    }
    console.log(`[crash-safety] ${crashes} deaths, ${saves} saves (${images} whole images); died while on: ${disk.deaths.join(", ")}`);
    expect(crashes).toBeGreaterThan(0);
  }, 300_000);
});

/** A tree as comparable text: every path with its size and checksum. */
const fingerprint = (tree: FileTree): string[] => [...tree].map(([path, data]) => `${path} ${data === null ? "dir" : `${data.byteLength} ${crc32(data)}`}`).sort();

async function storedFingerprint(disk: CrashingDisk): Promise<string[] | "nothing"> {
  const store = await createOpfsStore(disk.directory(makeRng(fixedCase(1, "fixed disk for the deterministic recovery check"))));
  const saved = await store.read();
  return saved ? fingerprint(await savedTree(saved)) : "nothing";
}

describe("one save, killed at each of its moments", () => {
  it("a record or an image killed at any operation leaves the database before it or after it, byte for byte", async () => {
    const rng = makeRng(seedFrom("SEED"));
    // A database with an image and a few records on the disk.
    const disk = new CrashingDisk();
    const store = await createOpfsStore(disk.directory(rng));
    const files = await openDatabaseFiles(await store.read());
    const db = await pgliteOn(files);
    await db.exec("CREATE TABLE t (id int PRIMARY KEY, v text NOT NULL)");
    await store.writeImage(files.image(), { journalSeq: 1, schema: "test" });
    for (let i = 0; i < 3; i++) {
      await db.query("INSERT INTO t VALUES ($1, $2)", [i, text(rng)]);
      await store.appendChange(files.takeChange(), { journalSeq: 2 + i, schema: "test" });
    }
    await db.query("UPDATE t SET v = $1 WHERE id = 1", [text(rng)]);
    const before = await storedFingerprint(disk);

    /** Kill `save` on a copy of the disk at each operation in `moments` (counted from the store's start); check what reopens. */
    const killEverywhere = async (save: (store: SnapshotStore) => Promise<unknown>, moments: (total: number) => number[]) => {
      const measuring = disk.clone();
      const counted = measuring.directory(rng);
      const whole = await createOpfsStore(counted);
      await whole.read();
      await save(whole);
      const after = await storedFingerprint(measuring);
      expect(after).not.toEqual(before);
      const seen = { before: 0, after: 0 };
      for (const k of moments(counted.used())) {
        const copy = disk.clone();
        try {
          const dying = await createOpfsStore(copy.directory(rng, k));
          await dying.read();
          await save(dying);
        } catch (error) {
          if (!(error instanceof Crashed)) throw error;
        }
        const reopened = await storedFingerprint(copy);
        expect(reopened === "nothing" ? "nothing" : [before, after].some((x) => JSON.stringify(x) === JSON.stringify(reopened))).toBe(true);
        seen[JSON.stringify(reopened) === JSON.stringify(after) ? "after" : "before"]++;
      }
      return seen;
    };

    const all = (total: number) => Array.from({ length: total + 1 }, (_, k) => k);
    const change: FileChange = files.takeChange();
    const record = await killEverywhere((s) => s.appendChange(change, { journalSeq: 9, schema: "test" }), all);
    expect(record.before).toBeGreaterThan(0);
    expect(record.after).toBeGreaterThan(0);
    // The kills above ran on copies; the disk itself takes the record too, as saveLoop would (a change once taken is gone from
    // the tracker). Leaving it out left a hole the next record only covers when it rewrites the same WAL page (seed 776628673).
    await store.appendChange(change, { journalSeq: 9, schema: "test" });

    await db.query("UPDATE t SET v = $1 WHERE id = 2", [text(rng)]);
    await store.appendChange(files.takeChange(), { journalSeq: 10, schema: "test" }); // the disk the image kills start from
    const beforeImage = await storedFingerprint(disk);
    // The image and the records after it rebuild the live files byte for byte (nothing is pending: the change was just taken).
    const live = readTar(new Uint8Array(await new Blob(files.image().parts as BlobPart[]).arrayBuffer()));
    expect(fingerprint(live)).toEqual(beforeImage);
    (before as string[]).splice(0, (before as string[]).length, ...(beforeImage as string[]));
    await db.exec("CHECKPOINT"); // as the worker does before an image: the files change, so "after" differs from "before"
    const image: DatabaseImage = files.image(); // the database is idle from here on, so these views stay valid
    // Every moment near the end (the image's flush, the records emptied, the pointer), and a sample before.
    const tail = (total: number) => [...Array.from({ length: 12 }, () => rng.int(total - 40)), ...Array.from({ length: 41 }, (_, i) => total - 40 + i)];
    const imaged = await killEverywhere((s) => s.writeImage(image, { journalSeq: 11, schema: "test" }), tail);
    expect(imaged.before).toBeGreaterThan(0);
    expect(imaged.after).toBeGreaterThan(0);
    await db.close();
  }, 300_000);
});

describe("a file made smaller and then bigger again between two saves", () => {
  it("the image and the record rebuild the live files byte for byte (PGlite's truncate flag is followed)", async () => {
    const files = await openDatabaseFiles(undefined);
    const db = await pgliteOn(files);
    await db.exec("CREATE TABLE t (id int PRIMARY KEY, v text NOT NULL)");
    await db.query("INSERT INTO t SELECT g, repeat('a', 200) FROM generate_series(1, 3000) g");
    await db.exec("CHECKPOINT");
    const saved = readTar(new Uint8Array(await new Blob(files.image().parts as BlobPart[]).arrayBuffer()));
    // Within one save's interval: VACUUM cuts the emptied table file short, then COPY grows it again with fallocate
    // (which zero-fills in memory and records no byte range).
    await db.exec("DELETE FROM t");
    await db.exec("VACUUM t");
    const rows = Array.from({ length: 3000 }, (_, i) => `${i + 1}\t${"b".repeat(200)}`).join("\n") + "\n";
    await db.query("COPY t FROM '/dev/blob'", [], { blob: new Blob([rows]) });
    const record = files.takeChange();
    const rebuilt = new Map(saved);
    applyChange(rebuilt, record);
    const live = readTar(new Uint8Array(await new Blob(files.image().parts as BlobPart[]).arrayBuffer()));
    expect(fingerprint(rebuilt)).toEqual(fingerprint(live));
    await db.close();
  }, 60_000);
});

describe("a CHECKPOINT between two saves, with the worker's WAL settings", () => {
  it("the record carries the WAL file it deleted and the new one, and rebuilds the live files byte for byte", async () => {
    const files = await openDatabaseFiles(undefined);
    const db = await pgliteOn(files);
    await db.exec("CREATE TABLE t (id int PRIMARY KEY, v text NOT NULL)");
    await db.query("INSERT INTO t SELECT g, repeat('a', 200) FROM generate_series(1, 2000) g");
    await db.exec("CHECKPOINT");
    const saved = readTar(new Uint8Array(await new Blob(files.image().parts as BlobPart[]).arrayBuffer()));
    const walIn = (tree: FileTree) => [...tree.keys()].filter((path) => /^\/pg_wal\/[0-9A-F]{24}$/.test(path)).sort();
    // Within one save's interval, as PglitePool.recycleWal can: edits, a new segment, a CHECKPOINT (wal_recycle off deletes
    // the old segment), more edits.
    await db.query("UPDATE t SET v = repeat('b', 200) WHERE id % 3 = 0");
    await db.exec("SELECT pg_switch_wal()");
    await db.exec("CHECKPOINT");
    await db.query("UPDATE t SET v = repeat('c', 200) WHERE id % 5 = 0");
    const record = files.takeChange();
    const rebuilt = new Map(saved);
    applyChange(rebuilt, record);
    const live = readTar(new Uint8Array(await new Blob(files.image().parts as BlobPart[]).arrayBuffer()));
    expect(walIn(live)).not.toEqual(walIn(saved)); // the segment did change, so the record had a file to delete and one to add
    expect(fingerprint(rebuilt)).toEqual(fingerprint(live));
    await db.close();
    // And Postgres opens the rebuilt files with every row.
    const reopened = await openDatabaseFiles({ image: new Blob(tarParts(treeEntries(rebuilt)).parts as BlobPart[]), changes: [], meta: { journalSeq: 0, schema: "test" } });
    const again = await pgliteOn(reopened);
    expect((await again.query<{ n: number }>("SELECT count(*)::int AS n FROM t WHERE v LIKE 'c%'")).rows[0].n).toBe(400);
    await again.close();
  }, 60_000);
});
