// What a reader of a merged note sees about its anchors and what a node offers back after a permanent delete: the cases of spine/stampedMerge's anchorMerge.ts,
// remadeOverDelete.ts and dbRescue.ts that mutation testing found no other pure test telling apart. Random ones use the run's seed (helpers/propsConfig.ts). No database.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mergeAnchors, type BodyVersion, type MoveAnchorsFn } from "../spine/stampedMerge/anchorMerge.js";
import type { AnchorFact } from "../spine/stampedMerge/anchorUnit.js";
import { rescueOfRow, unendedOfRow } from "../spine/stampedMerge/dbRescue.js";
import { droppedBySeen, seenByDelete } from "../spine/stampedMerge/remadeOverDelete.js";
import { mergeRow, type RowState } from "../spine/stampedMerge/rows.js";
import { type Cell, type Stamp, type Unit, GENESIS_STAMP_ORIGIN } from "../spine/stampedMerge/unit.js";
import { check } from "./helpers/propsConfig.js";

const st = (origin: string, seq: number, wall = seq): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });
const cell = (origin: string, seq: number, value: string | null, extra: Partial<Cell> = {}): Cell => ({ stamp: st(origin, seq), saw: {}, deleted: false, value, ...extra });

// every anchor already stands where the merged text has it: the mover keeps the facts as they are
const keepPlaces: MoveAnchorsFn = (anchors) => anchors.map((a) => ({ ...a }));
const fact = (anchorId: string, from: number, to: number, quote: string, over: Partial<AnchorFact> = {}): AnchorFact =>
  ({ anchorId, status: "valid", from, to, candidate: null, quote, prefix: "", suffix: "", recoveryPending: false, ...over });
const head = (text: string, ...anchors: AnchorFact[]): BodyVersion => ({ text, anchors });

describe("the anchors of a text made of two versions", () => {
  const base = head("舊的一段。");

  it("two writers agree where a paragraph is but saw different words there: the anchor keeps the words the merged text has", () => {
    // 'zzz' sorts after 'aaa' by content, so keeping the smallest would keep the wrong words
    const merged = "甲乙丙丁zzz";
    const heads = [head("一版", fact("a1", 4, 7, "aaa")), head("另一版", fact("a1", 4, 7, "zzz"))];
    expect(mergeAnchors({ base, heads, merged }, keepPlaces)).toEqual([fact("a1", 4, 7, "zzz")]);
    // neither says what is there: the smallest by content, whatever order the heads came in
    for (const order of [heads, [...heads].reverse()]) expect(mergeAnchors({ base, heads: order, merged: "甲乙丙丁qqq" }, keepPlaces)).toEqual([fact("a1", 4, 7, "aaa")]);
  });

  it("two writers put a paragraph in two places: nothing stands anywhere until the person confirms, and the suggestion is the earlier place", () => {
    // by text "10" comes before "9": the earlier place in the note is 9
    const heads = [head("甲版", fact("a1", 10, 12, "x")), head("乙版", fact("a1", 9, 12, "x"))];
    for (const order of [heads, [...heads].reverse()]) {
      expect(mergeAnchors({ base, heads: order, merged: "合併後的內文很長很長很長" }, keepPlaces))
        .toEqual([fact("a1", 0, 0, "x", { status: "maybe", candidate: { from: 9, to: 12 } })]);
    }
    // the same start: the shorter one, and a place that is only a suggestion counts too
    const tie = [head("甲版", fact("a1", 3, 8, "x")), head("乙版", fact("a1", 0, 0, "x", { status: "maybe", candidate: { from: 3, to: 5 } }))];
    for (const order of [tie, [...tie].reverse()]) expect(mergeAnchors({ base, heads: order, merged: "合併後的內文" }, keepPlaces)[0]).toMatchObject({ status: "maybe", candidate: { from: 3, to: 5 } });
  });

  // found by blockTagsTwoNodes: one device rewrote the paragraph, the other only another one; its guess hid the paragraph's row, and its tags with it
  it("a writer whose own words stand in the merged text knows where the paragraph is; the one that never touched it only guesses", () => {
    const merged = "整段改寫過了\n\n乙改的";
    const guess = fact("a1", 0, 0, "甲", { status: "maybe" });
    const move: MoveAnchorsFn = (anchors, from) => (from.startsWith("甲") ? anchors.map(() => guess) : anchors.map((a) => ({ ...a })));
    const heads = [head("整段改寫過了\n\n乙", fact("a1", 0, 6, "整段改寫過了")), head("甲\n\n乙改的", fact("a1", 0, 1, "甲"))];
    for (const order of [heads, [...heads].reverse()]) expect(mergeAnchors({ base, heads: order, merged }, move)).toEqual([fact("a1", 0, 6, "整段改寫過了")]);
    // two that both find their own words, at two places: still nobody's to decide
    const twice = "x\n\nx";
    const both = [head("x\n\n甲", fact("a1", 0, 1, "x")), head("甲\n\nx", fact("a1", 3, 4, "x"))];
    expect(mergeAnchors({ base, heads: both, merged: twice }, keepPlaces)[0]).toMatchObject({ status: "maybe", candidate: { from: 0, to: 1 } });
  });

  it("an anchor that is waiting to be looked up in one version does not stay waiting once the versions disagree", () => {
    const heads = [head("甲版", fact("a1", 0, 0, "x", { status: "lost", recoveryPending: true })), head("乙版", fact("a1", 2, 3, "x"))];
    expect(mergeAnchors({ base, heads, merged: "合併後" }, keepPlaces)[0]).toMatchObject({ status: "maybe", recoveryPending: false });
  });

  it("a version that is not a text with a list of anchors is left out, and the others are merged", () => {
    const good = head("甲版", fact("a1", 0, 1, "甲"));
    for (const bad of [null, { text: 3, anchors: [fact("z9", 0, 1, "甲")] }, { text: "乙版", anchors: null }]) {
      expect(mergeAnchors({ base, heads: [bad as unknown as BodyVersion, good], merged: "甲版" }, keepPlaces)).toEqual(good.anchors);
    }
  });
});

describe("a row made again over a permanent delete (another note's anchor or paragraph under the same id)", () => {
  // the creation says what the delete had seen of the row (meta.seen): those field writes ended with the delete
  const star = (seen: unknown): Unit => [cell("maker", 9, "{}", { meta: { seen } as never })];
  const remade = (old: Cell[], creationSeen: unknown): string[] => {
    const incoming: RowState = { star: star(creationSeen), own: new Map(), creation: new Map([["title", "新的"]]) };
    const local: RowState = { star: star(creationSeen), own: new Map([["title", old]]), creation: new Map() };
    const m = mergeRow(local, incoming);
    if ("rejected" in m) throw new Error(m.rejected);
    return (m.fields.get("title") ?? []).map((c) => c.value as string).sort();
  };
  const old = (origin: string, seq: number, value: string) => cell(origin, seq, value, { saw: { x: 0 } });

  it("a field write the delete had seen is gone; one it had not seen stays beside the new value", () => {
    expect(remade([old("a", 1, "a1")], { a: 1 })).toEqual(["新的"]);
    expect(remade([old("a", 2, "a2")], { a: 1 })).toEqual(["a2", "新的"]);
    expect(remade([old("b", 0, "b0")], { a: 5 })).toEqual(["b0", "新的"]);
    // a value from before stamps existed is nobody's to have seen
    expect(remade([old(GENESIS_STAMP_ORIGIN, 0, "g")], { a: 5 })).toEqual(["g", "新的"]);
    // nothing was said: nothing is dropped
    for (const seen of [undefined, null, {}, [], "x"]) expect(remade([old("a", 1, "a1")], seen)).toEqual(["a1", "新的"]);
  });

  it("several creations say the largest number for each device; only numbers count, and a removal only when asked", () => {
    const units: Unit = [cell("p", 2, "{}", { meta: { seen: { a: 1, b: 4 } } }), cell("q", 3, "{}", { meta: { seen: { a: 3, b: 2, c: "9" } } }),
      cell("r", 4, null, { deleted: true, meta: { seen: { d: 7 } } })];
    expect(seenByDelete(units)).toEqual({ a: 3, b: 4 });
    expect(seenByDelete(units, true)).toEqual({ a: 3, b: 4, d: 7 });
    expect(seenByDelete(undefined)).toEqual({});
    expect(droppedBySeen(undefined, [old("a", 1, "v")])).toHaveLength(1);
  });

  it("random creations and writes: exactly the writes no creation had seen survive", () => {
    const origin = fc.constantFrom("a", "b", "c", GENESIS_STAMP_ORIGIN);
    const seen = fc.dictionary(fc.constantFrom("a", "b", "c"), fc.nat({ max: 4 }));
    check(fc.property(fc.array(seen, { maxLength: 3 }), fc.array(fc.tuple(origin, fc.nat({ max: 5 })), { maxLength: 8 }), (creations, writes) => {
      const units = creations.map((s, i) => cell("m", i, "{}", { meta: { seen: s } }));
      const cells = writes.map(([o, n]) => cell(o, n, `${o}${n}`));
      expect(droppedBySeen(units, cells)).toEqual(cells.filter((c) => c.stamp.origin === GENESIS_STAMP_ORIGIN || !creations.some((s) => (s[c.stamp.origin] ?? -1) >= c.stamp.seq)));
    }));
  });
});

describe("what a database offers back of a note deleted for good", () => {
  const dead = (seen: Record<string, Record<string, number>>): Unit => [cell("d", 5, null, { deleted: true, meta: { seen } })];
  const aside = (field: string, saw: Record<string, number>): Cell => cell("e", 1, null, { meta: { items: [{ gen: 1, field, saw }], after: [] } });

  it("offers only values there are to give back: not a removed key, not a write whose value was never kept", () => {
    const own = new Map<string, Unit>([
      ["labels:x", [cell("a", 1, null, { deleted: true })]],
      ["title", [cell("a", 2, null, { valueless: true })]],
      ["body", [cell("a", 3, "留下的字")]],
    ]);
    expect(rescueOfRow("content_nodes", "n", dead({}), own).map((x) => [x.field, x.cell.value])).toEqual([["body", "留下的字"]]);
    expect(rescueOfRow("content_nodes", "n", [], own)).toEqual([]);
    // what is STORED of the row keeps both all the same: they are still writes
    expect([...unendedOfRow("content_nodes", "n", dead({}), own).keys()].sort()).toEqual(["body", "labels:x", "title"]);
  });

  it("stores nothing for a field whose writes the delete held or a person set aside, and no set-aside as a field", () => {
    const own = new Map<string, Unit>([
      ["title", [cell("a", 1, "刪除看過的")]],
      ["body", [cell("a", 2, "不要了的")]],
      ["note", [cell("a", 3, "沒人看過")]],
      ["*dismissed", [aside("body", { a: 2 })]],
    ]);
    const stored = unendedOfRow("content_nodes", "n", dead({ title: { a: 1 } }), own);
    expect([...stored.keys()]).toEqual(["note"]);
    expect(rescueOfRow("content_nodes", "n", dead({ title: { a: 1 } }), own).map((x) => x.field)).toEqual(["note"]);
  });
});
