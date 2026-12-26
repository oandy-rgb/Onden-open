// What a layout does not put on the slide must be answered, not dropped: the screen, the speaker notes and the PPTX ask.
import { describe, expect, it } from "vitest";
import { arrangeSlide, layoutForAll } from "./arrange";
import { pagesOf, LAYOUT_IDS } from "./pages";

const page = (md: string) => pagesOf(md)[0]!;
const list = (n: number) => Array.from({ length: n }, (_, i) => `- point ${i + 1}`).join("\n");
const left = (md: string, layout: (typeof LAYOUT_IDS)[number]) => arrangeSlide(layout, page(md).parts).left.map((l) => l.text || l.kind);

describe("what a layout leaves off", () => {
  it("cards, numbers and steps say which items are past their count", () => {
    expect(left(`## T\n\n${list(5)}`, "three")).toEqual(["point 4", "point 5"]);
    expect(left(`## T\n\n${list(4)}`, "stat")).toEqual(["point 4"]);
    expect(left(`## T\n\n${list(8)}`, "timeline")).toEqual(["point 7", "point 8"]);
  });
  it("cards say the blocks that are not items", () => {
    expect(left(`## T\n\n${list(2)}\n\n> a quote\n\n\`\`\`\nx\n\`\`\``, "three")).toEqual(["a quote", "x"]);
  });
  it("cover and section say the whole body", () => {
    expect(left(`## T\n\n${list(2)}`, "section")).toHaveLength(1);
    expect(left(`## T\n\n${list(2)}`, "cover")).toHaveLength(1);
  });
  it("a full picture says the text and the second picture", () => {
    expect(left("## T\n\n![a](a.png)\n\n![b](b.png)\n\n- x", "fullImage")).toEqual(["b", "x"]);
  });
  it("a layout with no place for the line under the title says it", () => {
    expect(left("## T\n\nOne line under it.", "compare")).toEqual(["One line under it."]);
  });
  it("bullets and paragraphs take everything", () => {
    for (const layout of ["bullets", "text"] as const) expect(left(`## T\n\n${list(20)}\n\n> q\n\n![a](a.png)`, layout)).toEqual([]);
  });
  it("offers a layout that takes everything", () => {
    const p = page(`## T\n\n${list(5)}`);
    const other = layoutForAll("three", p);
    expect(other).not.toBeNull();
    expect(arrangeSlide(other!, p.parts).left).toEqual([]);
    expect(layoutForAll("bullets", p)).toBeNull();
  });
});

describe("what is left off, whole", () => {
  it("a fenced block without its fences, an embed by its name", () => {
    expect(arrangeSlide("section", page("## T\n\n~~~js\na\nb\n~~~\n\n![[Other note]]").parts).left.map((l) => l.text)).toEqual(["a\nb", "Other note"]);
  });
});
