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

  it("names the note when the damaged file is its Markdown copy, whose name is the note's title", async () => {
    const body = refusal({ error: "entry_damaged", entry: ".trash/讀書/筆記 一.md", part: "markdown" });
    await ensureSentenceWording(body);
    const message = new ApiError(400, body).message;
    expect(message).toContain("the note “筆記 一”");
    expect(message).not.toContain(".trash");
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
