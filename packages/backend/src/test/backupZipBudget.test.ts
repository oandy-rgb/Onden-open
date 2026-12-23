// A backup the app itself wrote must open again, however well its attachments compress (a blank image is
// a few hundred bytes for megabytes); a zip bomb is still stopped by the per-entry caps and the total budget.
// No database: openBackup reads the zip only.

import { afterEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupFileError, openBackup } from "../services/backupFile.js";
import { rawZip } from "./helpers/rawZip.js";

const MB = 1024 * 1024;
const manifest = JSON.stringify({ format: "onden-backup", version: 1, created_at: new Date().toISOString(), counts: {} });
const png = "attachments/0123456789abcdef0123456789abcdef.png";
const dirs: string[] = [];

async function open(entries: Parameters<typeof rawZip>[0]) {
  const dir = await mkdtemp(join(tmpdir(), "onden-zipbudget-"));
  dirs.push(dir);
  const path = join(dir, "full.zip");
  await writeFile(path, rawZip([{ name: ".onden/manifest.json", data: manifest }, ...entries]));
  return openBackup(path);
}

afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

describe("backup zip size budget", () => {
  it("opens a backup whose attachment compresses a thousand-fold (a blank image)", async () => {
    const reader = await open([{ name: png, data: Buffer.alloc(8 * MB), deflate: true }]);
    expect(reader.attachments.has("0123456789abcdef0123456789abcdef.png")).toBe(true);
    await reader.close();
  });

  it("still refuses an attachment that claims more than its type allows", async () => {
    await expect(open([{ name: png, data: Buffer.alloc(1024), deflate: true, declaredSize: 3 * 1024 ** 3 }]))
      .rejects.toMatchObject({ code: "entry_too_large" });
  });

  it("still refuses a sidecar that claims 100 MB", async () => {
    await expect(open([{ name: ".onden/notes/00000000-0000-4000-8000-000000000000.json", data: "{}", deflate: true, declaredSize: 100 * MB }]))
      .rejects.toBeInstanceOf(BackupFileError);
  });

  // These are parsed at the upload: a few hundred KB on disk that inflate to 250 MB of `[{},{},…]` would end the whole server.
  it.each([".onden/manifest.json", ".onden/spaces.json", ".onden/extras.json"])("refuses %s past 64 MB", async (name) => {
    const dir = await mkdtemp(join(tmpdir(), "onden-zipbudget-"));
    dirs.push(dir);
    const path = join(dir, "full.zip");
    const others = name === ".onden/manifest.json" ? [] : [{ name: ".onden/manifest.json", data: manifest }];
    await writeFile(path, rawZip([...others, { name, data: "[]", deflate: true, declaredSize: 65 * MB }]));
    await expect(openBackup(path)).rejects.toMatchObject({ code: "entry_too_large", entry: name });
  });

  const sidecars = (n: number, declared: number, data: () => Buffer | string, deflate: boolean) =>
    Array.from({ length: n }, (_, i) => ({ name: `.onden/notes/00000000-0000-4000-8000-${String(i).padStart(12, "0")}.json`, data: data(), deflate, declaredSize: declared }));

  it("refuses a small archive that would inflate past the floor at over 200 times its size (backup_too_large)", async () => {
    await expect(open(sidecars(10, 60 * MB, () => "{}", true))).rejects.toMatchObject({ code: "backup_too_large" });
  });

  // Each entry declares 60 MB but holds 1 MB: this checks the budget worked out when the archive is opened, not reading it.
  it("does not refuse a large archive by ratio: past the floor but within 200 times its size", async () => {
    const reader = await open(sidecars(10, 60 * MB, () => randomBytes(MB), true));
    reader.close();
  });
});
