import { describe, expect, it } from "vitest";
import { readQuestionFile } from "../components/infoAi/questionFile";

describe("a text file for a question", () => {
  it("is cut into pages at line ends, with nothing lost", async () => {
    const text = Array.from({ length: 900 }, (_, i) => `第 ${i} 行的內容`).join("\n");
    const pagesOf = async (words: string) => (await readQuestionFile(new File([words], "a.txt")))!.pages;
    const pages = await pagesOf(text);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join("")).toBe(text);
    for (const page of pages.slice(0, -1)) expect(page.endsWith("\n")).toBe(true);
    const oneLine = "字".repeat(13_000);
    expect((await pagesOf(oneLine)).join("")).toBe(oneLine);
  });

  it("reads Big5 and UTF-16 as well as UTF-8, and nothing that is not text", async () => {
    const read = async (bytes: number[]) => (await readQuestionFile(new File([new Uint8Array(bytes)], "a.txt")))?.pages[0];
    expect(await read([0xa4, 0xa4, 0xa4, 0xe5])).toBe("中文");
    expect(await read([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65])).toBe("中文");
    expect(await read([...new TextEncoder().encode("中文")])).toBe("中文");
    expect(await read([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1])).toBeUndefined();
    expect(await read([])).toBeUndefined();
  });
});
