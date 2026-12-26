// Two writers who work in different parts of one note: what they get is exactly both changes, byte for byte. Blocks of every kind (paragraph, list
// item, heading, quote, table, code), blank lines of any number, a note with or without a final line break. Both merges are asked: the line merge
// (services/eventLog mergeBody) and the paragraph merge (services/noteMerge composeParagraphs). The expected text is built from the same blocks,
// not from either merge. Replay a red run with the printed PROPS_SEED.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeBody } from "../../services/eventLog/index.js";
import { composeParagraphs } from "../../services/noteMerge/compose.js";
import { check } from "../helpers/propsConfig.js";

type Block = { kind: "text" | "list" | "heading" | "quote" | "table" | "code"; n: string; gap: number };
const show = (b: Block): string => ({
  text: `第${b.n}段的內容\n接著的第二行${b.n}`,
  list: `- 清單項目${b.n}`,
  heading: `## 標題${b.n}`,
  quote: `> 引言${b.n}\n> 引言的下一行${b.n}`,
  table: `| 欄${b.n} | 值 |\n| --- | --- |\n| 列${b.n} | ${b.n} |`,
  code: `\`\`\`\nlet v${b.n} = 1;\n\nreturn v${b.n};\n\`\`\``,
})[b.kind];
const render = (blocks: readonly Block[], end: string, lead = "") =>
  lead + blocks.map((b, i) => show(b) + (i < blocks.length - 1 ? "\n".repeat(b.gap + 1) : end)).join("");

const kind = fc.constantFrom<Block["kind"]>("text", "list", "heading", "quote", "table", "code");
type Change = { at: number; what: "edit" | "remove" | "add" | "space"; kind: Block["kind"]; gap: number };
const change = fc.record<Change>({ at: fc.nat(), what: fc.constantFrom("edit", "remove", "add", "space"), kind, gap: fc.integer({ min: 1, max: 2 }) });
const part = fc.array(fc.record({ kind, gap: fc.integer({ min: 1, max: 2 }) }), { minLength: 2, maxLength: 4 });

/** `blocks` as one writer leaves them: one change, inside this writer's own part. */
function changed(blocks: Block[], c: Change, who: string): Block[] {
  const at = c.at % blocks.length;
  const out = [...blocks];
  if (c.what === "remove") out.splice(at, 1);
  else if (c.what === "edit") out[at] = { ...out[at]!, n: `${out[at]!.n}${who}改` };
  // one more (or one less) blank line after a block that is not the note's last
  else if (c.what === "space") out[at] = { ...out[at]!, gap: 3 - out[at]!.gap };
  else out.splice(at + 1, 0, { kind: c.kind, n: `${who}新`, gap: c.gap });
  return out;
}

describe("two writers in different parts of a note", () => {
  it("get both changes and nothing else, whichever of them saved first", () => {
    const [ending, leading] = [fc.constantFrom("", "\n"), fc.constantFrom("", "\n\n")];
    check(fc.property(part, part, change, change, ending, ending, leading, leading, (first, second, a, b, end, newEnd, lead, newLead) => {
      const number = (blocks: typeof first, from: number): Block[] => blocks.map((x, i) => ({ ...x, n: String(from + i) }));
      // a heading between the two parts that neither touches: what one does cannot be read as touching the other's
      const [left, right] = [number(first, 1), number(second, 11)];
      const between: Block[] = [{ kind: "text", n: "中一", gap: 1 }, { kind: "heading", n: "中二", gap: 1 }, { kind: "text", n: "中三", gap: 1 }];
      const [mine, theirs] = [changed(left, a, "甲"), changed(right, b, "乙")];
      // the first writer also owns the blank lines at the top of the note, the second the line break at its end
      const base = render([...left, ...between, ...right], end, lead);
      const sent = render([...mine, ...between, ...right], end, newLead);
      const held = render([...left, ...between, ...theirs], newEnd, lead);
      const both = render([...mine, ...between, ...theirs], newEnd, newLead);
      for (const [x, y] of [[sent, held], [held, sent]] as const) {
        expect(mergeBody(base, x, y)).toEqual({ merged: both, clean: true, conflicts: [] });
        const paragraphs = composeParagraphs(base, [{ writer: { origin: "a", seq: 1 }, text: x }, { writer: { origin: "b", seq: 1 }, text: y }]);
        expect(paragraphs).toEqual({ merged: both, clean: true, conflicts: [] });
      }
    }));
  }, 120_000);
});

const para = (i: number) => `第${i}段開頭的話，第${i}段中間的話，第${i}段收尾的話。`;
const note = (paragraphs: readonly string[]) => `${paragraphs.join("\n\n")}\n`;
const paragraphsOf = (text: string) => text.split("\n\n").map((p) => p.trim()).filter(Boolean);
const by = (a: string, b: string) => [{ writer: { origin: "a", seq: 1 }, text: a }, { writer: { origin: "b", seq: 1 }, text: b }];

describe("two writers on one paragraph", () => {
  // what the inbox does with a conflict (frontend lib/bodyConflict.ts): find the shown text between its neighbours, put the other in its place
  it("the text left out can be put back where the shown one stands, at the top, the middle or the end of the note", () => {
    const one = fc.constantFrom("edit", "remove");
    check(fc.property(fc.integer({ min: 2, max: 5 }), fc.nat(), one, one, (n, k, a, b) => {
      fc.pre(a === "edit" || b === "edit");
      const base = Array.from({ length: n }, (_, i) => para(i));
      const at = k % n;
      const after = (what: string, who: string) => note(what === "remove" ? base.filter((_, i) => i !== at) : base.map((p, i) => (i === at ? p.replace("中間的話", `${who}改寫的話`) : p)));
      const [x, y] = [after(a, "甲"), after(b, "乙")];
      for (const merge of [mergeBody(note(base), x, y), composeParagraphs(note(base), by(x, y))!]) {
        expect(merge.clean).toBe(false);
        expect(paragraphsOf(merge.merged)).toEqual(paragraphsOf(x));
        expect(merge.conflicts).toHaveLength(1);
        const { before, incoming, current, after: next } = merge.conflicts[0]!;
        const found = merge.merged.indexOf(before + incoming + next);
        expect(found).toBeGreaterThanOrEqual(0);
        const from = found + before.length;
        expect(paragraphsOf(merge.merged.slice(0, from) + current + merge.merged.slice(from + incoming.length))).toEqual(paragraphsOf(y));
      }
    }));
  }, 120_000);

  it("a sentence one writer moved to another paragraph: asked when the other edited either end, merged when they edited elsewhere, never gone without being asked", () => {
    // every choice of where it was, where it went and which paragraph the other edited
    const six = [0, 1, 2, 3, 4, 5];
    for (const from of six) for (const to of six.filter((i) => i !== from)) for (const edited of six) {
      const base = Array.from({ length: 6 }, (_, i) => para(i));
      const sentence = `第${from}段中間的話，`;
      const moved = base.map((p, i) => (i === from ? p.replace(sentence, "") : i === to ? `${p}${sentence}` : p));
      const other = base.map((p, i) => (i === edited ? p.replace("開頭的話", "開頭改過的話") : p));
      for (const [x, y] of [[note(moved), note(other)], [note(other), note(moved)]] as const) {
        const merge = composeParagraphs(note(base), by(x, y))!;
        expect(merge.clean).toBe(edited !== from && edited !== to);
        // asked: it may stand twice or only in the version left out, never in neither
        expect(merge.merged.includes(sentence) || merge.conflicts.some((c) => c.current.includes(sentence))).toBe(true);
        if (merge.clean) expect(merge.merged.split(sentence)).toHaveLength(2);
        if (merge.clean) expect(merge.merged).toBe(note(moved.map((p, i) => (i === edited ? p.replace("開頭的話", "開頭改過的話") : p))));
      }
    }
  });

  it("both add the same paragraph at one point, one of them twice: it stands as often as the one who added most wrote it", () => {
    const base = ["前一段", "後一段"];
    const added = (n: number, tail: string[] = []) => note([base[0]!, ...Array<string>(n).fill("大家都要帶的東西"), ...tail, base[1]!]);
    for (const [x, y] of [[added(2), added(1, ["只有乙寫的"])], [added(1, ["只有乙寫的"]), added(2)]] as const) {
      const merge = composeParagraphs(note(base), by(x, y))!;
      expect(paragraphsOf(merge.merged).filter((p) => p === "大家都要帶的東西")).toHaveLength(2);
      expect(paragraphsOf(merge.merged)).toContain("只有乙寫的");
    }
  });

  it("three writers, two of whom wrote the same: one question, not two", () => {
    const base = ["前一段", para(1), "後一段"];
    const say = (who: string) => note([base[0]!, `${para(1)}${who}`, base[2]!]);
    const merge = composeParagraphs(note(base), [say("甲的版本"), say("乙的版本"), `${say("乙的版本")}\n丙另外加的\n`].map((text, i) => ({ writer: { origin: "abc"[i]!, seq: 1 }, text })))!;
    expect(merge.clean).toBe(false);
    expect(merge.conflicts.map((c) => c.current.trim())).toEqual([`${para(1)}乙的版本`]);
  });
});
