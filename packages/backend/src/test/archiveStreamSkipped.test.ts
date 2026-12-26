// A stored file gone since the caller looked (it vanished after the existence check) is left out of the zip, and the
// entries after it still go in: pacedArchive must not stall or fail on it.
import { describe, expect, it } from "vitest";
import { pacedArchive } from "../services/archiveStream.js";
import { zipEntries } from "./helpers/zipEntries.js";

describe("pacedArchive with unreadable files", () => {
  it("leaves out missing media files and keeps accepting entries", async () => {
    const zip = pacedArchive({ sha256: false });
    const chunks: Buffer[] = [];
    const reading = (async () => { for await (const chunk of zip.archive) chunks.push(chunk as Buffer); })();
    const gone = "00000000000000000000000000000000.png";
    for (let i = 0; i < 20; i++) await zip.addMedia(`${gone}-${i}`, `attachments/${i}`);
    await zip.addText("note.md", "still here");
    await zip.finish();
    await reading;
    const entries = zipEntries(Buffer.concat(chunks));
    expect([...entries.keys()]).toEqual(["note.md"]);
    expect(entries.get("note.md")!.toString("utf8")).toBe("still here");
  });
});
