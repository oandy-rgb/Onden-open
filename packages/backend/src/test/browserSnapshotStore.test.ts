// The browser worker's saved-database store and its byte formats (src/browser/snapshotStore.ts, fileFormats.ts):
// records and images read back, a copy saved before change records existed is read and upgraded without being touched
// until the new image is whole, the IndexedDB store keeps the same contract, and "start over" leaves nothing.
import { PROPS_SEED } from "./helpers/propsConfig.js";
import "fake-indexeddb/auto";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { applyChange, decodeChanges, encodeChange, readTar, tarParts, treeEntries, type FileChange, type FileTree } from "../browser/fileFormats.js";
import { createIndexedDbStore, createOpfsStore, imageDue, type StoreDirectory } from "../browser/snapshotStore.js";
import { copyForDownload, savedTree } from "../browser/databaseFiles.js";
import { CrashingDisk, Crashed } from "./helpers/crashingDisk.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { olderIndexedDbRead, olderOpfsRead } from "./helpers/olderBrowserStore.js";

const seed = PROPS_SEED;
const rng = makeRng(seed);
const meta = (journalSeq: number) => ({ journalSeq, schema: "s" });
const bytes = (n: number, fill = 7) => new Uint8Array(n).fill(fill);
/** A tree as a database directory has it: PG_VERSION is always there (savedTree refuses one without). */
const tree = (entries: Array<[string, Uint8Array | null]>): FileTree => new Map([["/PG_VERSION", new TextEncoder().encode("17\n")], ...entries]);
const image = (t: FileTree) => tarParts(treeEntries(t));
const tarBytes = (t: FileTree) => new Uint8Array(Buffer.concat(image(t).parts));
const asText = (t: FileTree) => [...t].map(([p, d]) => `${p}:${d === null ? "dir" : Buffer.from(d).toString("hex")}`).sort();
const change = (files: FileChange["files"], ops: FileChange["ops"] = []): FileChange => ({ ops, files });

describe("file formats", () => {
  it("a tar written here reads back to the same tree, long names included", () => {
    const long = `/base/${"d".repeat(60)}/${"e".repeat(60)}/file`;
    const t = tree([["/base", null], [`/base/${"d".repeat(60)}`, null], [`/base/${"d".repeat(60)}/${"e".repeat(60)}`, null], [long, bytes(1000)], ["/PG_VERSION", new TextEncoder().encode("17\n")], ["/empty", new Uint8Array(0)]]);
    expect(asText(readTar(tarBytes(t)))).toEqual(asText(t));
  });

  it("a record reads back; a torn one, one of another image, or one out of order ends the list there", () => {
    const one = encodeChange(change([{ path: "/a", size: 10, full: false, chunks: [{ at: 2, data: bytes(3) }] }]), meta(5), 7, 1);
    const two = encodeChange(change([], [{ op: "remove", path: "/b" }]), meta(6), 7, 2);
    const both = new Uint8Array([...one, ...two]);
    const read = decodeChanges(both, 7);
    expect(read.records.map((r) => r.meta.journalSeq)).toEqual([5, 6]);
    expect(read.end).toBe(both.byteLength);
    // Torn anywhere inside the second record (seed decides where): only the first is kept.
    const cut = one.byteLength + 1 + rng.int(two.byteLength - 1);
    expect(decodeChanges(both.subarray(0, cut), 7)).toMatchObject({ end: one.byteLength });
    // A flipped byte in the body fails its checksum.
    const flipped = both.slice();
    flipped[one.byteLength + 30 + rng.int(two.byteLength - 30)] ^= 0xff;
    expect(decodeChanges(flipped, 7).records).toHaveLength(1);
    expect(decodeChanges(both, 8).records).toHaveLength(0); // another image's records
    expect(decodeChanges(two, 7).records).toHaveLength(0); // number 2 with no number 1 before it
  });

  it("applying a change: ops first, a full file rebuilt from zeros, a partial one keeps its bytes and takes its new size", () => {
    const t = tree([["/d", null], ["/d/x", bytes(4, 1)], ["/keep", bytes(6, 2)], ["/grow", bytes(2, 3)]]);
    applyChange(t, change([
      { path: "/keep", size: 6, full: false, chunks: [{ at: 1, data: bytes(2, 9) }] },
      { path: "/grow", size: 5, full: false, chunks: [{ at: 4, data: bytes(1, 8) }] },
      { path: "/new", size: 4, full: true, chunks: [{ at: 2, data: bytes(1, 5) }] },
    ], [{ op: "remove", path: "/d" }, { op: "mkdir", path: "/e" }]));
    expect(asText(t)).toEqual(asText(tree([
      ["/e", null], ["/keep", new Uint8Array([2, 9, 9, 2, 2, 2])], ["/grow", new Uint8Array([3, 3, 0, 0, 8])], ["/new", new Uint8Array([0, 0, 5, 0])],
    ])));
  });

  it("when an image is due: none yet or a lost record → now; records as big as an image → now; a quarter of one → soon", () => {
    const MiB = 1024 * 1024;
    expect(imageDue({ image: null, records: 0, broken: false }, 0)).toBe("now");
    expect(imageDue({ image: 64 * MiB, records: 0, broken: true }, 0)).toBe("now");
    expect(imageDue({ image: 64 * MiB, records: 1 * MiB, broken: false }, 20_000)).toBe("no");
    expect(imageDue({ image: 64 * MiB, records: 16 * MiB, broken: false }, 0)).toBe("soon");
    expect(imageDue({ image: 64 * MiB, records: 60 * MiB, broken: false }, 5 * MiB)).toBe("now");
    expect(imageDue({ image: 64 * MiB, records: 0, broken: false }, 40 * MiB)).toBe("now"); // a change half the image (a restore)
  });
});

/** A copy as an app from before change records left it in OPFS: one tar, pointer file `current`. */
function legacyDisk(t: FileTree): CrashingDisk {
  const disk = new CrashingDisk();
  const dir = disk.directory(rng);
  const tar = tarBytes(t);
  return Object.assign(disk, {
    async plant() {
      for (const [name, data] of [["slot-a", tar], ["current", new TextEncoder().encode(JSON.stringify({ slot: "slot-a", bytes: tar.byteLength, savedAt: 1, type: "application/x-tar", meta: meta(3) }))]] as const) {
        const handle = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
        handle.write(data, { at: 0 });
        handle.flush();
        handle.close();
      }
    },
  });
}

describe("OPFS store", () => {
  it("reads a copy saved before change records existed, writes the next image beside it, and leaves it readable until that image is whole", async () => {
    const old = tree([["/base", null], ["/base/1", bytes(9000, 4)], ["/PG_VERSION", bytes(3, 1)]]);
    const disk = legacyDisk(old);
    await (disk as unknown as { plant(): Promise<void> }).plant();
    const store = await createOpfsStore(disk.directory(rng));
    const saved = await store.read();
    expect(saved).toMatchObject({ changes: [], meta: meta(3) });
    expect(asText(await savedTree(saved!))).toEqual(asText(old));
    expect(store.sizes().image).toBeNull(); // so the first save is an image

    const next = tree([...old, ["/base/2", bytes(100, 5)]]);
    // Killed during that image at each of its moments: the old copy or the new image is read, never neither.
    const counting = disk.clone().directory(rng);
    const measure = await createOpfsStore(counting);
    await measure.read();
    await measure.writeImage(image(next), meta(4));
    let keptOld = 0;
    for (let k = 0; k < counting.used(); k++) {
      const copy = disk.clone();
      try {
        const dying = await createOpfsStore(copy.directory(rng, k));
        await dying.read();
        await dying.writeImage(image(next), meta(4));
      } catch (error) {
        if (!(error instanceof Crashed)) throw error;
      }
      const reopened = await (await createOpfsStore(copy.directory(rng))).read();
      const text = asText(await savedTree(reopened!));
      expect([asText(old), asText(next)]).toContainEqual(text);
      if (JSON.stringify(text) === JSON.stringify(asText(old))) keptOld++;
    }
    expect(keptOld).toBeGreaterThan(0);

    await store.writeImage(image(next), meta(4));
    await store.appendChange(change([{ path: "/base/2", size: 100, full: false, chunks: [{ at: 0, data: bytes(1, 6) }] }]), meta(5));
    const again = await createOpfsStore(disk.directory(rng));
    const reread = await again.read();
    expect(reread?.meta).toEqual(meta(5));
    const expected = tree([...next]);
    applyChange(expected, change([{ path: "/base/2", size: 100, full: false, chunks: [{ at: 0, data: bytes(1, 6) }] }]));
    expect(asText(await savedTree(reread!))).toEqual(asText(expected));
  });

  it("start over leaves nothing to read", async () => {
    const disk = new CrashingDisk();
    const store = await createOpfsStore(disk.directory(rng));
    await store.writeImage(image(tree([["/a", bytes(10)]])), meta(1));
    await store.appendChange(change([{ path: "/a", size: 10, full: false, chunks: [{ at: 0, data: bytes(1, 1) }] }]), meta(2));
    await store.clear();
    expect(await (await createOpfsStore(disk.directory(rng))).read()).toBeUndefined();
  });
});

/** `directory`, and from `full = true` on a browser with no room left: no new file, and a write that would make a file longer stores nothing; `saysSo` false is what Chromium 148
 *  does (the write answers the full count, the flush no error), true is the error the standard asks for. */
function runsOutOfRoom(directory: StoreDirectory, saysSo: boolean): StoreDirectory & { full: boolean } {
  const full = () => new DOMException("full", "QuotaExceededError");
  const disk = {
    ...directory,
    full: false,
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!disk.full) return directory.getFileHandle(name, options);
      const file = await directory.getFileHandle(name).catch((error: unknown) => { throw options?.create ? full() : error; });
      return {
        getFile: () => file.getFile(),
        async createSyncAccessHandle() {
          const handle = await file.createSyncAccessHandle();
          return {
            ...handle,
            write(data: Uint8Array, where: { at: number }) {
              if (where.at + data.byteLength <= handle.getSize()) return handle.write(data, where);
              if (saysSo) throw full();
              return data.byteLength;
            },
          };
        },
      };
    },
  };
  return disk;
}

describe("a browser with no room left", () => {
  const first = tree([["/a", bytes(64)]]);
  const edit = change([{ path: "/a", size: 64, full: false, chunks: [{ at: 0, data: bytes(1, 9) }] }]);

  for (const saysSo of [true, false]) {
    it(`fails a save it did not store, and keeps the copy before it (${saysSo ? "the write fails" : "the write is called done"})`, async () => {
      const directory = new CrashingDisk().directory(rng);
      const disk = runsOutOfRoom(directory, saysSo);
      const store = await createOpfsStore(disk);
      await store.writeImage(image(first), meta(1));
      disk.full = true;
      await expect(store.appendChange(edit, meta(2))).rejects.toMatchObject({ name: "QuotaExceededError" });
      expect(store.sizes().broken).toBe(true);
      await expect(store.writeImage(image(tree([["/a", bytes(64, 9)]])), meta(2))).rejects.toMatchObject({ name: "QuotaExceededError" });
      // With room again, the copy from before both is what opens.
      const saved = await (await createOpfsStore(directory)).read();
      expect(saved).toMatchObject({ changes: [], meta: meta(1) });
      expect(asText(await savedTree(saved!))).toEqual(asText(first));
    });
  }
});

describe("IndexedDB store", () => {
  it("reads an older copy (gzip, no generation), upgrades it with an image, keeps records, and starts over", async () => {
    const old = tree([["/base", null], ["/base/1", bytes(5000, 4)]]);
    // What an older app left: key "database", gzip bytes, no generation.
    const open = indexedDB.open("onden-browser-app", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("copies"); };
    const db = await new Promise<IDBDatabase>((ok) => { open.onsuccess = () => ok(open.result); });
    await new Promise<void>((ok) => {
      const tx = db.transaction("copies", "readwrite");
      tx.objectStore("copies").put({ bytes: new Uint8Array(gzipSync(tarBytes(old))).buffer, type: "application/x-gzip", meta: meta(2) }, "database");
      tx.oncomplete = () => ok();
    });
    db.close();

    const store = await createIndexedDbStore();
    const saved = await store.read();
    expect(saved).toMatchObject({ changes: [], meta: meta(2) });
    expect(asText(await savedTree(saved!))).toEqual(asText(old));
    expect(store.sizes().image).toBeNull();
    await expect(store.appendChange(change([]), meta(3))).rejects.toThrow(); // no image in this format yet

    const next = tree([...old, ["/b", bytes(10, 1)]]);
    await store.writeImage(image(next), meta(3));
    const edit = change([{ path: "/b", size: 12, full: false, chunks: [{ at: 10, data: bytes(2, 9) }] }]);
    await store.appendChange(edit, meta(4));
    const reread = await (await createIndexedDbStore()).read();
    expect(reread?.meta).toEqual(meta(4));
    applyChange(next, edit);
    expect(asText(await savedTree(reread!))).toEqual(asText(next));

    await store.clear();
    expect(await (await createIndexedDbStore()).read()).toBeUndefined();
  });
});

describe("download the old data", () => {
  const base = tree([["/base", null], ["/base/1", bytes(16, 4)]]);
  const saved = (changes: FileChange[]) => ({
    image: new Blob(image(base).parts as BlobPart[]),
    changes: changes.map((c, i) => ({ change: c, meta: meta(i + 1) })),
    meta: meta(changes.length),
  });

  it("hands over the image with every saved change applied, marked complete", async () => {
    const copy = await copyForDownload(saved([change([{ path: "/base/1", size: 16, full: false, chunks: [{ at: 0, data: bytes(2, 9) }] }])]));
    expect(copy.complete).toBe(true);
    expect(asText(readTar(new Uint8Array(await copy.file.arrayBuffer())))).toEqual(asText(tree([
      ["/base", null], ["/base/1", new Uint8Array([9, 9, ...bytes(14, 4)])],
    ])));
  });

  it("a change that cannot be applied gives the older image and says it is incomplete, not the image passed off as the whole copy", async () => {
    // A chunk past the end of its file: what is stored is damaged.
    const damaged = saved([change([{ path: "/base/1", size: 4, full: false, chunks: [{ at: 64, data: bytes(1, 9) }] }])]);
    await expect(savedTree(damaged)).rejects.toThrow();
    const copy = await copyForDownload(damaged);
    expect(copy.complete).toBe(false);
    expect(asText(readTar(new Uint8Array(await copy.file.arrayBuffer())))).toEqual(asText(base));
  });

  it("the changes before the one that cannot be applied are in it (still marked incomplete)", async () => {
    const good = change([{ path: "/base/1", size: 16, full: false, chunks: [{ at: 0, data: bytes(2, 9) }] }]);
    const bad = change([{ path: "/base/1", size: 4, full: false, chunks: [{ at: 64, data: bytes(1, 9) }] }]);
    const copy = await copyForDownload(saved([good, bad, good]));
    expect(copy.complete).toBe(false);
    expect(asText(readTar(new Uint8Array(await copy.file.arrayBuffer())))).toEqual(asText(tree([
      ["/base", null], ["/base/1", new Uint8Array([9, 9, ...bytes(14, 4)])],
    ])));
  });
});

// A rollback of the browser app (deploying an older build over this one) must not open this format as "nothing saved yet":
// the older app would start from the packaged database and its first save would write over the newer copy, or it would
// open the image without the changes after it and save that over them. It must fail to start instead (nothing is written).
describe("an older app opening what this version saved", () => {
  const t = tree([["/base", null], ["/base/1", bytes(9000, 4)], ["/PG_VERSION", bytes(3, 1)]]);

  it("OPFS: refuses it (fails, never 'nothing saved'), from a new store or one upgraded from its own format, at every moment of the first image", async () => {
    const fresh = new CrashingDisk();
    const store = await createOpfsStore(fresh.directory(rng));
    await store.writeImage(image(t), meta(1));
    await store.appendChange(change([{ path: "/base/1", size: 9000, full: false, chunks: [{ at: 0, data: bytes(1, 6) }] }]), meta(2));
    await expect(olderOpfsRead(fresh.directory(rng))).rejects.toThrow();
    await store.writeImage(image(t), meta(3)); // the second image goes into the other slot
    await expect(olderOpfsRead(fresh.directory(rng))).rejects.toThrow();

    const old = legacyDisk(t);
    await (old as unknown as { plant(): Promise<void> }).plant();
    const oldTar = tarBytes(t);
    const next = tree([...t, ["/base/2", bytes(100, 5)]]);
    const counting = old.clone().directory(rng);
    const measure = await createOpfsStore(counting);
    await measure.read();
    await measure.writeImage(image(next), meta(4));
    await expect(olderOpfsRead(old.clone().directory(rng))).resolves.toBeDefined(); // the planted copy itself is the older app's
    let tornTombstones = 0;
    for (let k = 0; k <= counting.used(); k++) {
      const copy = old.clone();
      try {
        const dying = await createOpfsStore(copy.directory(rng, k));
        await dying.read();
        await dying.writeImage(image(next), meta(4));
      } catch (error) {
        if (!(error instanceof Crashed)) throw error;
      }
      // The older app either still finds its own copy, untouched, or refuses; this version reads the old copy or the new image.
      const olderSees = await olderOpfsRead(copy.directory(rng)).then((blob) => blob, () => "refused" as const);
      // The fake disk tears a write anywhere, even inside the 512 bytes of the tombstone (real storage writes a sector whole):
      // that one death is the case left, and this version mends it on its next image (below).
      if (olderSees === undefined) { expect(copy.deaths.at(-1)).toBe("current"); tornTombstones++; }
      else if (olderSees !== "refused") expect(Buffer.from(await olderSees.arrayBuffer()).equals(Buffer.from(oldTar))).toBe(true);
      const again = await createOpfsStore(copy.directory(rng));
      const reopened = await again.read();
      expect([asText(t), asText(next)]).toContainEqual(asText(await savedTree(reopened!)));
      // This version's next image leaves a tombstone the older app refuses, whatever the death left.
      await again.writeImage(image(next), meta(5));
      await expect(olderOpfsRead(copy.directory(rng))).rejects.toThrow();
    }
    console.log(`[older app] ${tornTombstones} deaths tore the tombstone itself`);
  });

  it("IndexedDB: what the older app reads under its key fails to load, so it does not start (and never reads the image without its changes)", async () => {
    const store = await createIndexedDbStore();
    await store.clear();
    await store.writeImage(image(t), meta(1));
    await store.appendChange(change([{ path: "/base/1", size: 9000, full: false, chunks: [{ at: 0, data: bytes(1, 6) }] }]), meta(2));
    const olderSees = await olderIndexedDbRead();
    expect(olderSees).toBeDefined();
    // The older app hands it to PGlite's loadDataDir as gzip (its type says so), which gunzips it first and rejects
    // (checked against PGlite 0.5.14: `waitReady` rejects with a TypeError); here the gunzip alone.
    expect(olderSees!.type).toBe("application/x-gzip");
    const olderBytes = Buffer.from(await olderSees!.arrayBuffer());
    expect(() => gunzipSync(olderBytes)).toThrow();
    // This version still reads its own.
    expect((await (await createIndexedDbStore()).read())?.meta).toEqual(meta(2));
    await store.clear();
  }, 60_000);
});

describe("damage is not 'nothing saved'", () => {
  it("OPFS: both pointer files present and neither readable → reading fails (it does not start over and write over them)", async () => {
    const disk = new CrashingDisk();
    const store = await createOpfsStore(disk.directory(rng));
    await store.writeImage(image(tree([["/a", bytes(10)]])), meta(1));
    await store.writeImage(image(tree([["/a", bytes(10, 2)]])), meta(2));
    const dir = disk.directory(rng);
    for (const name of ["pointer-a", "pointer-b"]) {
      const file = await dir.getFileHandle(name);
      // Damage a byte that really changes: writing "{" over a "{" that is already there leaves the file as it was.
      const was = new Uint8Array(await (await file.getFile()).arrayBuffer());
      const handle = await file.createSyncAccessHandle();
      const brace = "{".charCodeAt(0);
      const places = [...Array(20).keys()].map((i) => 3 + i).filter((at) => at < was.length && was[at] !== brace);
      expect(places.length).toBeGreaterThan(0);
      handle.write(new TextEncoder().encode("{"), { at: places[rng.int(places.length)]! });
      handle.flush();
      handle.close();
    }
    await expect((await createOpfsStore(disk.directory(rng))).read()).rejects.toThrow();
  });

  it("IndexedDB: records after a damaged one are removed with the next append, so they never follow it", async () => {
    const store = await createIndexedDbStore();
    await store.clear();
    const t = tree([["/a", bytes(64)]]);
    await store.writeImage(image(t), meta(1));
    const edit = (at: number, fill: number) => change([{ path: "/a", size: 64, full: false, chunks: [{ at, data: bytes(1, fill) }] }]);
    for (let i = 1; i <= 3; i++) await store.appendChange(edit(i, i), meta(1 + i));
    // Damage record 2 in place.
    const open = indexedDB.open("onden-browser-app", 1);
    const db = await new Promise<IDBDatabase>((ok) => { open.onsuccess = () => ok(open.result); });
    await new Promise<void>((ok) => { const tx = db.transaction("copies", "readwrite"); tx.objectStore("copies").put(new Uint8Array(40).buffer, "change-0000000002"); tx.oncomplete = () => ok(); });
    db.close();
    const reopened = await createIndexedDbStore();
    expect((await reopened.read())?.changes).toHaveLength(1);
    await reopened.appendChange(edit(9, 9), meta(9));
    const after = await (await createIndexedDbStore()).read();
    expect(after?.changes.map((c) => c.meta.journalSeq)).toEqual([2, 9]);
    const expected = tree([["/a", bytes(64)]]);
    applyChange(expected, edit(1, 1));
    applyChange(expected, edit(9, 9));
    expect(asText(await savedTree(after!))).toEqual(asText(expected));
    await store.clear();
  });
});

describe("an image that is not a database", () => {
  it("is refused when read, and its download is marked incomplete — never an empty database passed off as the whole copy", async () => {
    for (const bytes of [new TextEncoder().encode("not a tar"), new Uint8Array(1024), tarBytes(new Map([["/other", new Uint8Array(4)]]))]) {
      const saved = { image: new Blob([bytes]), changes: [], meta: meta(1) };
      await expect(savedTree(saved)).rejects.toThrow();
      expect((await copyForDownload(saved)).complete).toBe(false);
    }
  });
});

// "Start over" and 「改回連著伺服器」 clear a copy that may sit on a shared computer: a file that stays is the caller's to hear of.
describe("clearing a copy the browser will not delete", () => {
  /** A saved copy in OPFS, and a directory over it whose removals of `stuck` files fail (or, `quietly`, answer and remove nothing). */
  async function saved(stuck: (name: string) => boolean, quietly = false) {
    const disk = new CrashingDisk();
    const directory = disk.directory(rng);
    let refusing = true;
    const guarded: StoreDirectory = { ...directory, removeEntry: async (name) => {
      if (refusing && stuck(name)) { if (quietly) return; throw new DOMException("refused by this test", "NoModificationAllowedError"); }
      return directory.removeEntry(name);
    } };
    const store = await createOpfsStore(guarded);
    await store.writeImage(image(tree([["/a", bytes(3)]])), meta(1));
    return { disk, store, mend: () => { refusing = false; } };
  }
  const left = async (disk: CrashingDisk) => {
    const directory = disk.directory(rng);
    const found: string[] = [];
    for (const name of ["pointer-a", "pointer-b", "slot-a", "slot-b", "changes-a", "changes-b", "current", "current-before"]) {
      if (await directory.getFileHandle(name).then(() => true, () => false)) found.push(name);
    }
    return found;
  };

  it.each([
    ["a removal that fails", false],
    ["a removal that answers and removes nothing", true],
  ])("%s: clear says so, the copy still opens, and clears once it can", async (_name, quietly) => {
    const { disk, store, mend } = await saved(() => true, quietly);
    await expect(store.clear()).rejects.toThrow();
    const reopened = await createOpfsStore(disk.directory(rng));
    expect(await reopened.read()).toBeDefined();
    mend();
    await store.clear();
    expect(await left(disk)).toEqual([]);
  });

  it("one file that stays: every other file of the notes goes, and what names it and keeps an older app out stays", async () => {
    const { disk, store, mend } = await saved((name) => name === "slot-a");
    await expect(store.clear()).rejects.toThrow();
    expect(await left(disk)).toEqual(expect.arrayContaining(["slot-a", "current"]));
    expect(await left(disk)).not.toContain("changes-a");
    mend();
    await store.clear();
    expect(await left(disk)).toEqual([]);
  });
});
