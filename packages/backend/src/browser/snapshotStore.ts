// Where the worker keeps its saved database: a whole image (a tar of the database directory) and, after it, change records
// (what the files did since; fileFormats.ts). A save is usually one small record appended; now and then the image is
// written again and the records start over (saveLoop.ts decides when, with `imageDue`).
//
// PGlite itself runs in memory (a persistent PGlite filesystem is 6–10× slower in the browser and `opfs-ahp`
// does not exist on Safari: docs/research/browser-trial/README.md §3.3). Two stores, same contract:
//   • OPFS (files in the origin's private file system) — preferred; written with sync access handles, the one way every
//     engine with OPFS supports in a worker.
//   • IndexedDB — when OPFS cannot be used (older Safari, some private windows, a refused permission).
// What is read back is always the database as it was at one save, never a mix:
//   • a record carries a checksum, its image's generation and its number: a torn or stray one ends the list there;
//   • OPFS: a new image goes into the other image slot and its record file is emptied, and only then a pointer names them —
//     in one of two pointer files, each with a counter and a checksum, so a torn pointer leaves the other one current.
//     The previous image and its records are not touched until a later image replaces them.
//   • IndexedDB: the image (with the records cleared) and each record are one transaction each.
// A copy saved before change records existed (one image, pointer file `current` or IndexedDB key "database" without a
// generation) is read as an image with no records; the first save then writes a new image beside it (`imageDue` "now"),
// and the old one stays readable until the new one is complete.
//
// An older app must never take this format for "nothing saved yet" (it would start from the packaged database and its first
// save would write over the newer one: browser-app.md §12.1 "不降版、不蓋掉"). So the places an older app looks hold a
// tombstone it fails on — before the first image in this format is written, and from then on:
//   • OPFS `current` names slot-a with a size of -1: the older read finds the slot's size different (or the slot missing)
//     and the start fails; nothing is written. The legacy pointer it replaces is first kept as `current-before`.
//   • IndexedDB "database" holds bytes typed gzip that are not gzip: the older start fails loading them. The image is under
//     "image", written in the same transaction as the tombstone.

import { idbCommitted, idbRequest } from "./idb.js";
import { crc32, decodeChanges, decodeOne, encodeChange, type ChangeRecord, type FileChange } from "./fileFormats.js";
import type { DatabaseImage } from "./databaseFiles.js";

export type SnapshotStoreKind = "opfs" | "indexeddb" | "none";

/** What a copy remembers about itself (so a newer app can tell what it still has to do with it):
 *  `journalSeq` = the last logged write the copy already contains (journal.ts replays the ones after it);
 *  `schema` = the newest migration it was made with ("" for copies made before the app recorded it). */
export type CopyMeta = { journalSeq: number; schema: string };
export const NO_META: CopyMeta = { journalSeq: 0, schema: "" };

/** The saved database: the image, the records after it (oldest first), and the meta of the newest of them. */
export type SavedDatabase = { image: Blob; changes: ChangeRecord[]; meta: CopyMeta };

/** How much is kept: the image's size (null: no image in this format yet, so the next save must write one), the records'
 *  size, and whether a record could not be written (then the records no longer lead to the database: the next save is an image). */
export type StoredSizes = { image: number | null; records: number; broken: boolean };

export type SnapshotStore = {
  readonly kind: SnapshotStoreKind;
  /** The saved database, or undefined when nothing was saved yet. Rejects when what is stored cannot be read. */
  read(): Promise<SavedDatabase | undefined>;
  /** Make `image` the saved database, with no records after it. Call it inside a queue job and wait for it there: its
   *  parts are views of the live files. Resolves when durable; rejects (and keeps the previous database) if it could not be. */
  writeImage(image: DatabaseImage, meta: CopyMeta): Promise<void>;
  /** Append a change to the saved database. Resolves with the bytes written once durable. A failure marks the store broken. */
  appendChange(change: FileChange, meta: CopyMeta): Promise<number>;
  sizes(): StoredSizes;
  /** Forget everything ("start over"). */
  clear(): Promise<void>;
};

/** Records past this size are worth folding into a new image at the next quiet moment (saveLoop COMPACT_IDLE_MS). */
const SOON_MIN_BYTES = 16 * 1024 * 1024;
/** Past this the next save writes an image whatever the page is doing: reading many records back makes opening slower. */
const NOW_MIN_BYTES = 64 * 1024 * 1024;

/** Whether the next save should be a whole image: "now" (no image yet, a record was lost, or the records — with the change about
 *  to be taken — have grown as big as an image), "soon" (worth doing when the page is quiet), or "no". */
export function imageDue(sizes: StoredSizes, pendingBytes: number): "now" | "soon" | "no" {
  if (sizes.image === null || sizes.broken) return "now";
  if (pendingBytes >= Math.max(SOON_MIN_BYTES, sizes.image / 2)) return "now";
  if (sizes.records + pendingBytes >= Math.max(NOW_MIN_BYTES, sizes.image)) return "now";
  if (sizes.records >= Math.max(SOON_MIN_BYTES, sizes.image / 4)) return "soon";
  return "no";
}

const DIR = "onden-browser-app";
/** The pointer of a copy saved before change records existed. Read, never written; removed once a new image is current. */
const LEGACY_POINTER = "current";
/** The legacy pointer as it was before `current` became a tombstone, kept until an image in this format is current. */
const LEGACY_KEPT = "current-before";
/** What `current` holds once this format is in use: a pointer an older app parses and then refuses (no slot is -1 bytes). */
const TOMBSTONE_BYTES = 512;
const TOMBSTONE_POINTER = { slot: "slot-a", bytes: -1, savedAt: 0, type: "application/x-tar", note: "saved by a newer Onden; open it with that version" };
const POINTERS = ["pointer-a", "pointer-b"] as const;
// Named without ".tar.gz": what kind of bytes an image is is in the pointer.
const SLOTS = ["slot-a", "slot-b"] as const;
const RECORDS = { "slot-a": "changes-a", "slot-b": "changes-b" } as const;
type Slot = (typeof SLOTS)[number];
const TAR = "application/x-tar";
const GZIP = "application/x-gzip";

type LegacyPointer = { slot: Slot; bytes: number; type: string; meta?: Partial<CopyMeta> };
/** `count` grows with every pointer written; the higher valid one is current. `generation` is what the slot's records carry. */
type Pointer = { count: number; slot: Slot; bytes: number; type: string; generation: number; meta: CopyMeta };
const metaOf = (saved: { meta?: Partial<CopyMeta> } | undefined): CopyMeta => ({ ...NO_META, ...saved?.meta });

// Not in the Node typings the backend is checked with; the worker runtime has them.
type SyncAccessHandle = {
  getSize(): number;
  truncate(size: number): void;
  read(data: Uint8Array, options: { at: number }): number;
  write(data: Uint8Array, options: { at: number }): number;
  flush(): void;
  close(): void;
};

/** The OPFS directory the store keeps its files in: just the calls used, so a test can hand in a fake one. */
export type StoreDirectory = {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{ getFile(): Promise<Blob>; createSyncAccessHandle(): Promise<SyncAccessHandle> }>;
  removeEntry(name: string): Promise<void>;
};

async function openDirectory(): Promise<StoreDirectory> {
  const root = await navigator.storage.getDirectory();
  return (await root.getDirectoryHandle(DIR, { create: true })) as unknown as StoreDirectory;
}

/** Run `use` with a sync access handle of `name` (made if missing), closed afterwards. */
async function withHandle<T>(directory: StoreDirectory, name: string, use: (handle: SyncAccessHandle) => T): Promise<T> {
  const handle = await (await directory.getFileHandle(name, { create: true })).createSyncAccessHandle();
  try { return use(handle); } finally { handle.close(); }
}

function writeAll(handle: SyncAccessHandle, bytes: Uint8Array, at: number): number {
  let done = 0;
  while (done < bytes.byteLength) done += handle.write(bytes.subarray(done), { at: at + done });
  return at + done;
}

/** A file's bytes, or undefined when there is no such file. Any other failure is thrown: a pointer that could not be READ is not a
 *  pointer that is missing (taking it for missing would start from the packaged database and write over the saved one). */
async function readFileBytes(directory: StoreDirectory, name: string): Promise<Uint8Array | undefined> {
  let handle: Awaited<ReturnType<StoreDirectory["getFileHandle"]>>;
  try {
    handle = await directory.getFileHandle(name);
  } catch (error) {
    if ((error as { name?: string } | null)?.name === "NotFoundError") return undefined;
    throw error;
  }
  return new Uint8Array(await (await handle.getFile()).arrayBuffer());
}

/** A pointer file's text: the pointer and a checksum of it (a torn write fails the check). */
const pointerText = (pointer: Pointer): string => { const body = JSON.stringify(pointer); return JSON.stringify({ body, check: crc32(new TextEncoder().encode(body)) }); };

/** A pointer file: missing or empty → undefined; present but not a valid pointer (torn or damaged) → "unreadable". */
async function readPointer(directory: StoreDirectory, name: string): Promise<Pointer | "unreadable" | undefined> {
  const bytes = await readFileBytes(directory, name);
  if (!bytes?.byteLength) return undefined;
  try {
    const { body, check } = JSON.parse(new TextDecoder().decode(bytes)) as { body: string; check: number };
    if (crc32(new TextEncoder().encode(body)) !== check) return "unreadable";
    const pointer = JSON.parse(body) as Pointer;
    return SLOTS.includes(pointer.slot) && Number.isFinite(pointer.bytes) && Number.isFinite(pointer.count) ? pointer : "unreadable";
  } catch {
    return "unreadable";
  }
}

/** A legacy pointer (`current` as an older app wrote it, or the copy kept of it). The tombstone, a torn one, or none → undefined. */
async function readLegacyPointer(directory: StoreDirectory, name: string): Promise<{ pointer: LegacyPointer; bytes: Uint8Array } | undefined> {
  const bytes = await readFileBytes(directory, name);
  if (!bytes?.byteLength) return undefined;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as LegacyPointer;
    return SLOTS.includes(parsed.slot) && Number.isFinite(parsed.bytes) && parsed.bytes >= 0 ? { pointer: parsed, bytes } : undefined;
  } catch {
    return undefined;
  }
}

const isTombstone = async (directory: StoreDirectory): Promise<boolean> => {
  const bytes = await readFileBytes(directory, LEGACY_POINTER);
  try { return !!bytes && (JSON.parse(new TextDecoder().decode(bytes)) as { bytes?: number }).bytes === -1; } catch { return false; }
};

/** The OPFS store over `directory` (the real one when omitted; tests pass a fake that can fail part way). */
export async function createOpfsStore(directory?: StoreDirectory): Promise<SnapshotStore> {
  const dir = directory ?? (await openDirectory());
  // Prove file writing works here (some engines expose the directory but refuse sync handles): a throwaway file.
  await withHandle(dir, "probe", (handle) => { writeAll(handle, new Uint8Array([1]), 0); handle.flush(); });
  await dir.removeEntry("probe").catch(() => {});

  /** The current pointer and which pointer file holds it (undefined: none, or only a legacy copy). */
  let current: { pointer: Pointer; file: (typeof POINTERS)[number] } | undefined;
  /** A copy in the legacy format, and where its pointer was found (`current` itself, or the copy kept of it). */
  let legacy: { pointer: LegacyPointer; bytes: Uint8Array; from: typeof LEGACY_POINTER | typeof LEGACY_KEPT } | undefined;
  /** `current` already holds the tombstone (checked once per store, then kept so). */
  let tombstoned = false;
  /** Where the next record goes in the current record file, and its number. */
  let recordsEnd = 0;
  let nextSeq = 1;
  /** The record file still has bytes past `recordsEnd` (a torn record): cut them before the next append. */
  let cutTail = true;
  let broken = false;

  async function findCurrent(): Promise<void> {
    current = undefined;
    let unreadable = 0;
    for (const file of POINTERS) {
      const pointer = await readPointer(dir, file);
      if (pointer === "unreadable") unreadable++;
      else if (pointer && (!current || pointer.count > current.pointer.count)) current = { pointer, file };
    }
    // Pointers are written one at a time, alternating: only the very first can be torn with no other to fall back on.
    // Both present and neither valid is damage, not "nothing saved" (that would start over and write over it).
    if (!current && unreadable === POINTERS.length) throw new Error("the saved copy's pointers cannot be read");
    tombstoned = await isTombstone(dir);
    if (current) { legacy = undefined; return; }
    const fromCurrent = await readLegacyPointer(dir, LEGACY_POINTER);
    const kept = fromCurrent ? undefined : await readLegacyPointer(dir, LEGACY_KEPT);
    legacy = fromCurrent ? { ...fromCurrent, from: LEGACY_POINTER } : kept ? { ...kept, from: LEGACY_KEPT } : undefined;
  }

  /** Make `current` the tombstone, keeping a legacy pointer it replaces in `current-before` first (each flushed). */
  async function tombstone(): Promise<void> {
    if (tombstoned) return;
    if (legacy?.from === LEGACY_POINTER) {
      const kept = legacy.bytes;
      await withHandle(dir, LEGACY_KEPT, (handle) => { handle.truncate(0); writeAll(handle, kept, 0); handle.flush(); });
    }
    // Over the old pointer in place, without cutting the file first, as one write of one 512-byte sector padded with spaces
    // (JSON allows them): `current` is never empty or shorter than before, so an older app reads either its own pointer
    // (the slot it names is still untouched) or the tombstone. Storage writes a sector whole; a tear inside one is the one
    // case left (then the older app takes `current` for nothing), and this version mends it at its next image.
    const text = JSON.stringify(TOMBSTONE_POINTER);
    const padded = new TextEncoder().encode(text.padEnd(Math.max(TOMBSTONE_BYTES, legacy?.bytes.byteLength ?? 0), " "));
    await withHandle(dir, LEGACY_POINTER, (handle) => { writeAll(handle, padded, 0); handle.flush(); });
    tombstoned = true;
    if (legacy) legacy = { ...legacy, from: LEGACY_KEPT };
  }

  return {
    kind: "opfs",
    async read() {
      await findCurrent();
      if (current) {
        const { pointer } = current;
        const file = await (await dir.getFileHandle(pointer.slot)).getFile();
        if (file.size !== pointer.bytes) throw new Error("saved copy is incomplete");
        const records = (await readFileBytes(dir, RECORDS[pointer.slot])) ?? new Uint8Array(0);
        const { records: changes, end } = decodeChanges(records, pointer.generation);
        recordsEnd = end;
        nextSeq = changes.length + 1;
        cutTail = true;
        return { image: new Blob([file], { type: pointer.type }), changes, meta: changes.length ? changes[changes.length - 1].meta : pointer.meta };
      }
      if (!legacy) return undefined;
      const { pointer } = legacy;
      const file = await (await dir.getFileHandle(pointer.slot)).getFile();
      // The pointer is written after the slot, so a size mismatch means the slot was changed behind our back.
      if (file.size !== pointer.bytes) throw new Error("saved copy is incomplete");
      return { image: new Blob([file], { type: pointer.type }), changes: [], meta: metaOf(pointer) };
    },
    async writeImage(image, meta) {
      try {
        if (current === undefined && legacy === undefined) await findCurrent();
        // Before the first byte of this format: an older app opening the store from here on refuses it.
        await tombstone();
        const inUse = current?.pointer.slot ?? legacy?.pointer.slot;
        const slot: Slot = inUse === SLOTS[0] ? SLOTS[1] : SLOTS[0];
        // Every handle is opened before the first byte is written: the parts are views of live memory and must be written
        // in one go (nothing else runs in this queue job, but an await could let a timer in).
        const imageFile = await (await dir.getFileHandle(slot, { create: true })).createSyncAccessHandle();
        try {
          imageFile.truncate(0);
          let at = 0;
          for (const part of image.parts) at = writeAll(imageFile, part, at);
          imageFile.flush();
        } finally {
          imageFile.close();
        }
        await withHandle(dir, RECORDS[slot], (handle) => { handle.truncate(0); handle.flush(); });
        const count = (current?.pointer.count ?? 0) + 1;
        const pointer: Pointer = { count, slot, bytes: image.bytes, type: TAR, generation: count, meta };
        const file = current?.file === POINTERS[0] ? POINTERS[1] : POINTERS[0];
        await withHandle(dir, file, (handle) => { handle.truncate(0); writeAll(handle, new TextEncoder().encode(pointerText(pointer)), 0); handle.flush(); });
        current = { pointer, file };
        recordsEnd = 0;
        nextSeq = 1;
        cutTail = false;
        broken = false;
        if (legacy !== undefined) { legacy = undefined; await dir.removeEntry(LEGACY_KEPT).catch(() => {}); }
      } catch (error) {
        broken = true;
        throw error;
      }
    },
    async appendChange(change, meta) {
      try {
        if (!current || broken) throw new Error("no image to add the change to");
        const record = encodeChange(change, meta, current.pointer.generation, nextSeq);
        await withHandle(dir, RECORDS[current.pointer.slot], (handle) => {
          if (cutTail) handle.truncate(recordsEnd);
          writeAll(handle, record, recordsEnd);
          handle.flush();
        });
        cutTail = false;
        recordsEnd += record.byteLength;
        nextSeq++;
        return record.byteLength;
      } catch (error) {
        broken = true;
        throw error;
      }
    },
    sizes: () => ({ image: current ? current.pointer.bytes : null, records: recordsEnd, broken }),
    async clear() {
      // The tombstone goes last: until then an older app still refuses what is left.
      for (const name of [...POINTERS, LEGACY_KEPT, ...SLOTS, ...Object.values(RECORDS), LEGACY_POINTER]) await dir.removeEntry(name).catch(() => {});
      current = undefined;
      legacy = undefined;
      tombstoned = false;
      recordsEnd = 0;
      nextSeq = 1;
      broken = false;
    },
  };
}

const IDB_NAME = "onden-browser-app";
const IDB_STORE = "copies";
/** Where an older app looks: its copy (gzip, no generation), or — once this format is in use — the tombstone. */
const IDB_LEGACY_KEY = "database";
/** The image in this format. */
const IDB_IMAGE_KEY = "image";
/** Bytes typed gzip that are not gzip: an older app reading "database" fails to load them and does not start (nothing is written). */
const idbTombstone = () => ({ bytes: new TextEncoder().encode("saved by a newer Onden; open it with that version").buffer, type: GZIP, moved: IDB_IMAGE_KEY });
/** Records live in the same object store as the image (the database's version stays 1: an older app must reach the
 *  tombstone and fail there, not fail to open the database and run with nothing kept), under keys that sort in order. */
const recordKey = (seq: number) => `change-${String(seq).padStart(10, "0")}`;
const recordKeys = (from = 1) => IDBKeyRange.bound(recordKey(from), "change-￿");

type IdbImage = { bytes: ArrayBuffer; type: string; meta?: CopyMeta; generation?: number; moved?: string };

async function gzip(parts: Uint8Array[]): Promise<ArrayBuffer> {
  const stream = new Blob(parts as BlobPart[]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/** The IndexedDB store (exported for tests, which run it against a fake IndexedDB). */
export async function createIndexedDbStore(): Promise<SnapshotStore> {
  const open = indexedDB.open(IDB_NAME, 1);
  open.onupgradeneeded = () => { open.result.createObjectStore(IDB_STORE); };
  const db = await idbRequest(open);
  const store = (mode: IDBTransactionMode) => db.transaction(IDB_STORE, mode).objectStore(IDB_STORE);
  // `durability: "strict"` (Chromium, Firefox) asks for the write to reach the disk before oncomplete; Safari ignores it.
  const write = () => db.transaction(IDB_STORE, "readwrite", { durability: "strict" } as IDBTransactionOptions);
  let image: { bytes: number; generation: number } | null = null;
  let records = 0;
  let nextSeq = 1;
  /** Records past the last readable one are still stored (a damaged one ended the list): the next append removes them first. */
  let cutTail = false;
  let broken = false;
  return {
    kind: "indexeddb",
    async read() {
      const objects = store("readonly");
      const [current, older] = await Promise.all([
        idbRequest<IdbImage | undefined>(objects.get(IDB_IMAGE_KEY)),
        idbRequest<IdbImage | undefined>(objects.get(IDB_LEGACY_KEY)),
      ]);
      image = null;
      records = 0;
      cutTail = false;
      // Written in one transaction with the image: a tombstone without it is damage, not "nothing saved".
      if (!current && older?.moved) throw new Error("the saved copy cannot be read");
      // An image of this format left under "database" (before the tombstone existed) reads the same way.
      const saved = current ?? older;
      if (!saved) return undefined;
      const blob = new Blob([saved.bytes], { type: saved.type });
      if (saved.generation === undefined) return { image: blob, changes: [], meta: metaOf(saved) };
      const stored = (await idbRequest(store("readonly").getAll(recordKeys()))) as ArrayBuffer[];
      const changes: ChangeRecord[] = [];
      for (const bytes of stored) {
        const one = decodeOne(new Uint8Array(bytes), 0, saved.generation, changes.length + 1);
        if (!one) break;
        changes.push(one.record);
        records += bytes.byteLength;
      }
      cutTail = stored.length > changes.length;
      image = { bytes: saved.bytes.byteLength, generation: saved.generation };
      nextSeq = changes.length + 1;
      return { image: blob, changes, meta: changes.length ? changes[changes.length - 1].meta : metaOf(saved) };
    },
    async writeImage(whole, meta) {
      try {
        // Compressed: IndexedDB is slow with big values (about 6 MiB instead of 60). An ArrayBuffer, not a Blob: older WebKit
        // cannot store Blobs in IndexedDB.
        const bytes = await gzip(whole.parts);
        const generation = (image?.generation ?? 0) + 1;
        const transaction = write();
        const objects = transaction.objectStore(IDB_STORE);
        objects.delete(recordKeys());
        objects.put({ bytes, type: GZIP, meta, generation } satisfies IdbImage, IDB_IMAGE_KEY);
        objects.put(idbTombstone(), IDB_LEGACY_KEY);
        await idbCommitted(transaction);
        image = { bytes: bytes.byteLength, generation };
        records = 0;
        nextSeq = 1;
        cutTail = false;
        broken = false;
      } catch (error) {
        broken = true;
        throw error;
      }
    },
    async appendChange(change, meta) {
      try {
        if (!image || broken) throw new Error("no image to add the change to");
        const record = encodeChange(change, meta, image.generation, nextSeq);
        const transaction = write();
        const objects = transaction.objectStore(IDB_STORE);
        // Unreadable records after the last good one would otherwise follow this one at the next read.
        if (cutTail) objects.delete(recordKeys(nextSeq));
        // `add`, not `put`: a record already under this number means another writer got here (the store is then broken).
        objects.add(record.buffer, recordKey(nextSeq));
        await idbCommitted(transaction);
        cutTail = false;
        records += record.byteLength;
        nextSeq++;
        return record.byteLength;
      } catch (error) {
        broken = true;
        throw error;
      }
    },
    sizes: () => ({ image: image ? image.bytes : null, records, broken }),
    async clear() {
      const transaction = write();
      transaction.objectStore(IDB_STORE).clear();
      await idbCommitted(transaction);
      image = null;
      records = 0;
      nextSeq = 1;
      broken = false;
    },
  };
}

/** A store that keeps nothing: reading finds nothing, writing says so. */
function noSnapshotStore(): SnapshotStore {
  const refuse = async (): Promise<never> => { throw new Error("no place to keep a saved copy"); };
  return {
    kind: "none",
    read: async () => undefined,
    writeImage: refuse,
    appendChange: refuse,
    sizes: () => ({ image: null, records: 0, broken: false }),
    clear: async () => {},
  };
}

/** The best store this browser offers; "none" when neither works (the page then says nothing will be kept).
 *  `only: "indexeddb"` skips OPFS, to exercise the path Safari without usable file access takes (e2e: `?store=indexeddb`).
 *  `only: "none"` does not look at the browser's storage at all: a temporary session (`?temp=1`) must neither read, write
 *  nor erase what an ordinary session of the same browser keeps. */
export async function openSnapshotStore(only?: "indexeddb" | "none"): Promise<SnapshotStore> {
  if (only === "none") return noSnapshotStore();
  try {
    if (only !== "indexeddb" && typeof navigator.storage?.getDirectory === "function") return await createOpfsStore();
  } catch {
    // fall through to IndexedDB
  }
  try {
    if (typeof indexedDB !== "undefined") {
      const store = await createIndexedDbStore();
      await store.read(); // surfaces a blocked database now, not at the first save
      return store;
    }
  } catch {
    // fall through to none
  }
  return noSnapshotStore();
}
