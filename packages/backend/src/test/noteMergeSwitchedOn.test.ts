// What the two callers of the paragraph merge (services/noteMerge) get with its switches on, database-free: the save's merge, the view of a note's
// heads, and the shadow comparison's version of both. The integration tests reach these only through Postgres.
import { describe, expect, it, vi } from "vitest";
import { mergeHeads, mergeHeadsByParagraphs, mergeSavedText, mergeSavedTextByParagraphs, notesHistoryMayChange, storedViewsRule } from "../services/noteMerge/index.js";
import type { Unit } from "../spine/stampedMerge/unit.js";
import { sha256Hex } from "../utils.js";
import { mergeBody } from "../services/eventLog/index.js";

vi.mock("../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../services/eventLog/bodyMerge.js")>()), CURRENT_BODY_MERGE_RULE: 5,
}));
vi.mock("../services/noteMerge/switches.js", () => ({ PARAGRAPH_MERGE_RULE: 5, SAVE_MERGES_BY_PARAGRAPH: true }));

const BASE = "買牛奶。\n\n寫作業。\n\n倒垃圾。\n";
const mine = BASE.replace("買牛奶。", "買豆漿。");
const theirs = BASE.replace("買牛奶。", "買咖啡。");
/** A paragraph moved: the paragraph rule without moves does not answer this, the line merge does. */
const moved = "寫作業。\n\n買牛奶。\n\n倒垃圾。\n";

describe("a save's merge with the switch on", () => {
  it("merges by paragraphs: the writer's paragraph is shown and the other is handed back", () => {
    const merge = mergeSavedText(BASE, mine, theirs, { by: "person" });
    expect(merge.merged).toBe(mine);
    expect(merge.clean).toBe(false);
    expect(merge.conflicts.map((c) => c.current.trim())).toEqual(["買咖啡。"]);
    expect(mergeSavedTextByParagraphs(BASE, mine, theirs, undefined)).toEqual({ ...merge, path: "paragraphs" });
  });

  it("keeps what the note held where the caller says so (an undo must not overwrite it)", () => {
    const merge = mergeSavedText(BASE, mine, theirs, { by: "person", keep: "current" });
    expect(merge.merged).toBe(theirs);
    expect(merge.conflicts.map((c) => c.current.trim())).toEqual(["買豆漿。"]);
    expect(mergeSavedText(BASE, mine, theirs, { by: "person", keep: "incoming" }).merged).toBe(mine);
  });

  it("falls back to the lines' answer where paragraphs cannot answer, and for a restore", () => {
    const held = BASE.replace("倒垃圾。", "倒回收。");
    expect(mergeSavedTextByParagraphs(BASE, moved, held, undefined).path).toBe("moved"); // with the moves carried it is answered
    expect(mergeSavedText(BASE, moved, held, { by: "person" })).toEqual(mergeBody(BASE, moved, held));
    expect(mergeSavedText(BASE, moved, held, { by: "person", keep: "current" })).toEqual(mergeBody(BASE, held, moved));
    expect(mergeSavedText(BASE, mine, theirs, { by: "restore" })).toEqual(mergeBody(BASE, mine, theirs));
    // one paragraph of three lines, edited on its first and its last: the lines merge cleanly where paragraphs would ask
    const para = "第一行。\n第二行。\n第三行。\n";
    const [top, bottom] = [para.replace("第一行", "頭一行"), para.replace("第三行", "末一行")];
    expect(mergeSavedTextByParagraphs(para, top, bottom, undefined)).not.toEqual(mergeBody(para, top, bottom));
    expect(mergeSavedText(para, top, bottom, { by: "restore" })).toEqual(mergeBody(para, top, bottom));
  });

  it("a save that changed no text keeps what the note holds", () => {
    expect(mergeSavedText(BASE, BASE, theirs, { by: "person" })).toEqual({ merged: theirs, clean: true, conflicts: [] });
  });
});

type Head = { text: string; wall: number; counter?: number; origin?: string; seq?: number; base?: string | null };
const unit = (...heads: Head[]) => heads.map((h, i) => ({
  value: h.text, deleted: false, stamp: { wall: h.wall, counter: h.counter ?? 0, origin: h.origin ?? `n${i}`, seq: h.seq ?? 1 },
  meta: h.base === null ? {} : { base: sha256Hex(h.base ?? BASE) },
})) as unknown as Unit;
/** The winning head is the first of a unit; the others stand beside it as conflicts. */
const held = async (hash: string) => (hash === sha256Hex(BASE) ? BASE : null);

describe("the view of two heads with the paragraph rule", () => {
  it("is asked again for the stored views and for notes whose history arrives", () => {
    expect(storedViewsRule()).toBe(5);
    expect(notesHistoryMayChange(["甲", "乙"])).toEqual(["甲", "乙"]);
  });

  it("shows both writers' changes to different paragraphs, over the base the heads name", async () => {
    const other = BASE.replace("倒垃圾。", "倒回收。");
    const got = await mergeHeads("note", unit({ text: mine, wall: 2 }, { text: other, wall: 1 }), held);
    expect(got).toEqual({ resolution: { kind: "merged", text: mine.replace("倒垃圾。", "倒回收。") }, base: BASE });
  });

  it.each([["the first head", 2, 1, mine, theirs], ["the second head", 1, 2, theirs, mine]])(
    "shows the newer write of one paragraph and offers the older, %s being newer", async (_name, first, second, shown, left) => {
      const got = await mergeHeads("note", unit({ text: mine, wall: first }, { text: theirs, wall: second }), held);
      expect(got.base).toBe(BASE);
      expect(got.resolution).toMatchObject({ kind: "conflict", text: shown });
      expect((got.resolution as { offered: { value: string }[] }).offered.map((h) => h.value)).toEqual([left]);
    });

  it("a paragraph both added at one point stands in the same order on every device, whichever head came first", async () => {
    const [x, y] = [`${BASE}\n甲加的。\n`, `${BASE}\n乙加的。\n`];
    const a = { text: x, wall: 1, origin: "a" }, b = { text: y, wall: 2, origin: "b" };
    const one = await mergeHeads("note", unit(a, b), held);
    const two = await mergeHeads("note", unit(b, a), held);
    expect(one.resolution.kind).toBe("merged");
    expect(one).toEqual(two);
    for (const line of ["甲加的。", "乙加的。"]) expect((one.resolution as { text: string }).text).toContain(line);
  });

  it("two heads of one text are one version: the text is offered once", async () => {
    const got = await mergeHeads("note", unit({ text: mine, wall: 3, origin: "a" }, { text: theirs, wall: 2, origin: "b" }, { text: theirs, wall: 1, origin: "c" }), held);
    expect(got.resolution).toMatchObject({ kind: "conflict", text: mine });
    expect((got.resolution as { offered: { value: string }[] }).offered.map((h) => h.value)).toEqual([theirs]);
  });

  it("is what it was before where paragraphs cannot answer (a moved paragraph)", async () => {
    const got = await mergeHeads("note", unit({ text: moved, wall: 2 }, { text: BASE.replace("倒垃圾。", "倒回收。"), wall: 1 }), held);
    expect(got.base).toBe(BASE);
    expect(got.resolution.kind).toBe("merged");
    expect(got.resolution).toMatchObject({ text: "寫作業。\n\n買牛奶。\n\n倒回收。\n" });
  });

  it("the shadow comparison gets the same text and base, newest write first, and how it was reached", async () => {
    const heads = [{ text: theirs, stamp: { wall: 1, counter: 0, origin: "b", seq: 1 } }, { text: mine, stamp: { wall: 2, counter: 0, origin: "a", seq: 1 } }];
    const answer = await mergeHeadsByParagraphs("note", heads, BASE, false);
    expect(answer).toMatchObject({ base: BASE, merge: { merged: mine, clean: false } });
    expect(await mergeHeadsByParagraphs("note", [{ ...heads[0]!, text: moved }, { ...heads[1]!, text: BASE.replace("倒垃圾。", "倒回收。") }], BASE, false))
      .toMatchObject({ base: BASE, path: "lines", merge: { merged: "寫作業。\n\n買牛奶。\n\n倒回收。\n" } });
  });
});
