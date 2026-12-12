// The reference model of issue #2553 (the owner's rule of 2026-12-09): ONE person's two devices that each make a tag of one name under one parent before they
// exchange end with ONE tag; two people's are two tags, both kept, the later shown as "name (2)" (resolveTagNames; the database cannot hold that yet). The
// rule is one rule in the model, which the database follows: the tag's row key is its place, its name and its maker (`derivedIdName.tag`), so the two
// makings are two creations of ONE row, and the store joins them as it joins any row made twice (store.ts: every life event kept, a field follows every
// creation of its generation, the later write shown, the other kept as a conflict head; the same rule as the owner's (a) of 2026-11-22 for two anchors). The
// tags applied on either side are rows keyed by (note, tag): the same tag id, so nothing has to move. The person is told by rules/tagMadeTwice.ts `tagsMadeTwice`,
// a view of the creations. No database; the database end is stampedSameNameTags.integration.test.ts.
import { describe, expect, it } from "vitest";
import { DERIVED_ID_NAMESPACE, derivedIdName } from "@onden/markdown";
import { type Store, createRow, effectiveUnit, mergeStore, rowOf, storeText, writeField } from "../spine/stampedMerge/store.js";
import { type Stamp, cellGeneration, conflictsOf } from "../spine/stampedMerge/unit.js";
import { generationOf, lifeOfRow } from "../spine/stampedMerge/life.js";
import { resolveTagNames } from "../spine/stampedMerge/rules/names.js";
import { tagsMadeTwice } from "../spine/stampedMerge/rules/tagMadeTwice.js";
import { uuidV5 } from "../utils.js";

const T0 = 1_700_000_000_000;
const WS = "11111111-1111-4111-8111-111111111111";
const st = (origin: string, seq: number, wall: number): Stamp => ({ origin, seq, wall, counter: 0, author: "person", device: origin });
const TAGS = "content_nodes";
const tagId = (name: string, parent: string | null = null, maker = "person") => uuidV5(DERIVED_ID_NAMESPACE, derivedIdName.tag(WS, parent, name, maker));
const NOTE = { A: "note-a", B: "note-b", C: "note-c", shared: "note-shared" } as const;

type Node = "A" | "B" | "C";
/** What one device does apart: makes 「期中考」 (its id from its place, name and maker), gives it a colour, tags its own note and the shared one. */
function apart(node: Node, i: number): Store {
  const tag = tagId("期中考");
  let s: Store = createRow(new Map(), { table: TAGS, row: tag }, st(node, 1, T0 + i), { title: "期中考", parent: null, type: "class_tag", color: "#888888" });
  s = writeField(s, { table: TAGS, row: tag, field: "color" }, st(node, 2, T0 + 10 + i), { value: `#${node}${node}0000` });
  s = createRow(s, { table: "node_tags", row: `${NOTE[node]}/${tag}` }, st(node, 3, T0 + 20 + i), {});
  s = createRow(s, { table: "node_tags", row: `${NOTE.shared}/${tag}` }, st(node, 4, T0 + 30 + i), {});
  return s;
}
const merge = (...stores: Store[]): Store => stores.reduce((acc, s) => mergeStore(acc, s).store);
/** The notice the model gives for the tag, from the creations of its generation and the fields that show two values. */
function noticeOf(s: Store) {
  const tag = tagId("期中考");
  const view = rowOf(s, TAGS, tag);
  const gen = generationOf(lifeOfRow(view.star));
  const creations = (view.star ?? []).filter((c) => !c.deleted && cellGeneration(c) === gen).map((c) => c.stamp);
  const twoValued = [...view.fields].filter(([, u]) => new Set(u.map((c) => JSON.stringify(c.value))).size > 1).map(([f]) => f);
  return tagsMadeTwice([{ id: tag, creations, twoValued }]);
}

describe("a tag of one name made on two devices apart is one row in the model (issue #2553)", () => {
  it("the id is the place and the name: the same on every device, another for another name or another parent", () => {
    expect(tagId("期中考")).toBe(tagId("期中考"));
    expect(tagId("期中考")).not.toBe(tagId("期末考"));
    expect(tagId("期中考")).not.toBe(tagId("期中考", tagId("課程")));
    expect(tagId("期中考", null, "someone else"), "another maker").not.toBe(tagId("期中考"));
  });

  it("two devices, both orders: one row made twice, the later colour shown and the earlier kept as a conflict, every tagged note, the person told once", () => {
    const a = apart("A", 0), b = apart("B", 1);
    const ab = merge(a, b), ba = merge(b, a);
    expect(storeText(ab)).toBe(storeText(ba));
    const tag = tagId("期中考");
    const view = rowOf(ab, TAGS, tag);
    expect(view.star!.map((c) => [c.stamp.origin, cellGeneration(c), c.deleted]).sort()).toEqual([["A", 1, false], ["B", 1, false]]);
    const color = effectiveUnit(ab, { table: TAGS, row: tag, field: "color" })!;
    expect(color[0]!.value, "the later write").toBe("#BB0000");
    expect(conflictsOf(color).map((c) => c.value), "the other kept, to be chosen back").toEqual(["#AA0000"]);
    expect(effectiveUnit(ab, { table: TAGS, row: tag, field: "title" })!.map((c) => c.value), "one name").toEqual(["期中考", "期中考"]);
    for (const n of [NOTE.A, NOTE.B, NOTE.shared]) expect(rowOf(ab, "node_tags", `${n}/${tag}`).star?.length, n).toBeGreaterThan(0);
    expect(noticeOf(ab)).toEqual([{ to: "person", note: tag, kind: "tag-made-twice", fields: ["color"] }]);
    expect(noticeOf(ba)).toEqual(noticeOf(ab));
  });

  it("three devices, every order of merging and a relay: the same store and the same notice", () => {
    const by = { A: apart("A", 0), B: apart("B", 1), C: apart("C", 2) };
    const orders: Node[][] = [["A", "B", "C"], ["A", "C", "B"], ["B", "A", "C"], ["B", "C", "A"], ["C", "A", "B"], ["C", "B", "A"]];
    const results = orders.map((o) => merge(...o.map((n) => by[n])));
    // a relay: B takes A's, C takes B's (holding A's through it), then A takes C's
    const relayed = merge(by.A, merge(by.C, merge(by.B, by.A)));
    for (const r of [...results, relayed]) expect(storeText(r)).toBe(storeText(results[0]!));
    const color = effectiveUnit(results[0]!, { table: TAGS, row: tagId("期中考"), field: "color" })!;
    expect(color[0]!.value).toBe("#CC0000");
    expect(conflictsOf(color).map((c) => c.value).sort()).toEqual(["#AA0000", "#BB0000"]);
    expect(noticeOf(relayed)).toEqual(noticeOf(results[0]!));
  });

  it("a write made after the merge, on the shown tag, has seen both colours: one head after it, on every device", () => {
    const merged = merge(apart("A", 0), apart("B", 1));
    const after = writeField(merged, { table: TAGS, row: tagId("期中考"), field: "color" }, st("A", 9, T0 + 100), { value: "#123456" });
    expect(effectiveUnit(after, { table: TAGS, row: tagId("期中考"), field: "color" })!.map((c) => c.value)).toEqual(["#123456"]);
    expect(storeText(merge(apart("B", 1), after))).toBe(storeText(after));
  });

  it("one device making it twice (a write replayed) tells nobody: tagsMadeTwice needs two devices", () => {
    expect(tagsMadeTwice([{ id: "t", creations: [st("A", 1, T0), st("A", 2, T0 + 1)], twoValued: ["color"] }])).toEqual([]);
  });

  it("negative control: under random ids (before this rule) the two are two rows of one name, which only the names view can tell apart", () => {
    const made = (node: Node, id: string) => createRow(new Map(), { table: TAGS, row: id }, st(node, 1, T0), { title: "期中考", parent: null, type: "class_tag" });
    const both = merge(made("A", "random-a"), made("B", "random-b"));
    expect([rowOf(both, TAGS, "random-a").star?.length, rowOf(both, TAGS, "random-b").star?.length]).toEqual([1, 1]);
    const names = resolveTagNames([
      { id: "random-a", parent: null, name: "期中考", created: st("A", 1, T0) },
      { id: "random-b", parent: null, name: "期中考", created: st("B", 1, T0 + 1) },
    ]);
    expect(names.clashes).toEqual([{ scope: "", name: "期中考", keeper: "random-a", others: ["random-b"] }]);
    expect(rowOf(both, TAGS, tagId("期中考")).star, "the derived row is not there at all").toBeUndefined();
  });

  it("two people each make it: two rows (their makers differ), both kept; the names view shows the later as 「期中考 (2)」, the same in both orders", () => {
    const made = (who: string, at: number) => createRow(new Map(), { table: TAGS, row: tagId("期中考", null, who) }, { ...st(who, 1, T0 + at), author: who }, { title: "期中考", parent: null, type: "class_tag" });
    const one = merge(made("owner", 0), made("friend", 1)), two = merge(made("friend", 1), made("owner", 0));
    expect(storeText(one)).toBe(storeText(two));
    const rows = [tagId("期中考", null, "owner"), tagId("期中考", null, "friend")];
    for (const r of rows) expect(rowOf(one, TAGS, r).star?.length, "each its own row").toBe(1);
    const names = resolveTagNames(rows.map((id, i) => ({ id, parent: null, name: "期中考", created: rowOf(one, TAGS, id).star![0]!.stamp })).reverse());
    expect(names.shown.get(rows[1]!), "the later one").toBe("期中考 (2)");
    expect(names.shown.has(rows[0]!), "the earlier keeps the name").toBe(false);
  });
});
