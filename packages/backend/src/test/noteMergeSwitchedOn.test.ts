// What the two callers of the paragraph merge (services/noteMerge) get with its switches on, database-free: the save's merge, the view of a note's
// heads. The integration tests reach these only through Postgres.
import { describe, expect, it, vi } from "vitest";
import { mergeHeads, mergeSavedText, notesHistoryMayChange, storedViewsRule } from "../services/noteMerge/index.js";
import { answerByParagraphs } from "../services/noteMerge/paragraphs.js";
import type { Unit } from "../spine/stampedMerge/unit.js";
import { sha256Hex } from "../utils.js";
import { mergeBody } from "../services/eventLog/index.js";
import type { mergeByHistory } from "../services/bodyLineage.js";

// no database here: no history says what was dragged
vi.mock("../services/bodyLineage.js", async (original) => ({ ...(await original<typeof import("../services/bodyLineage.js")>()), movesBetween: async () => [], mergeByHistory: byHistory }));
/** Stands in for the edit log: what it gives for heads that name no version. */
const byHistory = vi.hoisted(() => vi.fn());

const BASE = "買牛奶。\n\n寫作業。\n\n倒垃圾。\n";
const mine = BASE.replace("買牛奶。", "買豆漿。");
const theirs = BASE.replace("買牛奶。", "買咖啡。");
/** Which way the paragraph merge reached its answer. */
const pathOf = (base: string, sent: string, held: string) => answerByParagraphs(base, [{ writer: { origin: "sent", seq: 1 }, text: sent }, { writer: { origin: "held", seq: 1 }, text: held }]).path;
/** A paragraph moved. */
const moved = "寫作業。\n\n買牛奶。\n\n倒垃圾。\n";

describe("a save's merge with the switch on", () => {
  it("merges by paragraphs: the writer's paragraph is shown and the other is handed back", () => {
    const merge = mergeSavedText(BASE, mine, theirs, { by: "person" });
    expect(merge.merged).toBe(mine);
    expect(merge.clean).toBe(false);
    expect(merge.conflicts.map((c) => c.current.trim())).toEqual(["買咖啡。"]);
    expect(pathOf(BASE, mine, theirs)).toBe("paragraphs");
  });

  it("keeps what the note held where the caller says so (an undo must not overwrite it)", () => {
    const merge = mergeSavedText(BASE, mine, theirs, { by: "person", keep: "current" });
    expect(merge.merged).toBe(theirs);
    expect(merge.conflicts.map((c) => c.current.trim())).toEqual(["買豆漿。"]);
    expect(mergeSavedText(BASE, mine, theirs, { by: "person", keep: "incoming" }).merged).toBe(mine);
  });

  it("carries a paragraph one side moved, and asks about the whole text where it cannot answer", () => {
    const held = BASE.replace("倒垃圾。", "倒回收。");
    expect(mergeSavedText(BASE, moved, held, { by: "person" })).toMatchObject({ clean: true, merged: "寫作業。\n\n買牛奶。\n\n倒回收。\n" });
    expect(pathOf(BASE, moved, held)).toBe("moved");
    // one side has a paragraph twice that the other took to another place: no version holds it as often as an answer would
    const [base, copied, gone] = ["- 清單二\n\n- 清單一\n", "- 清單一\n\n- 清單一\n\n- 清單二\n", "- 清單二\n"];
    expect(pathOf(base, copied, gone)).toBe("whole");
    expect(mergeSavedText(base, copied, gone, { by: "person" })).toEqual({
      merged: copied, clean: false, conflicts: [{ base, incoming: copied, current: gone, before: "", after: "" }],
    });
    expect(mergeSavedText(base, copied, gone, { by: "person", keep: "current" }).merged).toBe(gone);
  });

  // `Week 1.0` taken out by one, `Week 1.2` typed by the other, who kept `Week 1.0`: the new line is no rewrite of the removed one, so nothing is asked.
  it.each([["paragraphs", "\n\n"], ["lines of one paragraph", "\n"]])("among %s of one pattern, one added is not taken for the one another side removed", (_, between) => {
    const text = (...lines: string[]) => `${lines.join(between)}\n`;
    const base = text("Week 1.0", "Week 1.1", "Week 1.3"), added = text("Week 1.0", "Week 1.1", "Week 1.2", "Week 1.3"), removed = text("Week 1.1", "Week 1.3");
    const want = { merge: text("Week 1.1", "Week 1.2", "Week 1.3"), clean: true };
    for (const [one, other] of [[added, removed], [removed, added]] as const) {
      const { merged, clean } = mergeSavedText(base, one, other, { by: "person" });
      expect({ merge: merged, clean }).toEqual(want);
    }
  });

  it("a paragraph both already hold, beside a short one only one of them rewrote: asked only where they differ", () => {
    const [base, mine, theirs] = [["買牛奶。", "倒垃圾。", "房租"], ["買雞蛋。", "倒垃圾。", "新的一段。", "房租"], ["寫作業。", "倒垃圾。", "新的一段。", "房租十五號前匯款給房東"]].map((p) => `${p.join("\n\n")}\n`) as [string, string, string];
    for (const [sent, held, first] of [[mine, theirs, "買雞蛋。"], [theirs, mine, "寫作業。"]] as const) {
      const got = mergeSavedText(base, sent, held, { by: "person" });
      expect(got.merged).toBe(`${first}\n\n倒垃圾。\n\n新的一段。\n\n房租十五號前匯款給房東\n`);
      expect(got.conflicts).toHaveLength(1);
    }
  });

  it("one paragraph both changed among others that read alike: the others' changes stay in the text", () => {
    const base = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.\n";
    const sent = base.replace("First paragraph.", "First paragraph, sent.").replace("Third paragraph.", "Third, sent.");
    const held = base.replace("First paragraph.", "Well, first paragraph.").replace("Second paragraph.", "Second, held.");
    expect(mergeSavedText(base, sent, held, { by: "person" })).toMatchObject({
      merged: "First paragraph, sent.\n\nSecond, held.\n\nThird, sent.\n\nFourth paragraph.\n", clean: false, conflicts: [{ base: "First paragraph.\n", current: "Well, first paragraph.\n" }],
    });
  });

  it("asked in parts, a paragraph would stand twice in two spellings: the whole text is asked about", () => {
    const [base, sent, held] = ["Milk.\n\nRent.\n", "Rent. a0\n\nMilk. a1\n", "Rent.\n\nb5 Milk.\n"];
    expect(mergeSavedText(base, sent, held, { by: "person" })).toMatchObject({ merged: sent, clean: false, conflicts: [{ base, incoming: sent, current: held }] });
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
    expect(storedViewsRule()).toBe(11);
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

  it("carries a paragraph one head moved", async () => {
    const got = await mergeHeads("note", unit({ text: moved, wall: 2 }, { text: BASE.replace("倒垃圾。", "倒回收。"), wall: 1 }), held);
    expect(got.base).toBe(BASE);
    expect(got.resolution.kind).toBe("merged");
    expect(got.resolution).toMatchObject({ text: "寫作業。\n\n買牛奶。\n\n倒回收。\n" });
  });

  it("heads that name no version are merged over the one the edit log finds, by the same rule", async () => {
    const other = BASE.replace("倒垃圾。", "倒回收。");
    byHistory.mockImplementation(async (_noteId: string, heads: Array<{ o: string; s: number }>, combine: Parameters<typeof mergeByHistory>[2]) => ({
      merge: await combine(BASE, heads.map((h, i) => ({ writer: { origin: h.o, seq: h.s }, text: [mine, other][i]! }))), base: BASE,
    }));
    const got = await mergeHeads("note", unit({ text: mine, wall: 2, base: null }, { text: other, wall: 1, base: null }), held);
    expect(got).toEqual({ resolution: { kind: "merged", text: mine.replace("倒垃圾。", "倒回收。") }, base: BASE });
    expect(byHistory.mock.calls[0]![1].map((h: { h: string }) => h.h)).toEqual([sha256Hex(mine), sha256Hex(other)]);
  });
});
