import { describe, expect, it } from "vitest";
import { openingEarlyText, openingReadOnlyText, startingRetryLabel, startingStalledText, startingText } from "../browserApp/startingText";

describe("the opening screen's words", () => {
  it("says it is opening when there is nothing to restore", () => {
    expect(startingText(null, "zh-TW")).toBe("正在開啟 Onden 試用版…");
    expect(startingText({ done: 0, total: 0 }, "en-US")).toBe("Opening Onden…");
  });
  it("says what it is doing and how far when it restores changes that were not saved in a copy", () => {
    expect(startingText({ done: 12, total: 85 }, "zh-TW")).toBe("正在恢復上次關閉前還沒存好的修改（12 / 85）…");
    expect(startingText({ done: 12, total: 85 }, "en")).toBe("Restoring changes you made before the last close (12 of 85)…");
  });
  it("names the step it is on, and says when it stopped moving", () => {
    expect(startingText(null, "zh-TW", "reading-copy")).toBe("正在讀取這個瀏覽器裡存的資料…");
    expect(startingText(null, "en", "starting-database")).toBe("Starting the database…");
    expect(startingText({ done: 1, total: 4 }, "zh-TW", "upgrading")).toContain("1 / 4"); // a backlog being re-run outranks the step
    expect(startingStalledText("zh-TW")).toContain("重試");
    expect(startingRetryLabel("en")).toBe("Retry");
    expect(openingEarlyText("zh-TW")).toContain("正在開啟");
  });
  it("says, when someone tries to edit before it is open, that editing comes in a moment", () => {
    expect(openingReadOnlyText("zh-TW")).toBe("還在開啟，等一下就能改。");
    expect(openingReadOnlyText("en")).toBe("Still opening. You can edit in a moment.");
  });
});
