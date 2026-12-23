// A damaged backup is refused in words that name the part (lib/serverSentences.ts backupPartMessage, through ApiError).

import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../lib/api";
import { setLocalePref } from "../lib/i18n";
import { ensureSentenceWording } from "../lib/serverErrors";

afterEach(() => setLocalePref("en"));

const refusal = (body: object) => JSON.stringify(body);

describe("a damaged backup is refused naming the part", () => {
  it("says which kind of part, never its id or path, and that nothing was restored", async () => {
    const body = refusal({ error: "entry_damaged", entry: "attachments/0123.png", part: "attachment" });
    await ensureSentenceWording(body);
    const message = new ApiError(400, body).message;
    expect(message).toContain("an attached file");
    expect(message).not.toMatch(/0123|attachments\//);
    expect(message).toContain("Nothing was restored");
  });

  it("a part the backup lists but lacks is told apart from a damaged one", async () => {
    const body = refusal({ error: "entry_missing", entry: ".onden/notes/x.json", part: "note" });
    await ensureSentenceWording(body);
    expect(new ApiError(400, body).message).toMatch(/missing a note's data/);
  });

  it.each([
    ["an id-suffixed file name", ".trash/筆記-1a2b3c4d.md"],
    ["a file named by the whole id", "0f8fad5b-d9cb-469f-a165-70867728950e.md"],
  ])("a damaged Markdown copy with %s: no id, or part of one, is shown", async (_what, entry) => {
    const body = refusal({ error: "entry_damaged", entry, part: "markdown" });
    await ensureSentenceWording(body);
    const message = new ApiError(400, body).message;
    expect(message).toContain("a note's Markdown copy");
    expect(message).not.toMatch(/1a2b|0f8fad5b|\.md|\.trash/);
  });

  it("a restore job's error has only the code: the sentence without a name", async () => {
    const body = refusal({ error: "entry_damaged" });
    await ensureSentenceWording(body);
    expect(new ApiError(400, body).message).toMatch(/damaged/);
  });

  it("is in zh-TW too", async () => {
    setLocalePref("zh-TW");
    const body = refusal({ error: "entry_damaged", entry: ".onden/manifest.json", part: "manifest" });
    await ensureSentenceWording(body);
    expect(new ApiError(400, body).message).toContain("備份的內容清單");
  });
});
