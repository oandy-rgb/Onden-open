// Every archive a backup upload is refused for, one malicious zip per rule, with the code and entry the person is
// answered with (services/backupFile.ts over services/zip.ts). The zip reader's rules are the ones yauzl 3 applied
// before the backend read zips itself; this list was run against that reader too and gave the same answers.
// No database: openBackup reads a file.

import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { randomBytes, randomUUID } from "node:crypto";
import { BackupFileError, MAX_HISTORY_BYTES, MAX_JSON_BYTES, MAX_HISTORY_LINE_CHARS, backupEntryKind, maxBackupUploadBytes, maxUncompressedBytes, openBackup, type BackupFileProblem } from "../services/backupFile.js";
import { storedCapFor } from "../services/mediaStore.js";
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

describe("what a backup may hold", () => {
  const id = randomUUID().replaceAll("-", "");

  it("opens with the folder entries and the README a zip of a backup folder carries", async () => {
    const folders = ["attachments/", ".trash/", ".onden/", ".onden/notes/", ".onden/history/"].map((name) => ({ name, data: "" }));
    expect(await outcome(rawZip([ok, ...folders, { name: "README.txt", data: "readme" }]))).toBe("ok");
  });

  it("an attachment must be a media id of a type the app stores", async () => {
    for (const name of [`attachments/${id}.exe`, `attachments/${id}.html`, "attachments/a photo.pdf", `attachments/${id}`]) {
      expect(await outcome(rawZip([ok, { name, data: "x" }]))).toEqual({ code: "unexpected_entry", entry: name });
    }
    expect(await outcome(rawZip([ok, { name: `attachments/${id}.PDF`, data: "x" }]))).toBe("ok");
    // A media id may hold dots (an older or imported name): the type is what follows the last one.
    expect(await outcome(rawZip([ok, { name: "attachments/lecture.v2.pdf", data: "x" }]))).toBe("ok");
  });

  it("a refusal says what the named entry is", () => {
    const parts: Array<[string, string]> = [
      [MANIFEST, "manifest"], [".onden/spaces.json", "spaces"], [".onden/extras.json", "extras"], ["README.txt", "readme"],
      [`.onden/notes/${randomUUID()}.json`, "note"], [`.onden/history/${randomUUID()}.jsonl`, "history"],
      [`attachments/${id}.pdf`, "attachment"], ["a/b.md", "markdown"], ["attachments/", "directory"],
    ];
    for (const [name, part] of parts) expect([name, new BackupFileError("entry_damaged", name).part]).toEqual([name, part]);
    expect(new BackupFileError("not_zip").part).toBeNull();
    for (const name of ["a\\b.md", "/a.md", "../a.md", "a/./b.md", "a\0.md"]) expect([name, backupEntryKind(name)]).toEqual([name, null]);
  });

  it("each refusal is answered with the status that says whose problem it is", () => {
    const statuses: Partial<Record<BackupFileProblem, number>> = {
      backup_too_large: 413, backup_no_room: 507, backup_busy: 503, backup_check_timeout: 503, not_zip: 400, bad_manifest: 400,
    };
    for (const [code, status] of Object.entries(statuses)) expect([code, new BackupFileError(code as BackupFileProblem).status]).toEqual([code, status]);
  });

  it("the sizes: twice the upload cap inflated, never under 8 GB; a cap of 0 is no cap setting", () => {
    const GB = 1024 ** 3;
    const at = (mb: string) => {
      process.env.ONDEN_MAX_BACKUP_MB = mb;
      try { return [maxBackupUploadBytes(), maxUncompressedBytes()]; } finally { delete process.env.ONDEN_MAX_BACKUP_MB; }
    };
    expect(at("100")).toEqual([100 * 1024 * 1024, 8 * GB]);
    expect(at(String(10 * 1024))).toEqual([10 * GB, 20 * GB]);
    expect(at("0")).toEqual([16 * GB, 32 * GB]);
  });
});

const HISTORY_MANIFEST = { name: MANIFEST, data: JSON.stringify({ format: "onden-backup", version: 3, created_at: "2026-12-01T00:00:00.000Z", counts: {} }) };

/** The opened reader of `entries` (the manifest is added), closed after `use`. */
async function reading<T>(entries: Parameters<typeof rawZip>[0], use: (reader: Awaited<ReturnType<typeof openBackup>>) => Promise<T>): Promise<T> {
  const path = join(dir, `${randomUUID()}.zip`);
  writeFileSync(path, rawZip([HISTORY_MANIFEST, ...entries]));
  const reader = await openBackup(path);
  try { return await use(reader); } finally { reader.close(); }
}
const linesOf = async (lines: AsyncIterable<string>) => { const out: string[] = []; for await (const line of lines) out.push(line); return out; };

describe("a note's history file", () => {
  const id = randomUUID(), other = randomUUID();
  const entry = (name: string, data: string) => ({ name: `.onden/history/${name}.jsonl`, data, deflate: true });

  it("is read line by line, whole: long multi-byte lines across chunks, empty lines, a last line without a newline", async () => {
    const long = "筆記🙂".repeat(40_000);
    const lines = ["first", long, "", `x${long}`, "last"];
    for (const text of [lines.join("\n"), `${lines.join("\n")}\n`]) {
      // Stored, so that the file is read in chunks that split characters.
      await reading([{ name: `.onden/history/${id}.jsonl`, data: text }], async (reader) => {
        expect(await linesOf(reader.openHistory(id)!)).toEqual(lines);
        expect(reader.openHistory(other)).toBeNull();
      });
    }
  });

  it("that ends half way through a character keeps what came before it", async () => {
    await reading([{ name: `.onden/history/${id}.jsonl`, data: Buffer.from([0x61, 0x0a, 0x62, 0xe7]) }], async (reader) => {
      expect(await linesOf(reader.openHistory(id)!)).toEqual(["a", "b\uFFFD"]);
    });
  });

  it("is counted by reading it: versions and bytes of the lines that hold one, notes that have any", async () => {
    await reading([entry(id, "一\n\ntwo\n"), entry(other, "\n\n"), { name: `.onden/history/${randomUUID()}.jsonl`, data: "not deflate", claimDeflate: true }], async (reader) => {
      expect(await reader.countHistory()).toEqual({ notes: 1, versions: 2, bytes: 6 });
    });
  });

  it("that is broken fails when read, naming itself", async () => {
    await reading([{ name: `.onden/history/${id}.jsonl`, data: "not deflate", claimDeflate: true }], async (reader) => {
      await expect(linesOf(reader.openHistory(id)!)).rejects.toMatchObject({ code: "entry_damaged", entry: `.onden/history/${id}.jsonl` });
    });
  });

  it("holds a line as long as the limit and refuses one character more, with or without its newline", async () => {
    const at = "a".repeat(MAX_HISTORY_LINE_CHARS);
    for (const [text, fits] of [[at, true], [`${at}\n`, true], [`${at}a`, false], [`${at}a\nshort`, false]] as const) {
      await reading([entry(id, text)], async (reader) => {
        const read = linesOf(reader.openHistory(id)!);
        if (fits) expect((await read).map((line) => line.length)).toEqual([MAX_HISTORY_LINE_CHARS]);
        else await expect(read).rejects.toMatchObject({ code: "entry_too_large" });
      });
    }
  });
});

describe("a note's sidecar", () => {
  const id = randomUUID();
  const note = {
    id, node_type: "content", title: "t", markdown: "m", parent_id: null, deleted_at: null, hidden: false,
    created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z", attributes: [{ key: "k", value: "v" }], tags: ["a"],
  };
  const read = (data: string) => reading([{ name: `.onden/notes/${id}.json`, data }], (reader) => reader.readNote(id));

  it("is read as written, with no media when it names none", async () => {
    expect(await read(JSON.stringify(note))).toEqual({ ...note, media: [] });
    for (const more of [{ node_type: "canvas" }, { node_type: "class_tag" }, { parent_id: randomUUID(), deleted_at: note.created_at }, { media: ["a.png"] }]) {
      await expect(read(JSON.stringify({ ...note, ...more }))).resolves.toMatchObject(more);
    }
  });

  // Checked before the restore writes anything: a bad value found half way would leave part of a restore.
  const bad: Array<[string, unknown]> = [
    ["not an object", 5], ["nothing", null], ["another note's id", { ...note, id: randomUUID() }], ["a kind the app has none of", { ...note, node_type: "page" }],
    ["no kind", { ...note, node_type: 1 }], ["no title", { ...note, title: null }], ["no body", { ...note, markdown: 3 }], ["a parent that is not an id", { ...note, parent_id: 4 }],
    ["a deletion time of the wrong kind", { ...note, deleted_at: 0 }], ["a bad creation time", { ...note, created_at: "yesterday-ish" }],
    ["a number for a time", { ...note, updated_at: 5 }], ["hidden of the wrong kind", { ...note, hidden: "no" }], ["attributes that are no list", { ...note, attributes: {} }],
    ["one attribute without a value", { ...note, attributes: [...note.attributes, { key: "x" }] }], ["one attribute without a key", { ...note, attributes: [...note.attributes, { value: "x" }] }],
    ["an empty attribute", { ...note, attributes: [null] }], ["tags that are no list", { ...note, tags: "a" }], ["one tag that is no id", { ...note, tags: ["a", 1] }],
    ["media that is no list", { ...note, media: "a.png" }], ["one medium that is no name", { ...note, media: ["a.png", 2] }],
  ];
  for (const [what, value] of bad) {
    it(`is refused with ${what}`, async () => {
      await expect(read(JSON.stringify(value))).rejects.toMatchObject({ code: "bad_note", entry: `.onden/notes/${id}.json` });
    });
  }

  it("that is not JSON, or is not there, is a bad note", async () => {
    await expect(read("{")).rejects.toMatchObject({ code: "bad_note" });
    await expect(reading([], (reader) => reader.readNote(id))).rejects.toMatchObject({ code: "bad_note", entry: `.onden/notes/${id}.json` });
  });
});

describe("the manifest's list of checksums", () => {
  const good = "0".repeat(64);
  it("must be names to SHA-256 hex, every one of them", async () => {
    const answer = async (sha256: unknown) => outcome(rawZip([{ name: MANIFEST, data: JSON.stringify({ format: "onden-backup", version: 1, sha256 }) }]));
    for (const bad of [5, "x", null, [good], { [MANIFEST]: 7 }, { [MANIFEST]: good.slice(1) }, { [MANIFEST]: `${good}0` }, { [MANIFEST]: `z${good}` }, { [MANIFEST]: [good] }, { [MANIFEST]: good, "a.md": "no" }]) {
      expect([bad, await answer(bad)]).toEqual([bad, { code: "bad_manifest", entry: MANIFEST }]);
    }
    expect(await answer({ [MANIFEST]: good })).toBe("ok");
  });
});

describe("a part of the manifest's folder that is not JSON", () => {
  it("is refused by name, never read as empty", async () => {
    const good = { name: MANIFEST, data: manifest };
    for (const [name, data] of [[".onden/spaces.json", "[{"], [".onden/extras.json", "{,}"], [".onden/spaces.json", '["unfinished']] as const) {
      expect(await outcome(rawZip([good, { name, data }]))).toEqual({ code: "bad_manifest", entry: name });
    }
    expect(await outcome(rawZip([{ name: MANIFEST, data: '{"format":"onden' }]))).toEqual({ code: "bad_manifest", entry: MANIFEST });
  });
});

describe("a long text in a sidecar", () => {
  // Past the parse-cost limit if its brackets were counted: they are inside a string, after an escaped quote.
  const braces = "{".repeat(7_000_000);
  const manifestWith = (rest: string) => outcome(rawZip([{ name: MANIFEST, data: `{"format":"onden-backup","version":1,${rest}}`, deflate: true }]));

  it("is not mistaken for structure, and a string that ends in a backslash does not hide what follows", async () => {
    expect(await manifestWith(`"note":"a\\"${braces}"`)).toBe("ok");
    expect(await manifestWith(`"note":"a\\\\","more":[${"{},".repeat(7_000_000)}{}]`)).toEqual({ code: "entry_too_large", entry: MANIFEST });
  });
});

describe("what opening a backup reports", () => {
  const id = () => randomUUID().replaceAll("-", "");

  it("the notes, the attachments with their sizes and the notes with history, folder entries not counted", async () => {
    const [noteA, noteB] = [randomUUID(), randomUUID()], file = `${id()}.pdf`;
    await reading([
      { name: "attachments/", data: "" }, { name: ".onden/notes/", data: "" }, { name: "a.md", data: "x" },
      { name: `.onden/notes/${noteA}.json`, data: "{}" }, { name: `.onden/notes/${noteB}.json`, data: "{}" },
      { name: `.onden/history/${noteB}.jsonl`, data: "{}" }, { name: `attachments/${file}`, data: "12345", deflate: true },
    ], async (reader) => {
      expect(reader.noteIds).toEqual([noteA, noteB]);
      expect([...reader.historyNoteIds]).toEqual([noteB]);
      expect([...reader.attachments]).toEqual([file]);
      expect(reader.attachmentSize(file)).toBe(5);
      expect(reader.attachmentSize(`${id()}.pdf`)).toBe(0);
      const absent = `${id()}.pdf`;
      await expect(reader.openAttachment(absent)).rejects.toMatchObject({ code: "bad_note", entry: `attachments/${absent}`, part: "attachment" });
      expect(reader.spaces).toEqual([]);
      expect(reader.extras).toBeNull();
    });
  });

  it("spaces that are no list are no spaces", async () => {
    await reading([{ name: ".onden/spaces.json", data: '{"a":1}' }], async (reader) => expect(reader.spaces).toEqual([]));
  });

  it("a manifest without a version number, one naming a sealed space, and history under a format that had none are refused", async () => {
    const open = (more: Record<string, unknown>, ...entries: Parameters<typeof rawZip>[0]) =>
      outcome(rawZip([{ name: MANIFEST, data: JSON.stringify({ format: "onden-backup", ...more }) }, ...entries]));
    const history = { name: `.onden/history/${randomUUID()}.jsonl`, data: "{}" };
    expect(await open({ version: "1" })).toEqual({ code: "bad_manifest", entry: MANIFEST });
    expect(await open({ version: 1, sealing: 1 })).toEqual({ code: "bad_manifest", entry: MANIFEST });
    expect(await open({ version: 1, sealing: { [randomUUID()]: { scheme: "e2e-1" } } })).toEqual({ code: "sealed_space_unsupported", entry: MANIFEST });
    expect(await open({ version: 2 }, history, { name: "a.md", data: "x" })).toEqual({ code: "unexpected_entry", entry: ".onden/history" });
    expect(await open({ version: 2 }, { name: "a.md", data: "x" })).toBe("ok");
    expect(await open({ version: 3 }, history)).toBe("ok");
  });

  it("an attachment past its type's size is refused, the archive's inflated size may reach the floor exactly, and a larger archive 200 times its size", async () => {
    const file = `attachments/${id()}.svg`; // the smallest cap
    expect(await outcome(rawZip([ok, { name: file, data: randomBytes(64 * 1024), deflate: true, declaredSize: storedCapFor(".svg") + 1 }])))
      .toEqual({ code: "entry_too_large", entry: file });
    const sidecar = (size: number) => ({ name: `.onden/notes/${randomUUID()}.json`, data: "{}", deflate: true, declaredSize: size });
    // 8 sidecars' worth of bytes is the 512 MB floor: exactly that much is taken.
    const full = [...Array.from({ length: 7 }, () => sidecar(MAX_JSON_BYTES)), sidecar(MAX_JSON_BYTES - manifest.length)];
    expect(await outcome(rawZip([ok, ...full]))).toBe("ok");
    // 3 MB of file allows 600 MB, past the floor.
    const more = Array.from({ length: 9 }, () => sidecar(MAX_JSON_BYTES - 1024 * 1024));
    expect(await outcome(rawZip([ok, { name: "b.md", data: randomBytes(3 * 1024 * 1024) }, ...more]))).toBe("ok");
  });

  it("a check that runs out of time is refused, whether between entries or inside one", async () => {
    // Looks at the clock: the deadline, then before each entry and at each chunk. The limit passes at look number `late`.
    const checked = async (late: number, entries: Parameters<typeof rawZip>[0]) => {
      const path = join(dir, `${randomUUID()}.zip`);
      writeFileSync(path, rawZip(entries));
      const reader = await openBackup(path);
      let looks = 0;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => (looks++ < late ? 0 : 10_000));
      try { await reader.verify(1000); } finally { clock.mockRestore(); reader.close(); }
    };
    await expect(checked(2, [ok])).rejects.toMatchObject({ code: "backup_check_timeout" }); // at the first chunk
    await expect(checked(3, [ok, { name: "a.md", data: "" }])).rejects.toMatchObject({ code: "backup_check_timeout" }); // before an empty entry
  });
});
