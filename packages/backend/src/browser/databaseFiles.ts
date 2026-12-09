// The database's files in the browser worker, and what changed in them since the last save.
//
// PGlite runs on its own MemfsFrontendFS: an ordinary in-memory file system (as fast as the plain one) whose writes are
// recorded. PGlite reports them after every query; here they are only remembered (paths and byte ranges, no bytes, no
// storage). A save then takes either
//   • a change (`takeChange`): the bytes of those ranges, read from memory — a few KB for an edit (Postgres writes its
//     log and keeps changed pages in memory until a checkpoint), or
//   • an image (`image`): every file, read in place (views of memory, not a copy).
// Both are taken inside one job of the worker's queue, between requests, so what they hold is the files at one moment:
// the same moment dumpDataDir used to copy, which Postgres opens like after a crash (its log brings every committed write).
// Where they are kept and in what order: snapshotStore.ts; the formats: fileFormats.ts; when: saveLoop.ts.

import type { PGlite, PGliteOptions } from "@electric-sql/pglite";
import { MemfsFrontendFS, type ChangeSet, type StorageBackend, type StorageEntry } from "@electric-sql/pglite/memfs-frontend";
import { applyChange, imageBytes, readTar, tarParts, treeEntries, type FileChange, type FileTree } from "./fileFormats.js";
import type { SavedDatabase } from "./snapshotStore.js";

/** Where PGlite keeps the database directory in its file system. */
const PGDATA = "/pglite/data";
/** Postgres writes in 8 KiB pages; a new file's all-zero pages are not stored (a fresh 16 MiB log segment is all zeros). */
const PAGE = 8192;
/** Past this many ranges in one file they are merged, so memory stays small however scattered the writes. */
const MERGE_RANGES_AT = 1024;

export type DatabaseImage = { parts: Uint8Array[]; bytes: number };

export type DatabaseFiles = {
  /** The file system to start PGlite with: it holds the saved database (image and changes) before Postgres starts. */
  readonly filesystem: NonNullable<PGliteOptions["fs"]>;
  /** About how many bytes the next change would hold (a save decides from it whether a whole image is cheaper). */
  pendingBytes(): number;
  /** The changes since the last change or image was taken, with their bytes. Call inside a queue job. */
  takeChange(): FileChange;
  /** Every file as it is now, as tar pieces that are views of memory: write them before the queue job ends. Also forgets the
   *  pending changes (the image holds them). Call inside a queue job. */
  image(): DatabaseImage;
};

type Pending = { full: boolean; size: number; ranges: Array<[number, number]> };

type MemNode = { contents: Uint8Array | null; usedBytes: number; mode: number };
type EmscriptenFs = {
  analyzePath(path: string): { exists: boolean; object: MemNode | null };
  readdir(path: string): string[];
  isFile(mode: number): boolean;
  isDir(mode: number): boolean;
};

class TrackedFilesystem extends MemfsFrontendFS {
  get fs(): EmscriptenFs { return (this.pg as PGlite).Module.FS as unknown as EmscriptenFs; }
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  const merged: Array<[number, number]> = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** The runs of `bytes` that are not all zeros, page by page. */
function nonZeroRuns(bytes: Uint8Array, size: number): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  for (let page = 0; page < size; page += PAGE) {
    const end = Math.min(page + PAGE, size);
    let zero = true;
    for (let i = page; i < end; i++) if (bytes[i] !== 0) { zero = false; break; }
    if (zero) continue;
    const last = runs[runs.length - 1];
    if (last && last[1] === page) last[1] = end; else runs.push([page, end]);
  }
  return runs;
}

/** The saved database as a tree of files: the image with every change after it applied. */
export async function savedTree(saved: SavedDatabase): Promise<FileTree> {
  const tree = readTar(await imageBytes(saved.image));
  for (const record of saved.changes) applyChange(tree, record.change);
  // A damaged image must not pass for an empty database (bytes that are not a tar, or a tar of something else).
  if (!tree.has("/PG_VERSION")) throw new Error("the saved copy is not a database directory");
  return tree;
}

/** The saved database as one tar (what "download the old data" hands over when the start failed). */
export async function wholeCopy(saved: SavedDatabase): Promise<Blob> {
  // Read through even with no changes to apply: an image that cannot be read is handed over as incomplete (copyForDownload),
  // not as the whole copy.
  const tree = await savedTree(saved);
  if (!saved.changes.length) return saved.image;
  const { parts } = tarParts(treeEntries(tree));
  return new Blob(parts as BlobPart[], { type: "application/x-tar" });
}

/** What "download the old data" hands over. `complete: false` means some changes after the image could not be applied
 *  (what is stored is damaged): `file` is then the image with the changes before the first that failed, the latest edits
 *  are not in it, and the page says so — a person keeps this file before starting over, so it must not pass for the whole copy. */
export type CopyForDownload = { file: Blob; complete: boolean };

export async function copyForDownload(saved: SavedDatabase): Promise<CopyForDownload> {
  try {
    return { file: await wholeCopy(saved), complete: true };
  } catch {
    // Apply what can be: each change on a copy of the tree, so a change that fails part way leaves no half of itself.
    let tree: FileTree;
    try { tree = readTar(await imageBytes(saved.image)); } catch { return { file: saved.image, complete: false }; }
    for (const record of saved.changes) {
      const next: FileTree = new Map([...tree].map(([path, data]) => [path, data && data.slice()]));
      try { applyChange(next, record.change); } catch { break; }
      tree = next;
    }
    const { parts } = tarParts(treeEntries(tree));
    return { file: new Blob(parts as BlobPart[], { type: "application/x-tar" }), complete: false };
  }
}

/** Files for PGlite to start from: `saved` (undefined on a first open, which then loads the packaged database through
 *  PGlite's own loadDataDir, recorded as changes like any other write). `track: false` (a store that keeps nothing,
 *  `?temp=1`): no change is ever taken, so none is remembered (an image is still whole). */
export async function openDatabaseFiles(saved: SavedDatabase | undefined, options: { track?: boolean } = {}): Promise<DatabaseFiles> {
  const track = options.track ?? true;
  let start: FileTree | undefined = saved ? await savedTree(saved) : undefined;
  let ops: FileChange["ops"] = [];
  let files = new Map<string, Pending>();

  const backend: StorageBackend = {
    async init() {},
    async *load(): AsyncIterable<StorageEntry> {
      const tree = start;
      start = undefined; // the memory file system owns the bytes from here on
      if (!tree) return;
      for (const [path, data] of treeEntries(tree)) {
        yield data === null ? { kind: "dir", path } : { kind: "file", path, data };
      }
    },
    // After every query: remember what changed. The bytes PGlite copied for it are dropped; they are read again at a save.
    async apply(change: ChangeSet) {
      if (!track) return;
      ops.push(...change.ops);
      for (const group of [change.files.wal, change.files.data, change.files.control]) {
        for (const file of group) {
          let pending = files.get(file.path);
          if (!pending) { pending = { full: false, size: file.size, ranges: [] }; files.set(file.path, pending); }
          pending.size = file.size;
          // `truncate` (PGlite: the file's size was set — cut short, or grown by fallocate, which zero-fills in memory and
          // records no range) means the ranges no longer say every byte that differs from the last save: a file cut short and
          // grown back has zeros in memory where the saved file still has its old bytes. Such a file is taken whole (its
          // non-zero pages, rebuilt from zeros: fileFormats.ts applyChange). Postgres sets a size rarely (VACUUM cutting a
          // table, a bulk COPY extending one), so this costs little; an ordinary edit only writes.
          if (file.full || file.truncate) { pending.full = true; pending.ranges = []; continue; }
          if (pending.full) continue;
          for (const chunk of file.chunks) pending.ranges.push([chunk.at, chunk.at + chunk.data.byteLength]);
          if (pending.ranges.length > MERGE_RANGES_AT) pending.ranges = mergeRanges(pending.ranges);
        }
      }
    },
    async close() {},
  };
  const filesystem = new TrackedFilesystem(backend);

  const node = (path: string): MemNode | undefined => {
    const found = filesystem.fs.analyzePath(PGDATA + path);
    return found.exists && found.object && filesystem.fs.isFile(found.object.mode) ? found.object : undefined;
  };

  return {
    filesystem,
    pendingBytes() {
      let bytes = 0;
      for (const pending of files.values()) {
        if (pending.full) bytes += pending.size;
        else for (const [start, end] of pending.ranges) bytes += Math.min(end, pending.size) - start;
      }
      return bytes;
    },
    takeChange() {
      const change: FileChange = { ops, files: [] };
      for (const [path, pending] of files) {
        const file = node(path);
        if (!file) continue; // removed again since: the ops say so
        const size = file.usedBytes;
        const contents = file.contents ?? new Uint8Array(0);
        const ranges = pending.full ? nonZeroRuns(contents, size) : mergeRanges(pending.ranges);
        const chunks: FileChange["files"][number]["chunks"] = [];
        for (const [start, rangeEnd] of ranges) {
          const end = Math.min(rangeEnd, size);
          if (start < end) chunks.push({ at: start, data: contents.slice(start, end) });
        }
        change.files.push({ path, size, full: pending.full, chunks });
      }
      ops = [];
      files = new Map();
      return change;
    },
    image() {
      ops = [];
      files = new Map();
      const entries: Array<[string, Uint8Array | null]> = [];
      const walk = (dir: string) => {
        for (const name of filesystem.fs.readdir(PGDATA + dir)) {
          if (name === "." || name === "..") continue;
          const path = `${dir}/${name}`;
          const found = filesystem.fs.analyzePath(PGDATA + path).object;
          if (!found) continue;
          if (filesystem.fs.isDir(found.mode)) { entries.push([path, null]); walk(path); }
          else if (filesystem.fs.isFile(found.mode)) entries.push([path, (found.contents ?? new Uint8Array(0)).subarray(0, found.usedBytes)]);
        }
      };
      walk("");
      return tarParts(entries);
    },
  };
}
