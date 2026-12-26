// services/zip.ts, the backend's one zip writer and reader: what it writes reads back the same (here and in other
// tools), it stays in bounded memory for any size, and it reads backups written before it existed. The refusals are
// in backupFileRules.test.ts. No database.

import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash, randomFillSync, randomUUID } from "node:crypto";
import { createWriteStream, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { isZipClosed, openZip, writeZip, ZipReadError } from "../services/zip.js";
import { openBackup } from "../services/backupFile.js";
import { collectGarbage } from "./helpers/collectGarbage.js";
import { zipEntries } from "./helpers/zipEntries.js";
import { rawZip } from "./helpers/rawZip.js";

const dir = mkdtempSync(join(tmpdir(), "zip-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const MB = 1024 * 1024;
type ZipContent = Parameters<ReturnType<typeof writeZip>["add"]>[1];

/** Write `entries` with writeZip into a file; its path. */
async function written(entries: Array<[string, ZipContent]>): Promise<string> {
  const path = join(dir, `${randomUUID()}.zip`);
  const zip = writeZip({ sha256: false });
  const saving = pipeline(zip.stream, createWriteStream(path));
  for (const [name, content] of entries) await zip.add(name, content);
  await zip.finish();
  await saving;
  return path;
}

async function readAll(path: string): Promise<Map<string, Buffer>> {
  const reader = await openZip(path);
  const out = new Map<string, Buffer>();
  try {
    for (const entry of reader.entries) {
      const chunks: Buffer[] = [];
      for await (const chunk of await reader.openEntry(entry)) chunks.push(chunk as Buffer);
      out.set(entry.name, Buffer.concat(chunks));
    }
  } finally {
    reader.close();
  }
  return out;
}

/** What Python's zipfile (another implementation, as a person's unzip tool would be) reads from `path`. */
function pythonRead(path: string): { names: string[]; sha256: Record<string, string>; bad: string | null } {
  const script = `import zipfile, hashlib, json, sys
z = zipfile.ZipFile(sys.argv[1])
print(json.dumps({"names": z.namelist(), "sha256": {n: hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist()[:50]}, "bad": z.testzip()}))`;
  return JSON.parse(execFileSync("python3", ["-I", "-c", script, path], { encoding: "utf8", maxBuffer: 64 * MB }));
}
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function* chunks(count: number, size: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < count; i++) yield randomFillSync(new Uint8Array(size));
}

describe("writeZip then openZip", () => {
  it("reads back what was written: text, bytes, chunks, empty, non-ASCII names, in order", async () => {
    const random = randomFillSync(Buffer.alloc(3 * MB + 17));
    const parts = [Buffer.from("first "), Buffer.from("second "), Buffer.from("third")];
    const entries: Array<[string, ZipContent]> = [
      [".onden/manifest.json", JSON.stringify({ format: "onden-backup", version: 3 })],
      ["筆記/子筆記 ✓.md", "# 標題\n\n內文。\n"],
      ["attachments/random.bin", random],
      ["streamed.txt", (async function* () { yield* parts; })()],
      ["empty.md", ""],
      ["web.txt", new Blob(["from a web stream"]).stream()],
    ];
    const path = await written(entries);
    const back = await readAll(path);
    expect([...back.keys()]).toEqual(entries.map(([name]) => name));
    expect(back.get("筆記/子筆記 ✓.md")!.toString("utf8")).toBe("# 標題\n\n內文。\n");
    expect(back.get("attachments/random.bin")!.equals(random)).toBe(true);
    expect(back.get("streamed.txt")!.toString()).toBe("first second third");
    expect(back.get("empty.md")!.length).toBe(0);
    expect(back.get("web.txt")!.toString()).toBe("from a web stream");

    // Another reader agrees: the test helper's own parser, and Python's zipfile with its CRC check (testzip).
    const helper = zipEntries(Buffer.from(await import("node:fs/promises").then((fs) => fs.readFile(path))));
    expect([...helper.keys()]).toEqual([...back.keys()]);
    for (const [name, data] of back) expect(helper.get(name)!.equals(data), name).toBe(true);
    const python = pythonRead(path);
    expect(python.bad).toBeNull();
    expect(python.names).toEqual([...back.keys()]);
    for (const [name, data] of back) expect(python.sha256[name], name).toBe(sha256(data));
  });

  it("an unzip tool lists and tests it (Info-ZIP)", async () => {
    const path = await written([["a.md", "a"], ["資料夾/b.md", "b".repeat(10_000)]]);
    const out = execFileSync("unzip", ["-t", path], { encoding: "utf8" });
    expect(out).toMatch(/No errors detected/);
  });

  it("past 65,535 entries it writes the ZIP64 records, and every reader sees them all", async () => {
    const count = 70_000;
    const zip = writeZip({ sha256: false });
    const path = join(dir, "many.zip");
    const saving = pipeline(zip.stream, createWriteStream(path));
    for (let i = 0; i < count; i++) await zip.add(`n/${i}.md`, `${i}`);
    await zip.finish();
    await saving;
    const reader = await openZip(path);
    expect(reader.entries.length).toBe(count);
    const last = reader.entries[count - 1]!;
    const chunks: Buffer[] = [];
    for await (const chunk of await reader.openEntry(last)) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe(String(count - 1));
    reader.close();
    const python = pythonRead(path);
    expect(python.bad).toBeNull();
    expect(python.names.length).toBe(count);
    // openZip refuses more entries than its caller allows before reading any.
    await expect(openZip(path, { maxEntries: count - 1 })).rejects.toMatchObject({ problem: "too_many_entries" });
  }, 120_000);

  it("an entry that is not deflate fails its stream with a ZipReadError", async () => {
    const path = join(dir, "corrupt.zip");
    writeFileSync(path, rawZip([{ name: "a.md", data: "this is not deflate", claimDeflate: true }]));
    const reader = await openZip(path);
    const stream = await reader.openEntry(reader.entries[0]!);
    await expect((async () => { for await (const _ of stream) { /* read */ } })()).rejects.toMatchObject({ problem: "entry_damaged" });
    reader.close();
  });

  it("refuses to read an encrypted entry", async () => {
    const path = join(dir, "encrypted.zip");
    writeFileSync(path, rawZip([{ name: "secret.md", data: "x".repeat(20), encrypted: true, central: (h) => h.writeUInt32LE(8, 24) }]));
    const reader = await openZip(path);
    await expect(reader.openEntry(reader.entries[0]!)).rejects.toBeInstanceOf(ZipReadError);
    reader.close();
  });
});

describe("writeZip waits for its reader", () => {
  it("does not take a large entry faster than the zip is read, and stops when the reader goes away", async () => {
    const zip = writeZip({ sha256: false });
    let done = false;
    const adding = zip.add("big.bin", chunks(64, MB)).then(() => { done = true; }, (error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Nobody reads: the entry is not written past what the stream buffers.
    expect(done).toBe(false);
    expect(zip.stream.readableLength).toBeLessThan(4 * MB);
    zip.stream.destroy();
    const error = await adding;
    expect(isZipClosed(error)).toBe(true);
    await zip.closed;
    await expect(zip.add("after.md", "x")).rejects.toSatisfy(isZipClosed);
  });
});

describe("memory stays bounded whatever the size", () => {
  /** Peak growth of the heap and of buffers while writing then reading one entry of `size` bytes (incompressible).
   *  Every sample follows a full collection: it counts what the code still holds, not garbage waiting for its turn. */
  async function peakGrowth(size: number): Promise<{ write: number; read: number }> {
    collectGarbage();
    const base = () => { collectGarbage(); const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
    const start = base();
    let peak = 0;
    const sample = setInterval(() => { peak = Math.max(peak, base() - start); }, 50);
    try {
      const path = await written([["big.bin", chunks(size / MB, MB)]]);
      const write = peak;
      peak = 0;
      const reader = await openZip(path);
      let total = 0;
      let sampledAt = 0;
      for await (const chunk of await reader.openEntry(reader.entries[0]!)) {
        total += (chunk as Buffer).length;
        if (total - sampledAt >= 2 * MB) { sampledAt = total; peak = Math.max(peak, base() - start); }
      }
      reader.close();
      expect(total).toBe(size);
      rmSync(path);
      return { write, read: peak };
    } finally {
      clearInterval(sample);
    }
  }

  it("200 MB goes through in about the memory 20 MB does", async () => {
    const small = await peakGrowth(20 * MB);
    const large = await peakGrowth(200 * MB);
    // Ten times the data: if memory grew with it, the large run would be ~180 MB above the small one.
    expect(large.write).toBeLessThan(small.write + 24 * MB);
    expect(large.read).toBeLessThan(small.read + 24 * MB);
    expect(large.write).toBeLessThan(48 * MB);
    expect(large.read).toBeLessThan(48 * MB);
  }, 180_000);
});

describe("a backup written before (by archiver)", () => {
  it("opens and reads whole: manifest, notes, history, attachment", async () => {
    const reader = await openBackup(join(import.meta.dirname, "fixtures", "backup", "archiver-v3-history.zip"));
    try {
      expect(reader.manifest).toMatchObject({ format: "onden-backup", version: 3 });
      expect(reader.noteIds.length).toBe(3);
      const titles = (await Promise.all(reader.noteIds.map((id) => reader.readNote(id)))).map((n) => n.title).sort();
      expect(titles).toEqual(["Child note", "Gone", "舊備份 父筆記"]);
      expect(reader.historyNoteIds.size).toBe(3);
      expect(await reader.countHistory()).toMatchObject({ notes: 3 });
      const [mediaId] = [...reader.attachments];
      const { stream, size } = await reader.openAttachment(mediaId!);
      const bytes: Buffer[] = [];
      for await (const chunk of stream) bytes.push(chunk as Buffer);
      expect(Buffer.concat(bytes).length).toBe(size);
      expect(Buffer.concat(bytes).subarray(0, 8).toString()).toBe("%PDF-1.4");
    } finally {
      reader.close();
    }
  });
});
