// The two byte formats the browser worker keeps its database in (docs/architecture/browser-app.md §4):
//   • a whole image: a tar of the database directory (the same layout PGlite's dumpDataDir writes, so a copy saved before
//     change records existed is read as an image with no changes after it);
//   • a change record: what the database's files did between two saves (ranges of bytes, files made or removed),
//     with a checksum, so a record that was only half written when the page died is recognised and ignored.
// Pure functions on bytes: snapshotStore.ts decides where they live, databaseFiles.ts where they come from.

import type { CopyMeta } from "./snapshotStore.js";

/** The database directory as plain data: path (relative to the directory, "/base/1/1259") → its bytes, or null for a directory. */
export type FileTree = Map<string, Uint8Array | null>;

/** What the files did since the last save, in the order to apply it: `ops` first (a remove is recursive), then each file's final
 *  size and the byte ranges that changed. A `full` file is rebuilt from zeros (it is new or was moved); otherwise the file keeps
 *  its bytes up to `size` and the chunks are written over them. */
export type FileChange = {
  ops: Array<{ op: "remove" | "mkdir"; path: string }>;
  files: Array<{ path: string; size: number; full: boolean; chunks: Array<{ at: number; data: Uint8Array }> }>;
};

/** A change record as read back: the change and what the database it leads to says about itself. */
export type ChangeRecord = { change: FileChange; meta: CopyMeta };

// ── checksum ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (the zip/gzip one). Catches a torn write: a record whose bytes did not all reach the disk. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ── change records ────────────────────────────────────────────────────────────────────────────────────────────────────
// Layout: a 24-byte header, then the body.
//   header: "ODC1" | generation u32 | seq u32 | body length u32 | crc32(body) u32 | crc32(first 20 header bytes) u32
//   body:   JSON length u32 | JSON { meta, ops, files: [{ path, size, full, chunks: [[at, length], …] }] } | the chunks' bytes, in order
// `generation` names the image the record belongs to and `seq` counts from 1 within it, so a record left over from an
// earlier image, or one after a gap, is never applied.

const MAGIC = 0x3143444f; // "ODC1" little-endian
export const RECORD_HEADER_BYTES = 24;

export function encodeChange(change: FileChange, meta: CopyMeta, generation: number, seq: number): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify({
    meta,
    ops: change.ops,
    files: change.files.map((f) => ({ path: f.path, size: f.size, full: f.full, chunks: f.chunks.map((c) => [c.at, c.data.byteLength]) })),
  }));
  let dataBytes = 0;
  for (const f of change.files) for (const c of f.chunks) dataBytes += c.data.byteLength;
  const bodyLength = 4 + json.byteLength + dataBytes;
  const out = new Uint8Array(RECORD_HEADER_BYTES + bodyLength);
  const view = new DataView(out.buffer);
  const body = out.subarray(RECORD_HEADER_BYTES);
  new DataView(body.buffer, body.byteOffset).setUint32(0, json.byteLength, true);
  body.set(json, 4);
  let at = 4 + json.byteLength;
  for (const f of change.files) for (const c of f.chunks) { body.set(c.data, at); at += c.data.byteLength; }
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, generation, true);
  view.setUint32(8, seq, true);
  view.setUint32(12, bodyLength, true);
  view.setUint32(16, crc32(body), true);
  view.setUint32(20, crc32(out.subarray(0, 20)), true);
  return out;
}

/** The records of `generation` at the start of `bytes`, in order, up to the first one that is missing, torn, out of order or
 *  of another generation. `end` is where the valid part stops (the next record goes there). */
export function decodeChanges(bytes: Uint8Array, generation: number): { records: ChangeRecord[]; end: number } {
  const records: ChangeRecord[] = [];
  let at = 0;
  for (;;) {
    const record = decodeOne(bytes, at, generation, records.length + 1);
    if (!record) return { records, end: at };
    records.push(record.record);
    at = record.end;
  }
}

/** One record at `at` if it is whole and is `generation`'s record number `seq`. */
export function decodeOne(bytes: Uint8Array, at: number, generation: number, seq: number): { record: ChangeRecord; end: number } | undefined {
  if (at + RECORD_HEADER_BYTES > bytes.byteLength) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset + at);
  if (view.getUint32(0, true) !== MAGIC) return undefined;
  if (view.getUint32(20, true) !== crc32(bytes.subarray(at, at + 20))) return undefined;
  if (view.getUint32(4, true) !== generation || view.getUint32(8, true) !== seq) return undefined;
  const bodyLength = view.getUint32(12, true);
  const end = at + RECORD_HEADER_BYTES + bodyLength;
  if (end > bytes.byteLength) return undefined;
  const body = bytes.subarray(at + RECORD_HEADER_BYTES, end);
  if (crc32(body) !== view.getUint32(16, true)) return undefined;
  const jsonLength = new DataView(body.buffer, body.byteOffset).getUint32(0, true);
  const parsed = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + jsonLength))) as {
    meta: CopyMeta;
    ops: FileChange["ops"];
    files: Array<{ path: string; size: number; full: boolean; chunks: Array<[number, number]> }>;
  };
  let data = 4 + jsonLength;
  const files = parsed.files.map((f) => ({
    path: f.path,
    size: f.size,
    full: f.full,
    chunks: f.chunks.map(([chunkAt, length]) => { const chunk = { at: chunkAt, data: body.subarray(data, data + length) }; data += length; return chunk; }),
  }));
  return { record: { change: { ops: parsed.ops, files }, meta: parsed.meta }, end };
}

/** Bring `tree` to what it was after `change`. Chunk bytes are copied; a file's own bytes are changed in place when its size stays. */
export function applyChange(tree: FileTree, change: FileChange): void {
  for (const op of change.ops) {
    if (op.op === "remove") {
      tree.delete(op.path);
      const inside = `${op.path}/`;
      for (const path of [...tree.keys()]) if (path.startsWith(inside)) tree.delete(path);
    } else if (!tree.has(op.path)) {
      tree.set(op.path, null);
    }
  }
  for (const file of change.files) {
    const before = tree.get(file.path);
    let bytes: Uint8Array;
    if (file.full || !before) bytes = new Uint8Array(file.size);
    else if (before.byteLength === file.size) bytes = before;
    else { bytes = new Uint8Array(file.size); bytes.set(before.subarray(0, Math.min(before.byteLength, file.size))); }
    for (const chunk of file.chunks) bytes.set(chunk.data.subarray(0, Math.max(0, file.size - chunk.at)), chunk.at);
    tree.set(file.path, bytes);
  }
}

// ── tar ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Only what a database directory needs: regular files and directories, ustar names (with the prefix field for long ones).

const BLOCK = 512;

const ascii = (bytes: Uint8Array, from: number, length: number): string => {
  let text = "";
  for (let i = from; i < from + length && bytes[i] !== 0; i++) text += String.fromCharCode(bytes[i]);
  return text;
};

/** "/base/1/1259" from whatever form a tar wrote the name in ("base/1/1259", "./base/1/1259", "/base/1/"). */
function treePath(name: string): string {
  const trimmed = name.replace(/^\.?\/+/, "").replace(/\/+$/, "");
  return `/${trimmed}`;
}

/** The files and directories of a tar. File bytes are views into `tar` (nothing is copied). */
export function readTar(tar: Uint8Array): FileTree {
  const tree: FileTree = new Map();
  let at = 0;
  while (at + BLOCK <= tar.byteLength) {
    const header = tar.subarray(at, at + BLOCK);
    if (header.every((b) => b === 0)) break;
    // A header carries the sum of its own bytes (its checksum field counted as spaces): bytes that are not a tar fail here
    // instead of reading as an empty or partial directory.
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
    if (parseInt(ascii(header, 148, 8).trim() || "-1", 8) !== sum) throw new Error("the saved copy is not a database image");
    let name = ascii(header, 0, 100);
    const prefix = ascii(header, 257, 6) === "ustar" ? ascii(header, 345, 155) : "";
    if (prefix) name = `${prefix}/${name}`;
    const size = parseInt(ascii(header, 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156] || 0x30);
    const data = at + BLOCK;
    if (!Number.isFinite(size) || data + size > tar.byteLength) throw new Error("the saved copy is incomplete");
    const path = treePath(name);
    if (type === "5") { if (path !== "/") tree.set(path, null); }
    else if (type === "0" || type === "7") tree.set(path, tar.subarray(data, data + size));
    // Other kinds (links, extended headers) are not in a database directory written by PGlite or by tarParts.
    at = data + Math.ceil(size / BLOCK) * BLOCK;
  }
  return tree;
}

function header(path: string, size: number, directory: boolean): Uint8Array {
  const block = new Uint8Array(BLOCK);
  const put = (text: string, at: number, length: number) => { for (let i = 0; i < Math.min(text.length, length); i++) block[at + i] = text.charCodeAt(i); };
  const octal = (value: number, at: number, length: number) => put(value.toString(8).padStart(length - 1, "0"), at, length - 1);
  let name = path;
  let prefix = "";
  if (name.length > 100) {
    // ustar: the name is at most 100 bytes and the rest goes into the 155-byte prefix, split at a "/".
    const cut = name.indexOf("/", name.length - 101);
    if (cut <= 0 || cut > 155) throw new Error(`a path too long for the saved copy: ${path.length} characters`);
    prefix = name.slice(0, cut);
    name = name.slice(cut + 1);
  }
  put(name, 0, 100);
  octal(directory ? 0o750 : 0o600, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(directory ? 0 : size, 124, 12);
  octal(Math.floor(Date.now() / 1000), 136, 12);
  put("        ", 148, 8);
  block[156] = directory ? 0x35 : 0x30;
  put("ustar\u000000", 257, 8);
  put(prefix, 345, 155);
  let sum = 0;
  for (const b of block) sum += b;
  put(sum.toString(8).padStart(6, "0") + "\u0000 ", 148, 8);
  return block;
}

/** A tar of `entries` (directories before what is in them) as the pieces to write one after another, and its total size.
 *  File bytes are not copied: the pieces are views of them, read when written. */
export function tarParts(entries: Iterable<[string, Uint8Array | null]>): { parts: Uint8Array[]; bytes: number } {
  const parts: Uint8Array[] = [];
  let bytes = 0;
  const zeros = new Uint8Array(BLOCK * 2);
  for (const [path, data] of entries) {
    const head = header(path, data?.byteLength ?? 0, data === null);
    parts.push(head);
    bytes += BLOCK;
    if (data && data.byteLength) {
      parts.push(data);
      const pad = (BLOCK - (data.byteLength % BLOCK)) % BLOCK;
      if (pad) parts.push(zeros.subarray(0, pad));
      bytes += data.byteLength + pad;
    }
  }
  parts.push(zeros);
  bytes += zeros.byteLength;
  return { parts, bytes };
}

/** The tree's entries in an order a loader can create them in: every directory before what is inside it. */
export function treeEntries(tree: FileTree): Array<[string, Uint8Array | null]> {
  return [...tree.entries()].sort(([a, x], [b, y]) => (x === null) === (y === null) ? (a < b ? -1 : a > b ? 1 : 0) : x === null ? -1 : 1);
}

/** The bytes of a stored image, gzip or not (IndexedDB keeps them compressed). */
export async function imageBytes(image: Blob): Promise<Uint8Array> {
  const magicLength = 2; // gzip starts with 1f 8b
  const head = new Uint8Array(await image.slice(0, magicLength).arrayBuffer());
  if (head[0] === 0x1f && head[1] === 0x8b) {
    return new Uint8Array(await new Response(image.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  }
  return new Uint8Array(await image.arrayBuffer());
}
