// What exports and the full backup put into a zip: texts, files on disk and stored media, written with backpressure
// (zip.ts): the producer waits while the reader is behind, so a large export or backup holds one entry's chunk in
// memory at a time instead of the whole workspace (the VPS has little RAM).

import { createReadStream } from "node:fs";
import type { Readable } from "node:stream";
import { mediaFiles } from "./mediaFiles.js";
import { onBeforePoolEnd } from "../dbClose.js";
import { log } from "../logger.js";
import { isZipClosed, writeZip } from "./zip.js";

/** What an archive writer needs to add entries. A writer that only needs this works the same whether the entries go
 *  into the zip as they are made (PacedArchive) or are collected first (backupArchive.ts reads inside a database
 *  snapshot and writes after it). */
export type ArchiveSink = Pick<PacedArchive, "addText" | "addMedia">;
// addFile is not in the sink: only a writer that owns the file until the entry is written can use it.

type PacedArchive = {
  /** The readable zip. Hand it to the response as it is. */
  archive: Readable;
  /** Settles once the zip is done with: finished, failed, or its reader went away. */
  closed: Promise<void>;
  /** The SHA-256 of every entry written so far, by name (only for `pacedArchive({ sha256: true })`; else empty). */
  digests: ReadonlyMap<string, string>;
  /** Write a text file. Resolves when it is in the zip and the reader has room for more; rejects (isZipClosed)
   *  once the reader went away or the archive failed, so the producer stops reading the database. */
  addText(name: string, text: string): Promise<void>;
  /** Write the file at `path` under `name`, streamed from disk (a text too large to hold whole). The file may go
   *  once this resolves. */
  addFile(name: string, path: string): Promise<void>;
  /** Write a stored media file (mediaFiles.ts) under the archive entry `name`, streamed. A file gone since the
   *  caller looked is left out. */
  addMedia(mediaName: string, name: string): Promise<void>;
  /** No more entries: write the central directory and end the stream (as the reader takes it). */
  finish(): Promise<void>;
  /** Stop with an error (a failed database read): the response ends broken instead of looking like a complete archive. */
  fail(error: Error): void;
};

export function pacedArchive({ sha256 = false }: { sha256?: boolean } = {}): PacedArchive {
  const zip = writeZip({ sha256 });
  return {
    archive: zip.stream,
    closed: zip.closed,
    digests: zip.digests,
    addText: (name, text) => zip.add(name, text),
    addFile: (name, path) => zip.add(name, createReadStream(path)),
    async addMedia(mediaName, name) {
      if (!await mediaFiles().info(mediaName)) return;
      await zip.add(name, mediaFiles().open(mediaName));
    },
    finish: () => zip.finish(),
    fail: (error) => zip.fail(error),
  };
}

const activeProducers = new Set<Promise<void>>();
onBeforePoolEnd("archive-producers", {
  pending: () => activeProducers.size,
  drain: async () => { await Promise.allSettled([...activeProducers]); },
});

/** Write an archive in the background: `produce` fills it while the caller streams `out.archive`. A failure ends the
 *  stream broken (never a short zip that looks whole); a reader that went away just stops the producer. */
export function produceArchive(out: PacedArchive, what: string, produce: () => Promise<void>): void {
  const task = produce().then(() => out.finish()).catch((error: unknown) => {
    if (isZipClosed(error)) return;
    log.error("archive", `${what} failed`, { err: error });
    out.fail(error instanceof Error ? error : new Error(String(error)));
  }).finally(() => { activeProducers.delete(task); });
  activeProducers.add(task);
}
