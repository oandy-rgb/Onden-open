// Every archive a backup upload is refused for, one malicious zip per rule, with the code and entry the person is
// answered with (services/backupFile.ts over services/zip.ts). The zip reader's rules are the ones yauzl 3 applied
// before the backend read zips itself; this list was run against that reader too and gave the same answers.
// No database: openBackup reads a file.

import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { randomBytes, randomUUID } from "node:crypto";
import { BackupFileError, MAX_HISTORY_BYTES, MAX_JSON_BYTES, maxUncompressedBytes, openBackup } from "../services/backupFile.js";
import { rawZip } from "./helpers/rawZip.js";

const dir = mkdtempSync(join(tmpdir(), "backup-rules-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const MANIFEST = ".onden/manifest.json";
const manifest = JSON.stringify({ format: "onden-backup", version: 1, created_at: "2026-12-01T00:00:00.000Z", counts: {} });
const ok = { name: MANIFEST, data: manifest };
const media = `attachments/${randomUUID().replaceAll("-", "")}.pdf`;

/** What opening `zip` as a backup answers: "ok", or the refusal's code and entry. */
async function outcome(zip: Buffer): Promise<{ code: string; entry?: string } | "ok"> {
  const path = join(dir, `${randomUUID()}.zip`);
  writeFileSync(path, zip);
  try {
    const reader = await openBackup(path);
    reader.close();
    return "ok";
  } catch (error) {
    if (!(error instanceof BackupFileError)) throw error;
    return error.entry === undefined ? { code: error.code } : { code: error.code, entry: error.entry };
  }
}

/** The end-of-central-directory record of a zip without a comment. */
const eocd = (zip: Buffer) => zip.length - 22;

/** `zip` with ZIP64 end records saying it holds `count` entries (the plain record keeps its own numbers). */
function withZip64End(zip: Buffer, count: number, { recordSignature = 0x06064b50 } = {}): Buffer {
  const end = eocd(zip);
  const directorySize = zip.readUInt32LE(end + 12), directoryAt = zip.readUInt32LE(end + 16);
  const record = Buffer.alloc(56);
  record.writeUInt32LE(recordSignature, 0); record.writeBigUInt64LE(44n, 4); record.writeUInt16LE(45, 12); record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(count), 24); record.writeBigUInt64LE(BigInt(count), 32);
  record.writeBigUInt64LE(BigInt(directorySize), 40); record.writeBigUInt64LE(BigInt(directoryAt), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0); locator.writeBigUInt64LE(BigInt(end), 8); locator.writeUInt32LE(1, 16);
  return Buffer.concat([zip.subarray(0, end), record, locator, zip.subarray(end)]);
}

const patched = (zip: Buffer, change: (zip: Buffer) => void) => { const copy = Buffer.from(zip); change(copy); return copy; };
/** An Info-ZIP Unicode Path extra field naming `name`, for raw name bytes `raw`. */
function unicodePath(raw: Buffer, name: string, crc = crc32(raw)): Buffer {
  const utf8 = Buffer.from(name, "utf8");
  const field = Buffer.alloc(4 + 5 + utf8.length);
  field.writeUInt16LE(0x7075, 0); field.writeUInt16LE(5 + utf8.length, 2); field.writeUInt8(1, 4); field.writeUInt32LE(crc, 5);
  utf8.copy(field, 9);
  return field;
}

describe("a backup upload is refused for", () => {
  it("nothing, when it is a backup (the base every case below breaks)", async () => {
    expect(await outcome(rawZip([ok]))).toBe("ok");
    expect(await outcome(rawZip([{ ...ok, deflate: true }, { name: "筆記.md", data: "# 筆記", deflate: true }]))).toBe("ok");
  });

  // ── The container (zip.ts) ──
  const container: Array<[string, () => Buffer, { code: string; entry?: string }]> = [
    ["bytes that are not a zip", () => Buffer.from("not a zip at all, just text"), { code: "not_zip" }],
    ["an empty file", () => Buffer.alloc(0), { code: "not_zip" }],
    ["bytes after the end record (its comment length disagrees)", () => Buffer.concat([rawZip([ok]), Buffer.from("trailing")]), { code: "not_zip" }],
    ["a second disk", () => patched(rawZip([ok]), (z) => z.writeUInt16LE(1, eocd(z) + 4)), { code: "not_zip" }],
    ["a central header with a bad signature", () => rawZip([{ ...ok, central: (h) => h.writeUInt32LE(0x12345678, 0) }]), { code: "not_zip" }],
    ["a central directory past the end of the file", () => patched(rawZip([ok]), (z) => z.writeUInt32LE(z.length + 100, eocd(z) + 16)), { code: "not_zip" }],
    ["strong encryption", () => rawZip([{ ...ok, central: (h) => h.writeUInt16LE(0x0840, 8) }]), { code: "not_zip" }],
    ["a central header whose name runs past the end of the file", () => rawZip([{ ...ok, central: (h) => h.writeUInt16LE(0xffff, 28) }]), { code: "not_zip" }],
    ["an extra field longer than its room", () => rawZip([{ ...ok, extra: Buffer.from([0x01, 0x00, 0x20, 0x00, 0x00]) }]), { code: "not_zip" }],
    ["a name with a backslash", () => rawZip([ok, { name: "a\\b.md", data: "x" }]), { code: "unsafe_entry", entry: "invalid characters in fileName: a\\b.md" }],
    ["an absolute name", () => rawZip([ok, { name: "/etc/x.md", data: "x" }]), { code: "unsafe_entry", entry: "absolute path: /etc/x.md" }],
    ["a drive-letter name", () => rawZip([ok, { name: "C:/x.md", data: "x" }]), { code: "unsafe_entry", entry: "absolute path: C:/x.md" }],
    ["a name that climbs out", () => rawZip([ok, { name: "../x.md", data: "x" }]), { code: "unsafe_entry", entry: "invalid relative path: ../x.md" }],
    ["a name that climbs out half way", () => rawZip([ok, { name: "a/../../x.md", data: "x" }]), { code: "unsafe_entry", entry: "invalid relative path: a/../../x.md" }],
    ["a name that climbs out through its Unicode Path field", () => {
      const raw = Buffer.from("x.md");
      return rawZip([ok, { name: "x.md", nameBytes: raw, flags: 0, data: "x", extra: unicodePath(raw, "../x.md") }]);
    }, { code: "unsafe_entry", entry: "invalid relative path: ../x.md" }],
    ["a stored entry whose two sizes differ", () => rawZip([{ ...ok, central: (h) => h.writeUInt32LE(manifest.length + 1, 24) }]), { code: "not_zip" }],
    ["a ZIP64 field without the size it is needed for", () => rawZip([{ ...ok, deflate: true, central: (h) => h.writeUInt32LE(0xffffffff, 24), extra: Buffer.from([0x01, 0x00, 0x04, 0x00, 0, 0, 0, 0]) }]), { code: "not_zip" }],
    ["a size of 0xFFFFFFFF without a ZIP64 field", () => rawZip([ok, { name: "a.md", data: "x", deflate: true, central: (h) => h.writeUInt32LE(0xffffffff, 24) }]), { code: "not_zip" }],
    ["a local header position of 0xFFFFFFFF without a ZIP64 field", () => rawZip([ok, { name: media, data: "x", central: (h) => h.writeUInt32LE(0xffffffff, 42) }]), { code: "not_zip" }],
    ["a ZIP64 end record with a bad signature", () => withZip64End(rawZip([ok]), 1, { recordSignature: 0x01020304 }), { code: "not_zip" }],
  ];
  for (const [what, zip, refusal] of container) it(`the container: ${what}`, async () => { expect(await outcome(zip())).toEqual(refusal); });

  it("the container: more entries than a backup holds, refused by the stated count before the entries are read", async () => {
    expect(await outcome(withZip64End(rawZip([ok]), 200_001))).toEqual({ code: "too_many_entries" });
  });

  // ── An entry's data, found broken when it is read (the manifest is read while opening) ──
  const reading: Array<[string, () => Buffer]> = [
    ["a local header with a bad signature", () => rawZip([{ ...ok, local: (h) => h.writeUInt32LE(0x12345678, 0) }])],
    ["data past the end of the file", () => rawZip([{ ...ok, central: (h) => { h.writeUInt32LE(1 << 20, 20); h.writeUInt32LE(1 << 20, 24); } }])],
    ["a compression method other than stored or deflate", () => rawZip([{ ...ok, central: (h) => h.writeUInt16LE(12, 10) }])],
    ["more bytes than it declares", () => rawZip([{ ...ok, deflate: true, declaredSize: manifest.length - 5 }])],
    ["fewer bytes than it declares", () => rawZip([{ ...ok, deflate: true, declaredSize: manifest.length + 5 }])],
    ["data that is not deflate", () => rawZip([{ ...ok, claimDeflate: true }])],
    ["deflate cut short", () => {
      const whole = deflateRawSync(Buffer.from(manifest));
      return rawZip([{ ...ok, data: whole.subarray(0, whole.length - 3), claimDeflate: true, declaredSize: manifest.length }]);
    }],
  ];
  for (const [what, zip] of reading) it(`reading an entry: ${what}`, async () => { expect(await outcome(zip())).toEqual({ code: "entry_damaged", entry: MANIFEST }); });

  // ── What the names, kinds and sizes mean for a backup (backupFile.ts) ──
  const layout: Array<[string, () => Buffer, { code: string; entry?: string }]> = [
    ["a file a backup does not hold", () => rawZip([ok, { name: "notes.txt", data: "x" }]), { code: "unexpected_entry", entry: "notes.txt" }],
    ["a symlink", () => rawZip([ok, { name: "link.md", data: "/etc/passwd", unixMode: 0o120777 }]), { code: "unsafe_entry", entry: "link.md" }],
    ["a name given twice", () => rawZip([ok, { name: "a.md", data: "1" }, { name: "a.md", data: "2" }]), { code: "duplicate_entry", entry: "a.md" }],
    ["a name given twice in two encodings (CP437 and UTF-8)", () => rawZip([ok, { name: "é.md", data: "1" }, { name: "é.md", nameBytes: Buffer.from([0x82, 0x2e, 0x6d, 0x64]), flags: 0, data: "2" }]),
      { code: "duplicate_entry", entry: "é.md" }],
    ["an encrypted entry", () => rawZip([ok, { name: "secret.md", data: "x".repeat(20), encrypted: true, central: (h) => h.writeUInt32LE(8, 24) }]), { code: "encrypted_entry", entry: "secret.md" }],
    // Compressed bytes that would not trip the ratio rule on their own: only the size cap refuses it.
    ["a sidecar larger than a sidecar may be", () => rawZip([ok, { name: "big.md", data: randomBytes(MAX_JSON_BYTES / 150), deflate: true, declaredSize: MAX_JSON_BYTES + 1 }]),
      { code: "entry_too_large", entry: "big.md" }],
    // Read while opening (spaces.json), and refused as a broken zip rather than read as empty text.
    ["a deflated entry of no bytes at all", () => rawZip([ok, { name: ".onden/spaces.json", data: Buffer.alloc(0), claimDeflate: true, declaredSize: 0 }]),
      { code: "entry_damaged", entry: ".onden/spaces.json" }],
    ["a small archive that inflates past the zip-bomb budget", () => rawZip([ok, ...Array.from({ length: 10 }, () => ({
      name: `.onden/notes/${randomUUID()}.json`, data: "{}", deflate: true, declaredSize: MAX_JSON_BYTES - 1 }))]), { code: "backup_too_large" }],
    ["more bytes in all than a backup holds", () => rawZip([ok, ...Array.from({ length: Math.floor(maxUncompressedBytes() / MAX_HISTORY_BYTES) + 1 }, () => ({
      name: `.onden/history/${randomUUID()}.jsonl`, data: "{}", deflate: true, declaredSize: MAX_HISTORY_BYTES }))]), { code: "backup_too_large" }],
    ["no manifest", () => rawZip([{ name: "a.md", data: "x" }]), { code: "no_manifest" }],
    ["a manifest of another format", () => rawZip([{ name: MANIFEST, data: JSON.stringify({ format: "other", version: 1 }) }]), { code: "bad_manifest", entry: MANIFEST }],
    ["a manifest from a newer server", () => rawZip([{ name: MANIFEST, data: JSON.stringify({ format: "onden-backup", version: 99 }) }]), { code: "newer_version", entry: MANIFEST }],
  ];
  for (const [what, zip, refusal] of layout) it(`the layout: ${what}`, async () => { expect(await outcome(zip())).toEqual(refusal); });
});

describe("a backup's names are read the way their zip says", () => {
  it("a name without the UTF-8 flag is CP437, and a Unicode Path field written for it names the entry", async () => {
    const cp437 = Buffer.from([0x82, 0x2e, 0x6d, 0x64]); // "é.md"
    const path = join(dir, `${randomUUID()}.zip`);
    writeFileSync(path, rawZip([ok,
      { name: "é.md", nameBytes: cp437, flags: 0, data: "1" },
      { name: "x.md", nameBytes: Buffer.from("x.md"), flags: 0, data: "2", extra: unicodePath(Buffer.from("x.md"), "筆記.md") },
      // A Unicode Path field for another name (a stale CRC) is ignored.
      { name: "y.md", nameBytes: Buffer.from("y.md"), flags: 0, data: "3", extra: unicodePath(Buffer.from("y.md"), "../y.md", 1) },
    ]));
    const reader = await openBackup(path);
    reader.close();
    expect(await outcome(rawZip([ok, { name: "é.md", nameBytes: cp437, flags: 0, data: "1" }, { name: "é.md", data: "2" }]))).toEqual({ code: "duplicate_entry", entry: "é.md" });
    expect(await outcome(rawZip([ok, { name: "x.md", nameBytes: Buffer.from("x.md"), flags: 0, data: "2", extra: unicodePath(Buffer.from("x.md"), "筆記.md") },
      { name: "筆記.md", data: "1" }]))).toEqual({ code: "duplicate_entry", entry: "筆記.md" });
  });
});

describe("an attachment found broken while it is restored", () => {
  it("fails its stream, not the opening", async () => {
    const path = join(dir, `${randomUUID()}.zip`);
    writeFileSync(path, rawZip([ok, { name: media, data: "%PDF-1.4 x".repeat(100), deflate: true, declaredSize: 100 }]));
    const reader = await openBackup(path);
    try {
      const { stream } = await reader.openAttachment(media.slice("attachments/".length));
      await expect((async () => { for await (const _ of stream) { /* read */ } })()).rejects.toThrow();
    } finally {
      reader.close();
    }
  });

  it("whose data runs past the end of the file is refused when it is opened, before any of it is read", async () => {
    const path = join(dir, `${randomUUID()}.zip`);
    writeFileSync(path, rawZip([ok, { name: media, data: "%PDF-1.4", central: (h) => { h.writeUInt32LE(1 << 20, 20); h.writeUInt32LE(1 << 20, 24); } }]));
    const reader = await openBackup(path);
    try {
      await expect(reader.openAttachment(media.slice("attachments/".length))).rejects.toMatchObject({ code: "entry_damaged", entry: media });
    } finally {
      reader.close();
    }
  });
});
