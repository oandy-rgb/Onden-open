// The parts of the merge core that decide what a reader of a note with two versions sees (spine/stampedMerge/body.ts), which received anchor units a node
// takes and which paragraphs two devices tagged apart are one (anchorUnit.ts), and which received delete and set-aside records count (life.ts): the cases
// mutation testing found no other pure test telling apart. Random ones use the run's seed (helpers/propsConfig.ts). No database.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { NODE_MARKDOWN_MAX } from "@onden/markdown";
import { mergeBody } from "../services/eventLog/bodyMergeMoves.js";
import { anchorsOfVersion, bodyBaseHashOf, resolveBody, resolveBodyAnchors, shownBodyOf, shownHeadsOf } from "../spine/stampedMerge/body.js";
import { chooseAnchorHead, concurrentTwinAnchors, parseAnchorUnit, type AnchorFact } from "../spine/stampedMerge/anchorUnit.js";
import type { MoveAnchorsFn } from "../spine/stampedMerge/anchorMerge.js";
import { dismissItemsIn, heldIn, isDeleteHeld, isEnded, lifeEventsAfter, type GenerationFacts } from "../spine/stampedMerge/life.js";
import { type Cell, type Stamp, type Unit, GENESIS_STAMP_ORIGIN } from "../spine/stampedMerge/unit.js";
import { sha256Hex } from "../utils.js";
import { anchorUnitJson } from "./helpers/anchorUnitText.js";
import { check } from "./helpers/propsConfig.js";

const st = (origin: string, seq: number, wall = seq): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });
const write = (origin: string, wall: number, value: string | null, extra: Partial<Cell> = {}): Cell =>
  ({ stamp: st(origin, wall), saw: {}, deleted: false, value, ...extra });
/** A unit holds its heads newest first. */
const unit = (...cells: Cell[]): Unit => [...cells].sort((a, b) => b.stamp.wall - a.stamp.wall);

const BASE = "第一段\n\n第二段\n\n第三段\n";
const FIRST = "第一段改了\n\n第二段\n\n第三段\n";
const THIRD = "第一段\n\n第二段\n\n第三段改了\n";
const BOTH = "第一段改了\n\n第二段\n\n第三段改了\n";
const merge = (base: string, incoming: string, current: string) => mergeBody(base, incoming, current);
const on = (value: string, base = BASE) => ({ meta: { base: sha256Hex(base) } as never, value });

describe("what a note with two versions shows", () => {
  it("two versions made from one text are merged; from no common text the newer is shown and every older one is offered", () => {
    const heads = unit(write("a", 1, FIRST, on(FIRST)), write("b", 2, THIRD, on(THIRD)));
    expect(shownBodyOf(heads, BASE, merge)).toEqual({ kind: "merged", text: BOTH });
    const three = unit(write("a", 1, "甲版\n"), write("b", 2, "乙版\n"), write("c", 3, "丙版\n"));
    const r = shownBodyOf(three, null, merge);
    expect(r).toMatchObject({ kind: "needs-decision", text: "丙版\n" });
    expect("offered" in r && r.offered.map((c) => c.value)).toEqual(["甲版\n", "乙版\n"]);
  });

  it("after one conflict and another, every version that did not go into the shown text is still offered", () => {
    const of = (text: string) => `${text}\n\n第二段\n\n第三段\n`;
    const three = unit(write("a", 1, of("甲"), on(of("甲"))), write("b", 2, of("乙"), on(of("乙"))), write("c", 3, of("丙"), on(of("丙"))));
    const r = shownBodyOf(three, BASE, merge);
    expect(r.kind).toBe("conflict");
    expect("offered" in r && r.offered.map((c) => c.value)).toEqual([of("甲"), of("乙")]);
  });

  it("a removed version, a copy that does not say its text and a second copy of the winner's text are no versions of their own", () => {
    const u = unit(write("c", 3, "現在\n"), write("b", 2, null, { valueless: true }), write("a", 1, "現在\n"));
    expect(shownHeadsOf(u).map((c) => c.stamp.origin)).toEqual(["c"]);
    expect(shownBodyOf(u, null, merge)).toEqual({ kind: "single", text: "現在\n" });
    expect(shownHeadsOf(unit(write("b", 2, "字\n"), write("a", 1, null, { deleted: true }))).map((c) => c.value)).toEqual(["字\n"]);
    for (const gone of [[], unit(write("a", 1, null, { deleted: true }))]) {
      expect(shownHeadsOf(gone)).toEqual([]);
      expect(shownBodyOf(gone, null, merge)).toEqual({ kind: "single", text: "" });
    }
    expect(resolveBody([], null, merge)).toEqual({ kind: "single", text: "" });
  });

  it("versions are merged only when every one names the same text they started from", () => {
    const hash = sha256Hex(BASE);
    const named = (base: unknown) => write("a", 1, "x", { meta: { base } as never });
    expect(bodyBaseHashOf([named(hash), named(hash)])).toBe(hash);
    expect(bodyBaseHashOf([named(hash), named(sha256Hex(FIRST))])).toBeNull();
    expect(bodyBaseHashOf([named(hash), write("b", 2, "y")])).toBeNull();
    expect(bodyBaseHashOf([write("b", 2, "y")])).toBeNull();
    // not a SHA-256: no base at all
    for (const bad of ["abc", `${hash}0`, `0${hash}`, 7, null]) expect(bodyBaseHashOf([named(bad)])).toBeNull();
    expect(bodyBaseHashOf([])).toBeNull();
  });
});

const keep: MoveAnchorsFn = (anchors) => anchors.map((a) => ({ ...a }));
const fact = (anchorId: string, from: number, quote: string): AnchorFact =>
  ({ anchorId, status: "valid", from, to: from + quote.length, candidate: null, quote, prefix: "", suffix: "", recoveryPending: false });

describe("the anchors of what is shown", () => {
  it("a merged text carries both versions' anchors; a text that is one version's carries that version's own, the newest when two say the same text", () => {
    const heads = unit(write("a", 1, FIRST), write("b", 2, THIRD));
    const of = new Map([[FIRST, [fact("aa", 0, "第一段改了")]], [THIRD, [fact("bb", 12, "第三段改了")]]]);
    const merged = resolveBodyAnchors(heads, { text: BASE, anchors: [] }, merge, (c) => of.get(c.value as string)!, keep);
    expect(merged.kind).toBe("merged");
    expect(merged.anchors.map((a) => a.anchorId)).toEqual(["aa", "bb"]);
    // one text written twice, each write with anchors of its own: the newer write's, given in either order, sorted by id
    const twice = [write("a", 1, "同一段\n"), write("b", 2, "同一段\n")];
    const anchorsOf = (c: Cell) => (c.stamp.origin === "b" ? [fact("zz", 0, "同"), fact("cc", 1, "一")] : [fact("aa", 0, "同")]);
    for (const order of [twice, [...twice].reverse()]) {
      const r = resolveBodyAnchors(order, null, merge, anchorsOf, keep);
      expect(r.anchors.map((a) => a.anchorId)).toEqual(["cc", "zz"]);
    }
  });

  it("each version left out keeps its own anchors, sorted", () => {
    const heads = unit(write("a", 1, "甲版\n"), write("b", 2, "乙版\n"));
    const r = resolveBodyAnchors(heads, null, merge, (c) => (c.stamp.origin === "a" ? [fact("zz", 0, "甲"), fact("aa", 1, "版")] : []), keep);
    expect(r.offeredAnchors.map((s) => s.map((a) => a.anchorId))).toEqual([["aa", "zz"]]);
  });
});

/** An anchor's entry as a note's anchors unit writes it. */
const entry = (from: number, to: number, status = "valid", quote = "字", candidate: [number, number] | null = null, pending = false): unknown[] =>
  [from, to, status, candidate?.[0] ?? null, candidate?.[1] ?? null, pending, quote, "", ""];
const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const unitText = (a: Record<string, unknown[]>, h: unknown = HASH) => anchorUnitJson({ h: h as string, a });

describe("a note's anchors as another device sends them", () => {
  it("any set of anchors written the way a database writes it is taken, whatever the lengths of their ids, and reads back as it was", () => {
    const id = fc.stringMatching(/^[a-z0-9]{1,9}$/);
    check(fc.property(fc.uniqueArray(fc.tuple(id, fc.nat({ max: 50 }), fc.nat({ max: 9 }), fc.string({ maxLength: 4, unit: "grapheme" })), { minLength: 1, maxLength: 6, selector: (x) => x[0] }), (anchors) => {
      const text = unitText(Object.fromEntries(anchors.map(([i, from, len, quote]) => [i, entry(from, from + len, "valid", quote.replaceAll("\0", ""))])));
      const p = parseAnchorUnit(text);
      expect(p.ok ? p.unit.anchors.map((f) => [f.anchorId, f.from, f.to]).sort() : p.reason).toEqual(anchors.map(([i, from, len]) => [i, from, from + len]).sort());
    }));
  });

  it("a unit that is not one a writer makes is refused, never thrown on", () => {
    const good = unitText({ aa: entry(0, 1) });
    expect(parseAnchorUnit(good).ok).toBe(true);
    const bad: unknown[] = [
      null, 5, "null", "5", "[]", "{", `{"a": null, "h": "${HASH}"}`, `{"a": {}, "h": "${HASH}"}`, `{"a": [], "h": "${HASH}"}`,
      unitText({ aa: entry(0, 1) }, "zz"), unitText({ aa: entry(0, 1) }, 7), unitText({ aa: entry(0, 1) }, `${HASH}0`),
      unitText({ aa: entry(1, 0) }), unitText({ aa: entry(0, NODE_MARKDOWN_MAX + 1) }),
      // half a candidate
      unitText({ aa: [0, 0, "maybe", 3, null, false, "字", "", ""] }), unitText({ aa: [0, 0, "maybe", null, 3, false, "字", "", ""] }),
      // an anchor that does not stand anywhere says no place
      unitText({ aa: entry(0, 3, "lost") }), unitText({ aa: entry(2, 2, "maybe") }),
      // an entry with a body hash of its own: only one that differs from the unit's, and a SHA-256
      unitText({ aa: [...entry(0, 1), HASH] }), unitText({ aa: [...entry(0, 1), "zz"] }), unitText({ aa: [...entry(0, 1), 7] }),
      good.replace("[0, 1", "[0,1"),
    ];
    for (const text of bad) expect(parseAnchorUnit(text).ok, String(text)).toBe(false);
    // the longest body there is, and a row left stale before its unit (its own hash) as it stood
    expect(parseAnchorUnit(unitText({ aa: entry(0, NODE_MARKDOWN_MAX) })).ok).toBe(true);
    expect(parseAnchorUnit(unitText({ aa: [...entry(0, 3, "lost"), OTHER] })).ok).toBe(true);
  });
});

const places = (origin: string, wall: number, a: Record<string, unknown[]>, h = HASH) => write(origin, wall, unitText(a, h));

describe("which version's anchors go with the stored text", () => {
  it("the newest version measured on that text and fitting in it; the words of the others' anchors from the newest version that names them", () => {
    // by text the older one comes first: only the stamp says which is newer
    const older = places("a", 1, { aa: entry(0, 1, "valid", "舊"), cc: entry(1, 2, "valid", "舊舊") });
    const newer = places("b", 2, { bb: entry(2, 3, "valid", "新"), aa: entry(3, 4, "valid", "新新") });
    const newest = places("c", 3, { cc: entry(0, 1, "valid", "別的內文") }, OTHER);
    for (const order of [[newest, newer, older], [older, newer, newest]]) {
      const chosen = chooseAnchorHead(order, HASH, 4);
      expect(chosen.text).toBe(newer.value);
      expect(chosen.words).toEqual({ cc: ["別的內文", "", ""] });
    }
    // the newer does not fit in a body of 3 units (its aa ends at 4): the older one does
    expect(chooseAnchorHead([older, newer], HASH, 3).text).toBe(older.value);
    expect(chooseAnchorHead([older, newer], HASH, 1)).toMatchObject({ text: null, hash: HASH });
    expect(chooseAnchorHead([newest, older], "c".repeat(64), 9)).toMatchObject({ text: null, hash: OTHER });
    expect(chooseAnchorHead([], HASH, 4)).toEqual({ text: null, hash: null, words: {} });
  });

  it("a suggested place past the end of the text rules the version out; a stale row's place does not", () => {
    const suggested = places("a", 1, { aa: entry(0, 0, "maybe", "字", [5, 9]) });
    expect(chooseAnchorHead([suggested], HASH, 9).text).toBe(suggested.value);
    expect(chooseAnchorHead([suggested], HASH, 8).text).toBeNull();
    const stale = places("a", 1, { aa: entry(0, 1), bb: [...entry(40, 41), OTHER] });
    expect(chooseAnchorHead([stale], HASH, 4).text).toBe(stale.value);
    // only the anchors measured on that text are its anchors
    expect(anchorsOfVersion([stale], HASH, 4).map((a) => a.anchorId)).toEqual(["aa"]);
    expect(anchorsOfVersion([stale], OTHER, 4)).toEqual([]);
    expect(anchorsOfVersion([places("a", 1, { bb: entry(0, 1), aaa: entry(1, 2), c: entry(2, 3) })], HASH, 4).map((a) => a.anchorId)).toEqual(["aaa", "bb", "c"]);
  });
});

describe("two devices tagged one new paragraph apart", () => {
  const one = (origin: string, wall: number, a: Record<string, unknown[]>) => places(origin, wall, a);
  it("an anchor valid in each of two versions with the same words, neither version knowing the other's, is one paragraph", () => {
    const x = one("a", 1, { qq: entry(0, 1, "valid", "買牛奶") }), y = one("b", 2, { pp: entry(0, 1, "valid", "買牛奶") });
    for (const order of [[x, y], [y, x]]) expect(concurrentTwinAnchors(order)).toEqual([["pp", "qq"]]);
    const z = one("c", 3, { mm: entry(0, 1, "valid", "買牛奶") });
    expect(concurrentTwinAnchors([z, y, x])).toEqual([["mm", "pp"], ["mm", "qq"], ["pp", "qq"]]);
  });
  it("and never otherwise", () => {
    const pairs = (a: Record<string, unknown[]>, b: Record<string, unknown[]>) => concurrentTwinAnchors([one("a", 1, a), one("b", 2, b)]);
    const milk = entry(0, 1, "valid", "買牛奶");
    expect(pairs({ pp: milk }, { pp: milk })).toEqual([]);
    expect(pairs({ pp: milk }, { qq: entry(0, 1, "valid", "買麵包") })).toEqual([]);
    expect(pairs({ pp: entry(0, 0, "valid", "") }, { qq: entry(0, 0, "valid", "") })).toEqual([]);
    expect(pairs({ pp: milk }, { qq: entry(0, 0, "lost", "買牛奶") })).toEqual([]);
    expect(pairs({ pp: entry(0, 0, "maybe", "買牛奶") }, { qq: milk })).toEqual([]);
    // one version names the other's anchor: that device knew both, so they are two paragraphs
    expect(pairs({ pp: milk }, { qq: milk, pp: entry(5, 6, "valid", "別的") })).toEqual([]);
    expect(pairs({ pp: milk, qq: entry(5, 6, "valid", "別的") }, { qq: milk })).toEqual([]);
    expect(concurrentTwinAnchors([one("a", 1, { pp: milk, qq: milk })])).toEqual([]);
  });
});

describe("delete and set-aside records from another device", () => {
  const facts = (life: number, dismissed: GenerationFacts["dismissed"] = []): GenerationFacts => ({ life, seen: () => ({}), dismissed });
  const del = (meta: unknown): Cell => write("d", 9, null, { deleted: true, meta: meta as never });

  it("a delete's record of what it held is taken only in its form: a damaged entry ends nothing", () => {
    for (const good of [{}, { title: {} }, { title: { a: 0, b: 3 } }]) expect(isDeleteHeld(good)).toBe(true);
    for (const bad of [null, "x", [], [{ a: 1 }], { "": { a: 1 } }, { title: null }, { title: [1] }, { title: { a: -1 } }, { title: { a: 1.5 } }, { title: { a: 1, b: "2" } }]) {
      expect(isDeleteHeld(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(heldIn(del({ seen: { title: { a: 1 }, body: null, x: { a: "2" }, y: { a: 1, b: -1 }, z: [3] } }))).toEqual({ title: { a: 1 } });
    for (const meta of [undefined, {}, { seen: null }, { seen: ["x"] }, { seen: "x" }]) expect(heldIn(del(meta))).toEqual({});
  });

  it("a set-aside counts only its well-formed items", () => {
    const good = { gen: 1, field: "body", saw: { a: 2 } };
    const items = [good, null, 3, { ...good, gen: 0 }, { ...good, gen: "1" }, { ...good, gen: 1.5 }, { ...good, field: 4 }, { ...good, saw: { a: -1 } }, { ...good, saw: null }];
    expect(dismissItemsIn(write("e", 1, null, { meta: { items } as never }))).toEqual([good]);
    for (const meta of [undefined, {}, { items: "body" }]) expect(dismissItemsIn(write("e", 1, null, { meta: meta as never }))).toEqual([]);
  });

  it("a set-aside ends only writes of its own generation, and only once that generation is over here", () => {
    const aside = [{ gen: 1, field: "body", saw: { a: 5 } }, { gen: 2, field: "body", saw: { a: 7 } }];
    const c = (seq: number, gen: number) => write("a", seq, "x", { gen });
    expect(isEnded(facts(4, aside), "body", c(7, 2))).toBe(true);
    // the delete of generation 2 has not arrived: the write is still the row's
    expect(isEnded(facts(3, aside), "body", c(7, 2))).toBe(false);
    expect(isEnded(facts(4, [aside[0]!]), "body", c(3, 2))).toBe(false);
    expect(isEnded(facts(4, aside), "title", c(3, 1))).toBe(false);
  });

  it("a set-aside records every end and new start of the row from the generation it set aside on", () => {
    const star = [write("m", 1, "{}", { gen: 1 }), write("d", 2, null, { gen: 1, deleted: true }), write("m", 3, "{}", { gen: 2 }), write("d", 4, null, { gen: 2, deleted: true }),
      write(GENESIS_STAMP_ORIGIN, 0, "{}", { gen: 3 })];
    expect(lifeEventsAfter(star, [{ gen: 2 }, { gen: 3 }])).toEqual(["d:4", "genesis:0"]);
    expect(lifeEventsAfter(star, [{ gen: 1 }])).toEqual(["d:2", "d:4", "genesis:0", "m:3"]);
    expect(lifeEventsAfter(undefined, [{ gen: 1 }])).toEqual([]);
  });
});
