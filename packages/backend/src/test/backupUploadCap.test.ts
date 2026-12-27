// The backup upload cap (services/backupFile.ts): a backup downloads at any size, so restoring takes one past the
// old 1 GB limit — streamed to a file on disk, never held in memory — and refuses, in plain codes, a file that does
// not fit the cap or the disk. No database: only the staging of the upload.

import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readdirSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { DEFAULT_MAX_BACKUP_REQUEST_BYTES } from "@onden/markdown";
import {
  BackupUploadNotFound, discardUpload, holdUpload, maxBackupUploadBytes, maxUncompressedBytes, openBackupUpload, releaseUpload,
  stageBackupUpload, sweepUploadsAtBoot, uploadAvailable, uploadHeld,
} from "../services/backupFile.js";
import { FREE_SPACE_MARGIN_BYTES } from "../services/mediaFiles.js";
import { rawZip } from "./helpers/rawZip.js";

const MB = 1024 * 1024;
const OLD_CAP_BYTES = 1024 * MB;
const manifest = JSON.stringify({ format: "onden-backup", version: 1, created_at: new Date().toISOString(), counts: {} });
const uploadFolder = join(process.cwd(), "content", "backup-uploads");
const leftovers = () => (existsSync(uploadFolder) ? readdirSync(uploadFolder).filter((n) => n.endsWith(".part")) : []);

/** A valid backup zip of `videos` stored attachments, each `padBytes` long, read out as a stream of zero chunks: the
 *  file is large, the test's own memory is not. Staging reads every entry whole to check it, so each states the CRC-32
 *  of its zeros. */
function paddedBackup(videos: number, padBytes: number, onChunk: () => void): { body: Readable; bytes: number } {
  const names = Array.from({ length: videos }, () => `attachments/${randomUUID().replaceAll("-", "")}.mp4`);
  const base = rawZip([{ name: ".onden/manifest.json", data: manifest }, ...names.map((name) => ({ name, data: Buffer.alloc(1) }))]);
  // Where each part of `base` sits: the manifest's local entry, then one local entry per video, then the central directory.
  const manifestLocal = 30 + ".onden/manifest.json".length + manifest.length;
  const localSizes = names.map((name) => 30 + Buffer.byteLength(name) + 1);
  const centralStart = manifestLocal + localSizes.reduce((a, b) => a + b, 0);
  const patched = Buffer.from(base);
  // The CRC-32 of 1 + padBytes zero bytes.
  const zeros = Buffer.alloc(8 * MB);
  let zerosCrc = 0;
  for (let left = 1 + padBytes; left > 0; left -= zeros.length) zerosCrc = crc32(left >= zeros.length ? zeros : zeros.subarray(0, left), zerosCrc);
  let at = manifestLocal;
  for (const size of localSizes) { patched.writeUInt32LE(zerosCrc, at + 14); patched.writeUInt32LE(1 + padBytes, at + 18); patched.writeUInt32LE(1 + padBytes, at + 22); at += size; }
  let central = centralStart + 46 + ".onden/manifest.json".length;
  names.forEach((name, i) => {
    patched.writeUInt32LE(zerosCrc, central + 16); patched.writeUInt32LE(1 + padBytes, central + 20); patched.writeUInt32LE(1 + padBytes, central + 24);
    patched.writeUInt32LE(manifestLocal + localSizes.slice(0, i).reduce((a, b) => a + b, 0) + padBytes * i, central + 42);
    central += 46 + Buffer.byteLength(name);
  });
  patched.writeUInt32LE(centralStart + padBytes * videos, patched.length - 22 + 16);
  async function* parts() {
    let from = 0;
    at = manifestLocal;
    for (const size of localSizes) {
      yield patched.subarray(from, at + size);
      for (let left = padBytes; left > 0; left -= zeros.length) { onChunk(); yield left >= zeros.length ? zeros : zeros.subarray(0, left); }
      from = at + size; at += size;
    }
    yield patched.subarray(from);
  }
  return { body: Readable.from(parts()), bytes: patched.length + padBytes * videos };
}

afterEach(() => { delete process.env.ONDEN_MAX_BACKUP_MB; });

describe("backup upload cap", () => {
  it("restores a backup past the old 1 GB cap by streaming it to disk, not into memory", async () => {
    let peak = 0;
    const before = process.memoryUsage().rss;
    const { body, bytes } = paddedBackup(3, 400 * MB, () => { peak = Math.max(peak, process.memoryUsage().rss); });
    expect(bytes).toBeGreaterThan(OLD_CAP_BYTES);
    const staged = await stageBackupUpload("a-person", body, bytes);
    try {
      expect(staged.bytes).toBe(bytes);
      expect(staged.manifest.format).toBe("onden-backup");
      expect(peak - before).toBeLessThan(400 * MB); // a buffered body would have grown by more than a gigabyte
    } finally { await discardUpload(staged.uploadId); }
    expect(leftovers()).toEqual([]);
  }, 120_000);

  it("states the cap: 16 GB, or ONDEN_MAX_BACKUP_MB; nginx and the page follow the same default", () => {
    expect(DEFAULT_MAX_BACKUP_REQUEST_BYTES).toBe(16 * 1024 * MB);
    expect(maxBackupUploadBytes()).toBe(DEFAULT_MAX_BACKUP_REQUEST_BYTES);
    process.env.ONDEN_MAX_BACKUP_MB = "32768";
    expect(maxBackupUploadBytes()).toBe(32 * 1024 * MB);
    expect(maxUncompressedBytes()).toBe(64 * 1024 * MB);
    process.env.ONDEN_MAX_BACKUP_MB = "not a number";
    expect(maxBackupUploadBytes()).toBe(DEFAULT_MAX_BACKUP_REQUEST_BYTES);
  });

  it("refuses an upload over the configured cap, by its stated length and by what arrives", async () => {
    process.env.ONDEN_MAX_BACKUP_MB = "5";
    await expect(stageBackupUpload("a-person", Readable.from([Buffer.alloc(1)]), 6 * MB)).rejects.toMatchObject({ code: "backup_too_large", status: 413 });
    await expect(stageBackupUpload("a-person", Readable.from([Buffer.alloc(6 * MB)]), null)).rejects.toMatchObject({ code: "backup_too_large", status: 413 });
    expect(leftovers()).toEqual([]);
  });

  it("refuses, before writing, a file the disk has no room for", async () => {
    const declared = 2 * 1024 * MB;
    const free = async () => declared + FREE_SPACE_MARGIN_BYTES - 1;
    await expect(stageBackupUpload("a-person", Readable.from([Buffer.alloc(1)]), declared, { freeBytes: free }))
      .rejects.toMatchObject({ code: "backup_no_room", status: 507 });
    expect(leftovers()).toEqual([]);
    // One byte more room and it is accepted past this check (and then judged as a file: this one is not a zip).
    await expect(stageBackupUpload("a-person", Readable.from([Buffer.alloc(1)]), declared, { freeBytes: async () => declared + FREE_SPACE_MARGIN_BYTES }))
      .rejects.toMatchObject({ code: "not_zip" });
  });
});

describe("an uploaded backup waiting to be restored", () => {
  const HOUR = 60 * 60 * 1000;
  const zip = rawZip([{ name: ".onden/manifest.json", data: manifest }]);
  const stage = async (actor: string) => (await stageBackupUpload(actor, Readable.from([zip]), zip.length)).uploadId;
  /** What `actor` gets for `uploadId`: "open", or "gone". Both ways of asking must agree. */
  const seen = async (actor: string, uploadId: string) => {
    const opened = await openBackupUpload(actor, uploadId).then((reader) => { reader.close(); return true; }, (error) => {
      if (!(error instanceof BackupUploadNotFound)) throw error;
      return false;
    });
    expect(await uploadAvailable(actor, uploadId)).toBe(opened);
    return opened ? "open" : "gone";
  };
  const later = async <T>(ms: number, use: () => Promise<T>) => {
    const real = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ms);
    try { return await use(); } finally { clock.mockRestore(); }
  };
  const person = () => `person-${randomUUID()}`;

  it("states its manifest and size, and belongs to the person who sent it", async () => {
    const actor = person();
    const staged = await stageBackupUpload(actor, Readable.from([zip]), null);
    expect(staged).toMatchObject({ bytes: zip.length, manifest: { format: "onden-backup", version: 1 } });
    expect(await seen(actor, staged.uploadId)).toBe("open");
    expect(await seen(person(), staged.uploadId)).toBe("gone");
    await discardUpload(staged.uploadId);
    await discardUpload(staged.uploadId); // already gone: nothing to do
    expect(await seen(actor, staged.uploadId)).toBe("gone");
    expect(readdirSync(uploadFolder).filter((n) => n.startsWith(staged.uploadId))).toEqual([]);
  });

  it("an id that is not one is unknown, and discarding it touches nothing", async () => {
    const actor = person();
    const id = await stage(actor);
    for (const bad of ["", "nope", `../backup-uploads/${id}`, `${id}x`]) {
      expect(await seen(actor, bad)).toBe("gone");
      await discardUpload(bad);
    }
    expect(await seen(actor, id)).toBe("open");
    await discardUpload(id);
  });

  it("is kept six hours", async () => {
    const actor = person();
    const id = await stage(actor);
    expect(await later(6 * HOUR - 60_000, () => seen(actor, id))).toBe("open");
    expect(await later(6 * HOUR + 60_000, () => seen(actor, id))).toBe("gone");
    await discardUpload(id);
  });

  it("is replaced by the same person's next one and left alone by another's, unless a restore is reading it", async () => {
    const actor = person(), other = person();
    const [first, theirs] = [await stage(actor), await stage(other)];
    const second = await stage(actor);
    expect([await seen(actor, first), await seen(other, theirs), await seen(actor, second)]).toEqual(["gone", "open", "open"]);
    holdUpload(second);
    expect(uploadHeld(second)).toBe(true);
    const third = await stage(actor);
    expect([await seen(actor, second), await seen(actor, third)]).toEqual(["open", "open"]);
    releaseUpload(second);
    expect(uploadHeld(second)).toBe(false);
    const fourth = await stage(actor);
    expect([await seen(actor, second), await seen(actor, third), await seen(actor, fourth)]).toEqual(["gone", "gone", "open"]);
    for (const id of [theirs, fourth]) await discardUpload(id);
  });

  it("an expired one goes with anyone's next upload, and at boot; a half-written body goes at boot or once it is old", async () => {
    const actor = person(), other = person();
    mkdirSync(uploadFolder, { recursive: true });
    const half = (ageMs: number) => {
      const path = join(uploadFolder, `${randomUUID()}.zip.part`);
      writeFileSync(path, "cut off");
      const at = new Date(Date.now() - ageMs);
      utimesSync(path, at, at);
      return path;
    };
    const [fresh, old] = [half(0), half(7 * HOUR)];
    await discardUpload(await stage(person()));
    expect([existsSync(fresh), existsSync(old)]).toEqual([true, false]);
    const expired = await stage(actor);
    await later(7 * HOUR, async () => discardUpload(await stage(other)));
    expect(readdirSync(uploadFolder).filter((n) => n.startsWith(expired))).toEqual([]);

    // Made after every sweep above (the later clock would have taken an older one): no upload is running at boot, so a
    // half-written body goes however new it is, and an upload still waiting for its restore stays.
    const waiter = person();
    const waiting = await stage(waiter);
    const unfinished = half(0);
    await sweepUploadsAtBoot();
    expect(existsSync(unfinished)).toBe(false);
    expect(await seen(waiter, waiting)).toBe("open");
    await discardUpload(waiting);
    const [kept, stale] = [await stage(person()), await stage(person())];
    holdUpload(stale);
    await later(7 * HOUR, sweepUploadsAtBoot);
    releaseUpload(stale);
    expect(readdirSync(uploadFolder).filter((n) => n.startsWith(kept))).toEqual([]);
    expect(readdirSync(uploadFolder).filter((n) => n.startsWith(stale)).sort()).toEqual([`${stale}.json`, `${stale}.zip`]);
    await discardUpload(stale);
  });

  it("takes a file of exactly the cap", async () => {
    const actor = person();
    const staged = await stageBackupUpload(actor, Readable.from([zip]), zip.length, { maxBytes: zip.length });
    expect(staged.bytes).toBe(zip.length);
    await discardUpload(staged.uploadId);
  });

  it("is refused for want of room when the real disk has none, or fills up while it is written", async () => {
    const huge = Number.MAX_SAFE_INTEGER;
    await expect(stageBackupUpload(person(), Readable.from([zip]), huge - FREE_SPACE_MARGIN_BYTES, { maxBytes: huge }))
      .rejects.toMatchObject({ code: "backup_no_room", status: 507 });
    const full = new Readable({ read() { this.destroy(Object.assign(new Error("disk full"), { code: "ENOSPC" })); } });
    await expect(stageBackupUpload(person(), full, null)).rejects.toMatchObject({ code: "backup_no_room", status: 507 });
    const broken = new Readable({ read() { this.destroy(new Error("the connection dropped")); } });
    await expect(stageBackupUpload(person(), broken, null)).rejects.toThrow("the connection dropped");
    expect(leftovers()).toEqual([]);
  });

  it("boot does not fail on a server that never had an upload", async () => {
    // Moved aside, not removed: what else waits in the folder is not this test's.
    const aside = `${uploadFolder}-aside-${randomUUID()}`;
    mkdirSync(uploadFolder, { recursive: true });
    renameSync(uploadFolder, aside);
    try { await expect(sweepUploadsAtBoot()).resolves.toBeUndefined(); }
    finally { renameSync(aside, uploadFolder); }
  });
});
