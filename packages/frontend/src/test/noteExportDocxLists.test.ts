// @vitest-environment jsdom
// (happy-dom does not read XML namespaces.)
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { noteExportDocx } from "../lib/noteExportDocx";

// Reads the unzipped file the way Word does: a paragraph's number comes from its w:numPr,
// through numbering.xml (w:num → w:abstractNum → w:lvl, and the w:num's own start override).
type Para = { text: string; number: { list: string; level: number; format: string; start: number } | null; indent: number };

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const all = (el: Element | Document, name: string) => Array.from(el.getElementsByTagNameNS(W, name));
const val = (el: Element | undefined, name = "val") => el?.getAttributeNS(W, name) ?? "";

async function paragraphs(markdown: string): Promise<Para[]> {
  const blob = await noteExportDocx({ id: "n", title: "t", markdown }, { loadMedia: async () => null });
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const xml = async (path: string) => new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml");
  const numbering = await xml("word/numbering.xml");
  const lookup = (numId: string, level: number) => {
    const num = all(numbering, "num").find((n) => val(n, "numId") === numId)!;
    const abstractId = val(all(num, "abstractNumId")[0]);
    const abstract = all(numbering, "abstractNum").find((n) => val(n, "abstractNumId") === abstractId)!;
    const lvl = all(abstract, "lvl").find((n) => val(n, "ilvl") === String(level))!;
    const override = all(num, "lvlOverride").find((n) => val(n, "ilvl") === String(level));
    const start = override ? val(all(override, "startOverride")[0]) : val(all(lvl, "start")[0]);
    return { list: numId, level, format: val(all(lvl, "numFmt")[0]), start: Number(start) };
  };
  return all(await xml("word/document.xml"), "p").map((p) => {
    const numPr = all(p, "numPr")[0];
    return {
      // only <w:br/> is a new line; a newline written inside <w:t> is just a space to Word
      text: Array.from(p.getElementsByTagNameNS(W, "*")).map((n) => (n.localName === "t" ? n.textContent!.replace(/\r?\n/g, " ") : n.localName === "br" ? "\n" : "")).join(""),
      number: numPr ? lookup(val(all(numPr, "numId")[0]), Number(val(all(numPr, "ilvl")[0]))) : null,
      indent: Number(val(all(p, "ind")[0], "left")),
    };
  }).slice(1); // the title
}

describe("noteExportDocx: ordered lists", () => {
  it("starts where the note starts", async () => {
    const [three, four] = await paragraphs("3. 三\n4. 四\n");
    expect(three!.number).toMatchObject({ format: "decimal", start: 3 });
    expect(four!.number).toEqual(three!.number);
  });

  it("keeps counting after a block between two steps", async () => {
    const out = await paragraphs("1. 甲\n\n```\ncode\n```\n\n2. 乙\n\n中間\n\n3. 丙\n\n   5. 內層\n");
    expect(out.filter((p) => p.number).map((p) => [p.text, p.number!.level, p.number!.start])).toEqual([["甲", 0, 1], ["乙", 0, 2], ["丙", 0, 3], ["內層", 1, 5]]);
  });
});

describe("noteExportDocx: an item's second paragraph", () => {
  it("is not a new item, and sits under the item's text", async () => {
    const out = await paragraphs("1. 甲\n\n   補充\n\n   ```\n   code\n   ```\n2. 乙\n   - [ ] 待辦\n\n     待辦補充\n");
    expect(out.map((p) => [p.text, p.number ? p.number.level : null, p.indent || null])).toEqual([
      ["甲", 0, null], ["補充", null, 360], ["code", null, 360], ["乙", 0, null], ["☐ 待辦", 1, null], ["待辦補充", null, 720],
    ]);
    expect(out[3]!.number!.list).toBe(out[0]!.number!.list); // 乙 is the second number of 甲's list
  });
});

describe("noteExportDocx: a new line inside a paragraph", () => {
  it("stays a new line, as the page draws it", async () => {
    const out = await paragraphs("第一行\n第二行\r\n**第三行\n第四行**\n\n- 項目\n  續行\n\n> 引文\n> 下一行\n");
    expect(out.map((p) => p.text)).toEqual(["第一行\n第二行\n第三行\n第四行", "項目\n續行", "引文\n下一行"]);
  });

  it("splits a callout into its title and body at the first new line", async () => {
    const out = await paragraphs("> [!note] 標題 **粗** 尾\n> 內文一\n> 內文二\n\n> [!tip]\n> 只有內文\n");
    expect(out.map((p) => p.text).filter(Boolean)).toEqual(["標題 粗 尾", "內文一\n內文二", "Tip", "只有內文"]);
  });
});
