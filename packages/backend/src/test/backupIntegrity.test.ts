// A backup package is checked before anything is written, and a package the app itself wrote always comes back
// (services/backupFile.ts over services/zip.ts). No database: staging an upload reads the zip only.

import { afterAll, describe, expect, it, vi } from "vitest";
import { createWriteStream, mkdtempSync, rmSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { BackupFileError, MAX_JSON_BYTES, openBackup, stageBackupUpload, discardUpload } from "../services/backupFile.js";
import { openZip, writeZip } from "../services/zip.js";
import { pipeline } from "node:stream/promises";
import { rawZip } from "./helpers/rawZip.js";
import { stickerWriteProblem } from "@onden/markdown/ink";

const dir = mkdtempSync(join(tmpdir(), "backup-integrity-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const MB = 1024 * 1024;
const MANIFEST = ".onden/manifest.json";
// backupFile.ts's own limits, stated again here: changing one is a change of behaviour.
const MAX_JSON_PARSE_BYTES = 400 * MB;
/** Empty objects, `{},` each (priced 64 + 10 bytes of parse estimate): just enough of them to be refused. */
const FLOOD = Math.ceil(MAX_JSON_PARSE_BYTES / (64 + 10)) + 1;
const MAX_VERIFIES = 2;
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
  it("the writer's hash of an entry is the SHA-256 of its bytes, for text, bytes and a stream, and it is not made unless asked", async () => {
    const path = join(dir, "digests.zip");
    const zip = writeZip({ sha256: true });
    const plain = writeZip({ sha256: false });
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
  it("a small archive that declares far more than it holds (backup_too_large, before anything is read)", async () => {
    const claims = Array.from({ length: 20 }, () => ({ name: `.onden/notes/${randomUUID()}.json`, data: "{}", deflate: true, declaredSize: 60 * MB }));
    expect(await staged(withManifest(claims, false))).toEqual({ code: "backup_too_large", part: null });
  });

  // Honest sizes, past the floor and far under maxUncompressedBytes(): only the ratio stops it. Long silence the app
  // itself wrote is refused the same way (backupFile.ts, the module comment).
  it("a real bomb between the floor and the absolute maximum (600 MB of zeros in under 1 MB)", async () => {
    const path = join(dir, "bomb.zip");
    const zip = writeZip({ sha256: true });
    const saving = pipeline(zip.stream, createWriteStream(path));
    const silent = () => Readable.from([Buffer.alloc(150 * MB)]); // under the 200 MB an audio file may be
    const names = Array.from({ length: 4 }, () => `attachments/${randomUUID().replaceAll("-", "")}.wav`);
    for (const name of names) await zip.add(name, silent());
    await zip.add(MANIFEST, JSON.stringify({ ...baseManifest, sha256: Object.fromEntries(zip.digests) }));
    await zip.finish();
    await saving;
    expect((await stat(path)).size).toBeLessThan(MB);
    await expect(openBackup(path)).rejects.toMatchObject({ code: "backup_too_large" });
  }, 120_000);

  it("an entry that is really bigger than it says is refused when it is read, not trusted", async () => {
    const lying = { name: sidecar, data: Buffer.alloc(10 * MB, 0x41), deflate: true, declaredSize: 1000 };
    expect(await staged(withManifest([lying], false))).toEqual({ code: "entry_damaged", entry: sidecar, part: "note" });
  });
});

describe("parsing a sidecar has a memory bound", () => {
  const tiny = (values: number) => `[${"{},".repeat(values - 1)}{}]`;

  // A few MB of `{}` parses to hundreds of MB; a few hundred MB of it ends the process.
  it.each([
    ["the manifest", MANIFEST, "manifest"],
    ["spaces.json", ".onden/spaces.json", "spaces"],
    ["extras.json", ".onden/extras.json", "extras"],
  ])("%s that would parse to too much is refused without being parsed", async (_what, name, part) => {
    const flood = { name, data: tiny(FLOOD), deflate: true };
    const zip = rawZip(name === MANIFEST ? [flood] : [flood, { name: MANIFEST, data: JSON.stringify(baseManifest) }]);
    const parse = vi.spyOn(JSON, "parse");
    expect(await staged(zip)).toEqual({ code: "entry_too_large", entry: name, part });
    expect(parse.mock.calls.some(([text]) => text.length > MB)).toBe(false);
    parse.mockRestore();
  });

  it("a note sidecar too: refused when it is read", async () => {
    const path = join(dir, "flood.zip");
    await writeFile(path, withManifest([{ name: sidecar, data: tiny(FLOOD) }], false));
    const reader = await openBackup(path);
    try {
      await expect(reader.readNote(sidecar.slice(".onden/notes/".length, -".json".length))).rejects.toMatchObject({ code: "entry_too_large" });
    } finally { reader.close(); }
  });

  it("what is inside a string is not counted", async () => {
    const commas = JSON.stringify({ ...baseManifest, note: `\\"${",[{".repeat(FLOOD)}\\` });
    expect(await staged(rawZip([{ name: MANIFEST, data: commas, deflate: true }]))).toBe("ok");
  });

  // extras.json carries every sticker the person has (no limit on how many), and a sticker's strokes are arrays of points:
  // the most structured content a person makes. Each sticker here is within what a save allows (stickerWriteProblem).
  it("extras.json with many full stickers (every one a save allows) is accepted", async () => {
    const stroke = (s: number) => ({
      id: `s${s}`, toolId: "pen", color: "#222222", size: 2,
      points: Array.from({ length: 80 }, (_, i) => [10 + i * 3, 20 + s]),
    });
    const content = { v: 1, box: { w: 400, h: 300 }, ink: { strokes: Array.from({ length: 200 }, (_, s) => stroke(s)), shapes: [] }, texts: [], images: [] };
    expect(stickerWriteProblem(content as never)).toBeNull();
    const sticker = (i: number) => ({
      id: randomUUID(), name: `sticker ${i}`, set_name: "set", content, source: "drawn", origin: null, author: "", licence: "",
      favourite: false, deleted_at: null, created_at: "2026-12-01T00:00:00.000Z", files: [],
    });
    const extras = JSON.stringify({ version: 2, review: [], focus: [], rss: [], prefs: [], moduleSettings: [], stickers: Array.from({ length: 45 }, (_, i) => sticker(i)), functionRefs: [], modules: null, site: null });
    expect(extras.length).toBeLessThan(MAX_JSON_BYTES);
    expect(await staged(withManifest([{ name: ".onden/extras.json", data: extras, deflate: true } as never], true))).toBe("ok");
  });

  it("a sidecar over 64 MB is refused", async () => {
    expect(await staged(withManifest([{ name: sidecar, data: Buffer.alloc(MAX_JSON_BYTES + 1, 0x20), deflate: true } as never], false)))
      .toEqual({ code: "entry_too_large", entry: sidecar, part: "note" });
  });
});

describe("checking uploads is bounded", () => {
  /** A sound package whose check reads for a while. */
  const slowPackage = async () => {
    const path = join(dir, `${randomUUID()}.zip`);
    await writeFile(path, withManifest([{ name: media, data: Buffer.alloc(20 * MB), deflate: true } as never], true));
    return path;
  };

  it(`at most ${MAX_VERIFIES} are checked at once: one more is refused, a new upload before its body is read`, async () => {
    const readers = await Promise.all(Array.from({ length: MAX_VERIFIES + 1 }, async () => openBackup(await slowPackage())));
    try {
      const running = readers.slice(0, MAX_VERIFIES).map((reader) => reader.verify());
      await expect(readers[MAX_VERIFIES]!.verify()).rejects.toMatchObject({ code: "backup_busy", status: 503 });
      let taken = false;
      const body = new Readable({ read() { taken = true; this.push(null); } });
      await expect(stageBackupUpload("a-person", body, 100)).rejects.toMatchObject({ code: "backup_busy" });
      expect(taken).toBe(false);
      await Promise.all(running);
      await readers[MAX_VERIFIES]!.verify(); // a turn is free again
    } finally { for (const reader of readers) reader.close(); }
  }, 60_000);

  it("a check that runs out of time refuses the upload, keeps nothing and frees its turn", async () => {
    const zip = withManifest([pdf], true);
    for (let i = 0; i <= MAX_VERIFIES; i++) {
      await expect(stageBackupUpload("a-person", Readable.from([zip]), zip.length, { verifyTimeoutMs: 0 }))
        .rejects.toMatchObject({ code: "backup_check_timeout", status: 503 });
    }
    expect(await staged(zip)).toBe("ok");
  });
});
