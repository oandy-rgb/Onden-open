// Two server processes share one attachment folder (old and new running side by side during an upgrade, or a restore
// writing at the same time): each has its own module state, so only the file system can decide which of them stored a
// name. The two "processes" here are two separately loaded copies of the modules.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
    expect(await restoreMediaFile(name, { stream: Readable.from(late()), size: bytes.length })).toBe("exists");
    expect((await mediaFiles().read(name))!.toString()).toBe("%PDF-theirs");
  });
});
