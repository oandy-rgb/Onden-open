// The database folder of a PGlite node on a real disk (the desktop app), with flushes that reach the disk.
//
// PGlite as published never flushes: its start parameters turn fsync off (-F), its fdatasync answers 0 without doing
// anything, and its Node file system has no fsync operation, so a commit only reached the operating system's cache and a
// power cut could lose saves already reported as done, or leave a database that does not open. Here the file system gets
// the missing operation and Postgres is told to flush every commit with fsync() (dbPglite.ts openPglite).
// The browser app does not come here: its database has no folder on disk.
//
// `fs` is imported as a whole: the browser build replaces node:fs with a shim that has no fsyncSync, and bundles this file.

import fs from "node:fs";
import { dirname, join } from "node:path";
import type { PGliteOptions } from "@electric-sql/pglite";
import { log } from "./logger.js";

/** Start parameters for a folder on disk, after PGlite's own without -F. wal_sync_method=fsync because the default on
 *  this build, fdatasync, is the call that does nothing. */
export function durableStartParams(params: readonly string[]): string[] {
  return [...params.filter((p) => p !== "-F"), "-c", "fsync=on", "-c", "wal_sync_method=fsync"];
}

/** What a disk answers when it cannot flush a FOLDER at all: Windows (EPERM, EACCES), some network and special file systems
 *  (the rest). There is nothing else to call, and stopping would keep the app from ever opening there. */
const FOLDER_FLUSH_NOT_SUPPORTED = new Set(process.platform === "win32" ? ["EPERM", "EACCES"] : ["EINVAL", "EBADF", "ENOTSUP", "EOPNOTSUPP"]);

/** A file's failure is never ignored, nor a folder's that says the disk itself failed (EIO). */
function flush(fd: number): void {
  try {
    fs.fsyncSync(fd);
  } catch (error) {
    if (FOLDER_FLUSH_NOT_SUPPORTED.has((error as NodeJS.ErrnoException).code ?? "") && fs.fstatSync(fd).isDirectory()) return;
    throw error;
  }
}

type NodefsModule = { FS: { filesystems: { NODEFS: { stream_ops: { fsync?: (stream: { nfd: number }) => number } } } } };

/** A commit whose flush failed must not be answered as saved, and Postgres cannot be told: it would PANIC, and in PGlite
 *  a PANIC (like anything thrown from here) loops inside the query forever, with the app frozen. So the process ends, which
 *  is what a PANIC does on a server; the next start replays the WAL, and the desktop app says the backend stopped. */
function flushOrStop(fd: number): void {
  try {
    flush(fd);
  } catch (error) {
    log.error("pglite", `flushing the database to disk failed; stopping: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

/** PGlite's NodeFS on `dataDir`, plus fsync. */
export async function durableNodeFs(dataDir: string): Promise<NonNullable<PGliteOptions["fs"]>> {
  const { NodeFS } = await import("@electric-sql/pglite/nodefs");
  class DurableNodeFS extends NodeFS {
    override async init(...args: Parameters<InstanceType<typeof NodeFS>["init"]>) {
      const { emscriptenOpts } = await super.init(...args);
      const addFsync = (mod: unknown) => {
        const nodefs = (mod as NodefsModule).FS.filesystems.NODEFS;
        nodefs.stream_ops.fsync = (stream) => { flushOrStop(stream.nfd); return 0; };
      };
      return { emscriptenOpts: { ...emscriptenOpts, preRun: [...(emscriptenOpts.preRun as Array<(mod: unknown) => void>), addFsync] } };
    }
  }
  return new DurableNodeFS(dataDir);
}

export function holdsDatabase(dir: string): boolean {
  return fs.existsSync(join(dir, "PG_VERSION"));
}

/** Flush a whole folder and the folder that holds it. For a database just created: initdb writes it through a file system
 *  of its own that cannot flush, so nothing of it is known to be on the disk until this. */
export function flushTree(dir: string): void {
  const flushPath = (path: string, flags: "r" | "r+") => {
    const fd = fs.openSync(path, flags); // Windows refuses to flush a file opened for reading only
    try { flush(fd); } finally { fs.closeSync(fd); }
  };
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) flushPath(path, "r+");
    }
    flushPath(folder, "r");
  };
  walk(dir);
  flushPath(dirname(dir), "r");
}
