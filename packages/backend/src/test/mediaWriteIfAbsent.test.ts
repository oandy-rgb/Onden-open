// Two server processes share one attachment folder (old and new running side by side during an upgrade, or a restore
// writing at the same time): each has its own module state, so only the file system can decide which of them stored a
// name. The two "processes" here are two separately loaded copies of the modules.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it, vi } from "vitest";
import { MEDIA_DIR } from "../services/mediaStore.js";

const made: string[] = [];
const freshName = (ext: string) => { const name = `${randomBytes(16).toString("hex")}.${ext}`; made.push(name); return name; };
mkdirSync(MEDIA_DIR, { recursive: true });
afterAll(() => { for (const name of made) rmSync(join(MEDIA_DIR, name), { force: true }); });

async function process_(): Promise<typeof import("../services/workspaceMedia.js")> {
  vi.resetModules();
  return import("../services/workspaceMedia.js");
}

describe("one attachment folder, two processes", () => {
  it("copies of one name with different bytes arriving together: one is stored, the other differs and replaces nothing", async () => {
    const one = await process_();
    const two = await process_();
    expect(one).not.toBe(two);
    for (let round = 0; round < 20; round++) {
      const name = freshName("png");
      const answers = await Promise.all([one.keepIfAbsent(name, Buffer.from("first")), two.keepIfAbsent(name, Buffer.from("second"))]);
      expect([...answers].sort()).toEqual(["differs", "stored"]);
      expect(readFileSync(join(MEDIA_DIR, name), "utf8")).toBe(answers[0] === "stored" ? "first" : "second");
    }
    expect(readdirSync(MEDIA_DIR).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("a restore that loses the race answers exists, so it neither replaces the file nor removes it when it rolls back", async () => {
    vi.resetModules();
    const { restoreMediaFile } = await import("../services/media.js");
    const { mediaFiles } = await import("../services/mediaFiles.js");
    const name = freshName("pdf");
    const bytes = Buffer.from("%PDF-restore");
    // The other process stores the name while this restore is still reading its source.
    async function* late() { writeFileSync(join(MEDIA_DIR, name), "%PDF-theirs"); yield bytes; }
    expect(await restoreMediaFile(name, { stream: Readable.from(late()), size: bytes.length })).toEqual({ kind: "exists" });
    expect((await mediaFiles().read(name))!.toString()).toBe("%PDF-theirs");
  });
});

describe("a name that is taken but holds no file", () => {
  it.each([
    ["a symbolic link to a file that is not there", (path: string) => symlinkSync(`${path}.missing`, path)],
    ["a folder", (path: string) => mkdirSync(path)],
  ])("%s: copying to it gives up with an error instead of writing for ever", async (_what, occupy) => {
    vi.resetModules();
    const { keepIfAbsent } = await import("../services/workspaceMedia.js");
    const { mediaFiles } = await import("../services/mediaFiles.js");
    const name = freshName("png");
    const path = join(MEDIA_DIR, name);
    occupy(path);
    const files = mediaFiles();
    const write = files.writeIfAbsent.bind(files);
    let tries = 0;
    // The disk really answers; the cap only stops this test if keepIfAbsent has no limit of its own.
    vi.spyOn(files, "writeIfAbsent").mockImplementation(async (...args) => {
      if (++tries > 50) throw new Error("still writing after 50 tries");
      return write(...args);
    });
    await expect(keepIfAbsent(name, Buffer.from("bytes"))).rejects.toThrow(`could not store ${name}`);
    expect(tries).toBeLessThan(10);
    rmSync(path, { recursive: true, force: true });
  });
});
