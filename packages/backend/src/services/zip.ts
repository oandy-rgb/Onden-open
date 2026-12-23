// Zip archives, the one place the backend reads or writes them: exports, the full backup and the website download are
// written with writeZip (through archiveStream.ts); a backup someone uploads is read with openZip (backupFile.ts).
// The same code runs in the browser app, where the backend runs in a worker: fflate does the compression there and here.
//
// Writing (writeZip): entries go in one at a time and are compressed as they are read (fflate's ZipDeflate), and the
// writer waits while the reader of the zip is behind, so a backup of many gigabytes holds one chunk of one entry in memory.
// The container is written here rather than by fflate's Zip, which has no ZIP64: an archive past 4 GiB or 65,535
// entries gets the ZIP64 records any unzip tool reads. One entry stays under 4 GiB (none of ours comes near it).
//
// Reading (openZip): the central directory is read and checked whole before any entry is, and an entry's bytes are
// read from disk and inflated a chunk at a time. What it refuses, the same rules yauzl 3 applied before (a ZipReadError):
//   not_zip — no end-of-central-directory record, a comment length that disagrees with the file's end, more than one
//     disk, a bad central or local header signature, strong encryption, an extra field longer than its room, a ZIP64
//     field the entry needs but does not carry, a stored entry whose two sizes differ, data past the end of the file,
//     a compression method other than stored or deflate: the container is not a zip;
//   entry_damaged — an entry that cannot be read from a container that is one: it inflates to more or fewer bytes
//     than it declares, is not valid deflate, or its bytes do not match the CRC-32 the directory states for it
//     (checked here, for every entry any caller reads: no caller checks it again);
//   unsafe_entry — a name with a backslash, an absolute name (`/x`, `C:x`), a name with a `..` segment;
//   too_many_entries — more entries than the caller allows (checked before any entry is read).
// What a name, a size or a file type means for one kind of archive (a backup's layout, a symlink) is the caller's.

import { open, type FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { Inflate, ZipDeflate } from "fflate";
import { onBeforePoolEnd } from "../dbClose.js";
import { StatusError } from "../statusError.js";

const pendingCloses = new Set<Promise<void>>();
onBeforePoolEnd("zip-file-handles", {
  pending: () => pendingCloses.size,
  drain: async () => { await Promise.allSettled([...pendingCloses]); },
});

// ── Writing ────────────────────────────────────────────────────────────────

/** What an entry's content may be: text (written as UTF-8), bytes, or chunks read as the zip takes them (a Node
 *  stream, a web stream). */
type ZipContent = string | Uint8Array | AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>;

type ZipWriter = {
  /** The zip as it is written: hand it to the response (Readable.toWeb) or read it. */
  stream: Readable;
  /** Add one entry under `name`. Resolves once its bytes are in the stream and the reader has room for more; rejects
   *  (isZipClosed) when the reader went away or the zip failed. Entries go in the order add() is called. */
  add(name: string, content: ZipContent): Promise<void>;
  /** No more entries: write the central directory and end the stream. Rejects like add() when closed. */
  finish(): Promise<void>;
  /** Stop with an error: the stream ends broken instead of looking like a whole zip. */
  fail(error: Error): void;
  /** Settles once the zip is done with: finished, failed, or its reader went away. Never rejects. */
  closed: Promise<void>;
  /** The SHA-256 (lower-case hex) of each entry's bytes, by name, filled as entries are written (empty unless writeZip
   *  was asked for `sha256`). An entry's CRC-32 is in the zip itself; a package that states a stronger hash of its
   *  entries (a backup's manifest) needs these. */
  digests: ReadonlyMap<string, string>;
};

/** What add() and finish() reject with when the reader closed the zip (a cancelled download) or the zip failed: the
 *  platform's abort error, so a producer stops without logging a failure (isZipClosed). */
const zipClosed = () => new DOMException("zip closed", "AbortError");
export const isZipClosed = (error: unknown): boolean => error instanceof DOMException && error.name === "AbortError";

const CHUNK = 64 * 1024;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const UNIX_FILE_MODE = 0o100644;

type Written = { name: Uint8Array; offset: number; crc: number; compressed: number; size: number; dosTime: number; dosDate: number };

class Bytes {
  readonly bytes: Uint8Array;
  private view: DataView;
  private at = 0;
  constructor(length: number) { this.bytes = new Uint8Array(length); this.view = new DataView(this.bytes.buffer); }
  u16(v: number) { this.view.setUint16(this.at, v, true); this.at += 2; return this; }
  u32(v: number) { this.view.setUint32(this.at, v >>> 0, true); this.at += 4; return this; }
  u64(v: number) { this.u32(v % 0x1_0000_0000); return this.u32(Math.floor(v / 0x1_0000_0000)); }
  raw(b: Uint8Array) { this.bytes.set(b, this.at); this.at += b.length; return this; }
}

/** An entry's modification time in the zip's DOS fields, which carry no time zone: written in UTC, so the same moment
 *  gives the same bytes on any server (it is not a day anyone's notes are filed under). */
function dosStamp(date: Date): { dosTime: number; dosDate: number } {
  return {
    dosTime: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    dosDate: ((Math.max(date.getUTCFullYear(), 1980) - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

async function* chunksOf(content: ZipContent): AsyncGenerator<Uint8Array> {
  const whole = typeof content === "string" ? new TextEncoder().encode(content) : content;
  if (whole instanceof Uint8Array) {
    for (let at = 0; at < whole.length; at += CHUNK) yield whole.subarray(at, at + CHUNK);
    return;
  }
  if ("getReader" in whole) {
    // Read through a reader: not every browser lets a web stream be iterated.
    const reader = whole.getReader();
    try {
      for (;;) { const { value, done } = await reader.read(); if (done) return; yield value; }
    } finally { reader.releaseLock(); }
  }
  for await (const chunk of whole) yield chunk;
}

export function writeZip({ sha256 = false }: { sha256?: boolean } = {}): ZipWriter {
  let room: (() => void) | null = null;
  let closed = false;
  let finished = false;
  let settle!: () => void;
  const closedPromise = new Promise<void>((resolve) => { settle = resolve; });
  const stream = new Readable({ read() { const wake = room; room = null; wake?.(); } });
  const close = () => { if (closed) return; closed = true; const wake = room; room = null; wake?.(); settle(); };
  // A reader that goes away (the download was cancelled) destroys the stream before the zip is finished.
  stream.on("close", close);
  stream.on("error", close);

  let offset = 0;
  const written: Written[] = [];
  const digests = new Map<string, string>();
  /** Hand `bytes` to the reader; wait while it is behind. */
  async function emit(bytes: Uint8Array): Promise<void> {
    if (closed) throw zipClosed();
    if (bytes.length === 0) return;
    offset += bytes.length;
    if (!stream.push(bytes)) await new Promise<void>((resolve) => { room = resolve; });
    if (closed) throw zipClosed();
  }

  async function writeEntry(name: string, content: ZipContent): Promise<void> {
    const nameBytes = new TextEncoder().encode(name);
    if (nameBytes.length > U16_MAX) throw new Error(`zip entry name too long: ${name}`);
    const { dosTime, dosDate } = dosStamp(new Date());
    const start = offset;
    // Sizes and CRC follow the data (a data descriptor): they are known only once the content has been read.
    await emit(new Bytes(30 + nameBytes.length)
      .u32(0x04034b50).u16(20).u16(FLAG_DATA_DESCRIPTOR | FLAG_UTF8).u16(8).u16(dosTime).u16(dosDate)
      .u32(0).u32(0).u32(0).u16(nameBytes.length).u16(0).raw(nameBytes).bytes);
    const deflate = new ZipDeflate(name, { level: 6 });
    let out: Uint8Array[] = [];
    let compressed = 0;
    deflate.ondata = (error, chunk) => { if (error) throw error; out.push(chunk); compressed += chunk.length; };
    const drain = async () => { const ready = out; out = []; for (const chunk of ready) await emit(chunk); };
    const hash = sha256 ? createHash("sha256") : null;
    for await (const chunk of chunksOf(content)) {
      hash?.update(chunk);
      deflate.push(chunk);
      await drain();
    }
    deflate.push(new Uint8Array(0), true);
    await drain();
    if (deflate.size >= U32_MAX || compressed >= U32_MAX) throw new Error(`zip entry over 4 GiB: ${name}`);
    await emit(new Bytes(16).u32(0x08074b50).u32(deflate.crc).u32(compressed).u32(deflate.size).bytes);
    if (hash) digests.set(name, hash.digest("hex"));
    written.push({ name: nameBytes, offset: start, crc: deflate.crc, compressed, size: deflate.size, dosTime, dosDate });
  }

  async function writeDirectory(): Promise<void> {
    const directoryAt = offset;
    for (const entry of written) {
      const far = entry.offset >= U32_MAX;
      const header = new Bytes(46 + entry.name.length + (far ? 12 : 0))
        .u32(0x02014b50).u16((3 << 8) | (far ? 45 : 20)).u16(far ? 45 : 20).u16(FLAG_DATA_DESCRIPTOR | FLAG_UTF8).u16(8)
        .u16(entry.dosTime).u16(entry.dosDate).u32(entry.crc).u32(entry.compressed).u32(entry.size)
        .u16(entry.name.length).u16(far ? 12 : 0).u16(0).u16(0).u16(0).u32(UNIX_FILE_MODE * 0x10000)
        .u32(far ? U32_MAX : entry.offset).raw(entry.name);
      if (far) header.u16(0x0001).u16(8).u64(entry.offset);
      await emit(header.bytes);
    }
    const directorySize = offset - directoryAt;
    const count = written.length;
    if (count >= U16_MAX || directoryAt >= U32_MAX || directorySize >= U32_MAX) {
      const recordAt = offset;
      await emit(new Bytes(56).u32(0x06064b50).u64(44).u16((3 << 8) | 45).u16(45).u32(0).u32(0)
        .u64(count).u64(count).u64(directorySize).u64(directoryAt).bytes);
      await emit(new Bytes(20).u32(0x07064b50).u32(0).u64(recordAt).u32(1).bytes);
    }
    await emit(new Bytes(22).u32(0x06054b50).u16(0).u16(0).u16(Math.min(count, U16_MAX)).u16(Math.min(count, U16_MAX))
      .u32(Math.min(directorySize, U32_MAX)).u32(Math.min(directoryAt, U32_MAX)).u16(0).bytes);
  }

  // Entries are written strictly one after another, whoever calls add().
  let queue: Promise<void> = Promise.resolve();
  const next = (step: () => Promise<void>): Promise<void> => {
    const run = queue.then(() => {
      if (closed || finished) throw zipClosed();
      return step();
    });
    queue = run.catch(() => {});
    return run;
  };

  function fail(error: Error): void {
    if (closed) return;
    stream.destroy(error);
    close();
  }

  return {
    stream,
    // An entry that fails part-way leaves no way to go on: the whole zip fails (a no-op when it already closed).
    add: (name, content) => next(() => writeEntry(name, content)).catch((error: unknown) => {
      fail(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }),
    finish: () => next(async () => {
      finished = true;
      await writeDirectory();
      stream.push(null);
      close();
    }),
    fail,
    closed: closedPromise,
    digests,
  };
}

// ── Reading ────────────────────────────────────────────────────────────────

type ZipProblem = "not_zip" | "entry_damaged" | "unsafe_entry" | "too_many_entries";

/** Why a file is not a zip openZip reads. `message` names the entry where there is one (yauzl's wording). A caller
 *  answers with its own code (backupFile.ts); unmapped, it is a bad request. */
export class ZipReadError extends StatusError {
  constructor(readonly problem: ZipProblem, message: string) {
    super(400, message);
  }
}

export type ZipEntry = {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  /** The upper 16 bits are the Unix mode when the archive was made on Unix (a symlink: S_IFLNK). */
  externalFileAttributes: number;
  /** The CRC-32 the central directory states for the entry's bytes; the stream openEntry returns fails when they differ. */
  crc32: number;
  /** Traditional ("ZipCrypto") encryption; openEntry refuses such an entry. */
  encrypted: boolean;
};

export type ZipReader = {
  /** Every entry, in central-directory order, all checked. */
  entries: ZipEntry[];
  /** The bytes of `entry`, read from disk and inflated as they are taken. Rejects (ZipReadError not_zip) when the
   *  entry cannot be read at all (encrypted, an unknown compression method, a bad local header, data past the end of
   *  the file); the stream fails (ZipReadError entry_damaged) when the bytes are not what the directory says: another
   *  size, not deflate, another CRC-32. The check ends the stream, so a caller that reads to the end has checked it. */
  openEntry(entry: ZipEntry): Promise<Readable>;
  /** Let the file go once no entry is being read. */
  close(): void;
};

type Located = ZipEntry & { method: number; localHeaderAt: number };

const notZip = (message: string) => new ZipReadError("not_zip", message);
const damaged = (message: string) => new ZipReadError("entry_damaged", message);

const CP437 = "\u0000☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼ !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~⌂ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  if (utf8) return new TextDecoder("utf-8").decode(bytes);
  let out = "";
  for (const b of bytes) out += CP437[b];
  return out;
}

let crcTable: Uint32Array | null = null;
/** CRC-32 of `bytes`, continuing from `crc` (the result for the bytes before; 0 to start): chunks give the CRC of their whole. */
function crc32(bytes: Uint8Array, crc = 0): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  const table = crcTable;
  let state = ~crc;
  for (let i = 0; i < bytes.length; i++) state = table[(state ^ bytes[i]!) & 0xff]! ^ (state >>> 8);
  return ~state >>> 0;
}

/** The name problem of `name`, in yauzl's words, or null. */
function unsafeName(name: string): string | null {
  if (name.includes("\\")) return `invalid characters in fileName: ${name}`;
  if (/^[a-zA-Z]:/.test(name) || name.startsWith("/")) return `absolute path: ${name}`;
  if (name.split("/").includes("..")) return `invalid relative path: ${name}`;
  return null;
}

const u16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u32 = (b: Uint8Array, at: number) => (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;
const u64 = (b: Uint8Array, at: number) => u32(b, at) + u32(b, at + 4) * 0x1_0000_0000;

/** Positional reads of one open file, through a window so that walking the central directory is not a read per field. */
class FileBytes {
  private window = new Uint8Array(0);
  private windowAt = 0;
  constructor(private handle: FileHandle, readonly size: number) {}

  /** Exactly `length` bytes at `position`, or not_zip ("unexpected EOF"). */
  async at(position: number, length: number): Promise<Uint8Array> {
    if (position >= this.windowAt && position + length <= this.windowAt + this.window.length) {
      return this.window.subarray(position - this.windowAt, position - this.windowAt + length);
    }
    const want = Math.max(length, CHUNK * 16);
    const buffer = new Uint8Array(Math.min(want, Math.max(this.size - position, length)));
    const { bytesRead } = await this.handle.read(buffer, 0, buffer.length, position);
    if (bytesRead < length) throw notZip("unexpected EOF");
    this.window = buffer.subarray(0, bytesRead);
    this.windowAt = position;
    return this.window.subarray(0, length);
  }

  /** Up to `length` bytes at `position` into a new array, not through the window (an entry's data). */
  async direct(position: number, length: number): Promise<Uint8Array> {
    const buffer = new Uint8Array(length);
    const { bytesRead } = await this.handle.read(buffer, 0, length, position);
    if (bytesRead < length) throw notZip("unexpected EOF");
    return buffer;
  }
}

/** The end of the central directory: where it starts and how many entries it lists. */
async function findDirectory(file: FileBytes): Promise<{ count: number; directoryAt: number }> {
  const tailLength = Math.min(20 + 22 + U16_MAX, file.size);
  const tail = await file.direct(file.size - tailLength, tailLength);
  for (let i = tailLength - 22; i >= 0; i--) {
    if (u32(tail, i) !== 0x06054b50) continue;
    const disk = u16(tail, i + 4);
    let count = u16(tail, i + 10);
    let directoryAt = u32(tail, i + 16);
    const commentLength = u16(tail, i + 20);
    if (commentLength !== tailLength - i - 22) throw notZip(`invalid comment length: expected ${tailLength - i - 22}, found ${commentLength}`);
    if (i - 20 >= 0 && u32(tail, i - 20) === 0x07064b50) {
      const record = await file.direct(u64(tail, i - 20 + 8), 56);
      if (u32(record, 0) !== 0x06064b50) throw notZip("invalid zip64 end of central directory record signature");
      if (u32(record, 16) !== 0) throw notZip("multi-disk zip files are not supported");
      count = u64(record, 32);
      directoryAt = u64(record, 48);
      return { count, directoryAt };
    }
    if (disk !== 0) throw notZip("multi-disk zip files are not supported");
    return { count, directoryAt };
  }
  throw notZip("end of central directory record signature not found");
}

function extraFields(bytes: Uint8Array): Array<{ id: number; data: Uint8Array }> {
  const fields: Array<{ id: number; data: Uint8Array }> = [];
  let i = 0;
  while (i < bytes.length - 3) {
    const id = u16(bytes, i);
    const end = i + 4 + u16(bytes, i + 2);
    if (end > bytes.length) throw notZip("extra field length exceeds extra field buffer size");
    fields.push({ id, data: bytes.subarray(i + 4, end) });
    i = end;
  }
  return fields;
}

async function readDirectory(file: FileBytes, count: number, directoryAt: number): Promise<Located[]> {
  const entries: Located[] = [];
  let at = directoryAt;
  for (let n = 0; n < count; n++) {
    const fixed = await file.at(at, 46);
    if (u32(fixed, 0) !== 0x02014b50) throw notZip("invalid central directory file header signature");
    const flags = u16(fixed, 8);
    const method = u16(fixed, 10);
    const crc = u32(fixed, 16);
    let compressedSize = u32(fixed, 20);
    let uncompressedSize = u32(fixed, 24);
    const nameLength = u16(fixed, 28), extraLength = u16(fixed, 30), commentLength = u16(fixed, 32);
    const externalFileAttributes = u32(fixed, 38);
    let localHeaderAt = u32(fixed, 42);
    if (flags & 0x40) throw notZip("strong encryption is not supported");
    const variable = await file.at(at + 46, nameLength + extraLength + commentLength);
    const rawName = variable.slice(0, nameLength);
    const extras = extraFields(variable.subarray(nameLength, nameLength + extraLength));
    // An Info-ZIP Unicode Path field names the entry when it was written for this very name.
    const unicode = extras.find((f) => f.id === 0x7075 && f.data.length >= 6 && f.data[0] === 1 && u32(f.data, 1) === crc32(rawName));
    const name = unicode ? decodeName(unicode.data.subarray(5), true) : decodeName(rawName, (flags & FLAG_UTF8) !== 0);
    const problem = unsafeName(name);
    if (problem) throw new ZipReadError("unsafe_entry", problem);
    at += 46 + nameLength + extraLength + commentLength;
    const zip64 = extras.find((f) => f.id === 0x0001);
    if (!zip64 && (uncompressedSize === U32_MAX || compressedSize === U32_MAX || localHeaderAt === U32_MAX)) {
      throw notZip("expected zip64 extended information extra field");
    }
    if (zip64) {
      let i = 0;
      const take = (what: string) => {
        if (i + 8 > zip64.data.length) throw notZip(`zip64 extended information extra field does not include ${what}`);
        const value = u64(zip64.data, i); i += 8; return value;
      };
      if (uncompressedSize === U32_MAX) uncompressedSize = take("uncompressed size");
      if (compressedSize === U32_MAX) compressedSize = take("compressed size");
      if (localHeaderAt === U32_MAX) localHeaderAt = take("relative header offset");
    }
    const encrypted = (flags & 1) !== 0;
    if (method === 0 && compressedSize !== uncompressedSize + (encrypted ? 12 : 0)) {
      throw notZip(`compressed/uncompressed size mismatch for stored file: ${compressedSize} != ${uncompressedSize}`);
    }
    entries.push({ name, compressedSize, uncompressedSize, crc32: crc, externalFileAttributes, encrypted, method, localHeaderAt });
  }
  return entries;
}

/** Open the zip at `path` and check its whole central directory (see the module comment). Throws ZipReadError. */
export async function openZip(path: string, { maxEntries = Infinity }: { maxEntries?: number } = {}): Promise<ZipReader> {
  let handle: FileHandle;
  try { handle = await open(path, "r"); } catch { throw notZip("cannot open the file"); }
  let reading = 0;
  let closing = false;
  let released = false;
  const release = () => {
    if (!closing || reading > 0 || released) return;
    released = true;
    const done = handle.close().catch(() => {}).finally(() => { pendingCloses.delete(done); });
    pendingCloses.add(done);
  };
  try {
    const file = new FileBytes(handle, (await handle.stat()).size);
    const { count, directoryAt } = await findDirectory(file);
    if (count > maxEntries) throw new ZipReadError("too_many_entries", "too many entries");
    const entries = await readDirectory(file, count, directoryAt);

    /** Where `entry`'s data starts, after checking that it can be read (yauzl checked the same before its stream). */
    async function dataStart(entry: Located): Promise<number> {
      if (entry.encrypted) throw notZip(`${entry.name}: entry is encrypted`);
      if (entry.method !== 0 && entry.method !== 8) throw notZip(`unsupported compression method: ${entry.method}`);
      const local = await file.direct(entry.localHeaderAt, 30);
      if (u32(local, 0) !== 0x04034b50) throw notZip("invalid local file header signature");
      const start = entry.localHeaderAt + 30 + u16(local, 26) + u16(local, 28);
      if (start + entry.compressedSize > file.size) throw notZip(`file data overflows file bounds: ${start + entry.compressedSize} > ${file.size}`);
      return start;
    }

    async function* bytesOf(entry: Located, start: number): AsyncGenerator<Buffer> {
      let at = start;
      const end = start + entry.compressedSize;
      let out: Uint8Array[] = [];
      let produced = 0;
      let crc = 0;
      const inflate = entry.method === 8 ? new Inflate((chunk) => { out.push(chunk); }) : null;
      // A deflated entry has at least its final block: one of no bytes is not valid deflate.
      if (inflate && entry.compressedSize === 0) throw damaged(`${entry.name}: invalid deflate data`);
      while (at < end) {
        const length = Math.min(CHUNK, end - at);
        const chunk = await file.direct(at, length);
        at += length;
        if (inflate) {
          try { inflate.push(chunk, at === end); } catch { throw damaged(`${entry.name}: invalid deflate data`); }
        } else out.push(chunk);
        const ready = out;
        out = [];
        for (const piece of ready) {
          produced += piece.length;
          if (produced > entry.uncompressedSize) throw damaged(`${entry.name}: too many bytes in the stream. expected ${entry.uncompressedSize}`);
          crc = crc32(piece, crc);
          yield Buffer.from(piece.buffer, piece.byteOffset, piece.length);
        }
      }
      if (produced < entry.uncompressedSize) throw damaged(`${entry.name}: not enough bytes in the stream. expected ${entry.uncompressedSize}, got only ${produced}`);
      if (crc !== entry.crc32) throw damaged(`${entry.name}: checksum mismatch. expected ${entry.crc32.toString(16)}, got ${crc.toString(16)}`);
    }

    const own = new Set<ZipEntry>(entries);
    return {
      entries,
      async openEntry(entry) {
        if (!own.has(entry)) throw new Error("not an entry of this zip");
        const start = await dataStart(entry as Located);
        // Counted until the stream ends or is destroyed (read or not): close() waits for it.
        reading++;
        const stream = Readable.from(bytesOf(entry as Located, start), { objectMode: false });
        stream.once("close", () => { reading--; release(); });
        return stream;
      },
      close() { closing = true; release(); },
    };
  } catch (error) {
    await handle.close().catch(() => {});
    if (error instanceof ZipReadError) throw error;
    throw notZip(error instanceof Error ? error.message : String(error));
  }
}
