// A backup package is checked before anything is written, and a package the app itself wrote always comes back
// (services/backupFile.ts over services/zip.ts). No database: staging an upload reads the zip only.

import { afterAll, describe, expect, it } from "vitest";
import { createWriteStream, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { BackupFileError, openBackup, stageBackupUpload, discardUpload } from "../services/backupFile.js";
import { openZip, writeZip } from "../services/zip.js";
import { pipeline } from "node:stream/promises";
import { rawZip } from "./helpers/rawZip.js";

const dir = mkdtempSync(join(tmpdir(), "backup-integrity-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const MB = 1024 * 1024;
const MANIFEST = ".onden/manifest.json";
const sidecar = `.onden/notes/${randomUUID()}.json`;
const media = `attachments/${randomUUID().replaceAll("-", "")}.pdf`;
const baseManifest = { format: "onden-backup", version: 1, created_at: "2026-12-01T00:00:00.000Z", counts: {} };
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** What staging `zip` as an upload answers: "ok", or the refusal's code, entry and part. */
async function staged(zip: Buffer): Promise<string | { code: string; entry?: string; part: string | null }> {
  try {
    const { uploadId } = await stageBackupUpload("a-person", Readable.from([zip]), zip.length);
    await discardUpload(uploadId);
    return "ok";
  } catch (error) {
    if (!(error instanceof BackupFileError)) throw error;
    return { code: error.code, ...(error.entry === undefined ? {} : { entry: error.entry }), part: error.part };
  }
}

/** A package whose manifest lists the SHA-256 of `entries` (or of none: an older backup). */
const withManifest = (entries: Array<{ name: string; data: Buffer | string }>, listed: boolean, extra: Record<string, unknown> = {}) =>
  rawZip([...entries, { name: MANIFEST, data: JSON.stringify({ ...baseManifest, ...(listed ? { sha256: Object.fromEntries(entries.map((e) => [e.name, sha256(e.data)])) } : {}), ...extra }) }]);

const note = { name: sidecar, data: JSON.stringify({ id: "x", title: "a note" }), deflate: true };
const pdf = { name: media, data: Buffer.from("%PDF-1.4 " + "attachment ".repeat(500)) };

describe("a backup package is checked whole before it is kept", () => {
  it("a package with hashes and a package without them (written before hashes) are both sound", async () => {
    expect(await staged(withManifest([note, pdf], true))).toBe("ok");
    expect(await staged(withManifest([note, pdf], false))).toBe("ok");
  });

  it("flipped CRC-32 of an entry: refused, naming it and what it is", async () => {
    const zip = rawZip([note, pdf, { name: MANIFEST, data: JSON.stringify(baseManifest) }]);
    const flipped = Buffer.from(zip);
    // The CRC-32 field of the central header of the attachment.
    const central = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), zip.indexOf(Buffer.from(media), zip.length - 400));
    flipped.writeUInt32LE(flipped.readUInt32LE(central + 16) ^ 1, central + 16);
    expect(await staged(flipped)).toEqual({ code: "entry_damaged", entry: media, part: "attachment" });
  });

  it("a flipped byte of an entry's content, in a package without hashes: refused by its CRC-32", async () => {
    const zip = rawZip([{ ...note, deflate: false }, pdf, { name: MANIFEST, data: JSON.stringify(baseManifest) }]);
    const flipped = Buffer.from(zip);
    const at = flipped.indexOf(Buffer.from("attachment attachment")) + 3;
    flipped[at] = flipped[at]! ^ 0x20;
    expect(await staged(flipped)).toEqual({ code: "entry_damaged", entry: media, part: "attachment" });
  });

  it("an entry changed with its CRC-32 made right again: refused by the manifest's hash", async () => {
    const changed = Buffer.from(pdf.data.toString().replace("attachment", "attachmenT"));
    const zip = rawZip([note, { name: media, data: changed }, { name: MANIFEST, data: JSON.stringify({ ...baseManifest, sha256: { [sidecar]: sha256(note.data), [media]: sha256(pdf.data) } }) }]);
    expect(await staged(zip)).toEqual({ code: "entry_damaged", entry: media, part: "attachment" });
  });

  it("an entry the manifest lists is gone: entry_missing", async () => {
    const zip = rawZip([note, { name: MANIFEST, data: JSON.stringify({ ...baseManifest, sha256: { [sidecar]: sha256(note.data), [media]: sha256(pdf.data) } }) }]);
    expect(await staged(zip)).toEqual({ code: "entry_missing", entry: media, part: "attachment" });
  });

  it("a manifest whose hashes are not hashes is a bad manifest", async () => {
    expect(await staged(withManifest([note], false, { sha256: { [sidecar]: "nope" } }))).toEqual({ code: "bad_manifest", entry: MANIFEST, part: "manifest" });
  });

  it("a damaged manifest is named too", async () => {
    const zip = rawZip([note, { name: MANIFEST, data: JSON.stringify(baseManifest) }]);
    const flipped = Buffer.from(zip);
    const at = flipped.indexOf(Buffer.from("onden-backup")) + 2;
    flipped[at] = flipped[at]! ^ 0x01;
    expect(await staged(flipped)).toEqual({ code: "entry_damaged", entry: MANIFEST, part: "manifest" });
  });

  it("a truncated file is not a zip at all", async () => {
    const zip = withManifest([note, pdf], true);
    for (const cut of [10, 100, zip.length >> 1, zip.length - 1]) expect(await staged(zip.subarray(0, zip.length - cut))).toMatchObject({ code: "not_zip" });
  });

  it("an entry cut short inside a package whose directory is whole: damaged, naming the entry", async () => {
    const cutShort = rawZip([note, { name: media, data: pdf.data, deflate: true, declaredSize: pdf.data.length + 10 }, { name: MANIFEST, data: JSON.stringify(baseManifest) }]);
    expect(await staged(cutShort)).toEqual({ code: "entry_damaged", entry: media, part: "attachment" });
  });
});

describe("a package the app itself wrote always comes back", () => {
  it("a highly compressible valid entry bigger than the old 64 MB sidecar cap is restored", async () => {
    const zeros = Buffer.alloc(100 * MB, 0x20); // a note whose attributes are 100 MB of one repeating drawing
    expect(await staged(withManifest([{ name: sidecar, data: zeros, deflate: true } as never], false))).toBe("ok");
  }, 60_000);

  it("silence: attachments that compress a thousand-fold and add up to more than the 512 MB floor", async () => {
    const path = join(dir, "silence.zip");
    const zip = writeZip({ sha256: true });
    const saving = pipeline(zip.stream, createWriteStream(path));
    const silent = () => Readable.from([Buffer.alloc(150 * MB)]); // under the 200 MB an audio file may be
    const names = Array.from({ length: 4 }, () => `attachments/${randomUUID().replaceAll("-", "")}.wav`);
    for (const name of names) await zip.add(name, silent());
    await zip.add(MANIFEST, JSON.stringify({ ...baseManifest, sha256: Object.fromEntries(zip.digests) }));
    await zip.finish();
    await saving;
    const reader = await openBackup(path);
    try {
      await reader.verify();
      expect(reader.attachments.size).toBe(4);
    } finally { reader.close(); }
  }, 120_000);

  it("the writer's hash of an entry is the SHA-256 of its bytes, for text, bytes and a stream, and it is not made unless asked", async () => {
    const path = join(dir, "digests.zip");
    const zip = writeZip({ sha256: true });
    const plain = writeZip();
    const saving = [pipeline(zip.stream, createWriteStream(path)), pipeline(plain.stream, createWriteStream(join(dir, "plain.zip")))];
    const bytes = Buffer.from("bytes ".repeat(50_000));
    await zip.add("a.md", "text 筆記");
    await zip.add("b.bin", bytes);
    await zip.add("c.bin", Readable.from([bytes.subarray(0, 1000), bytes.subarray(1000)]));
    await plain.add("a.md", "text");
    await zip.finish(); await plain.finish();
    await Promise.all(saving);
    expect(Object.fromEntries(zip.digests)).toEqual({ "a.md": sha256("text 筆記"), "b.bin": sha256(bytes), "c.bin": sha256(bytes) });
    expect(plain.digests.size).toBe(0);
    // The zip reader's CRC-32 check passes for all of them (a writer and reader that agree).
    const reader = await openZip(path);
    for (const entry of reader.entries) for await (const _ of await reader.openEntry(entry)) { /* read */ }
    reader.close();
  });
});

describe("a zip bomb is still refused", () => {
  it("a small archive that claims far more than deflate can make of it (backup_too_large, before anything is read)", async () => {
    const claims = Array.from({ length: 20 }, () => ({ name: `.onden/notes/${randomUUID()}.json`, data: "{}", deflate: true, declaredSize: 200 * MB }));
    expect(await staged(withManifest(claims, false))).toEqual({ code: "backup_too_large", part: null });
  });

  it("an entry that is really bigger than it says is refused when it is read, not trusted", async () => {
    const lying = { name: sidecar, data: Buffer.alloc(10 * MB, 0x41), deflate: true, declaredSize: 1000 };
    expect(await staged(withManifest([lying], false))).toEqual({ code: "entry_damaged", entry: sidecar, part: "note" });
  });
});
