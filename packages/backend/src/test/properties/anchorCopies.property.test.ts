// Property test: paragraphs that read alike (services/blockAnchors/copies.ts). Pure, DB-free. Every paragraph carries the identity it was
// written with, so the test knows which copy is which after each edit, which the text alone does not always say.
//   - An anchor on one of two or more identical paragraphs stays on that one or stops being `valid`: it is never moved to a copy, except
//     where the write does not say which copy is which (a whole-text write that leaves as many copies as there were: then they are paired in
//     order, and the anchor is about the copy it is on from then on).
//   - A whole-text write that leaves as many copies as there were keeps every anchor of them `valid` (a task line keeps its task).

import { ChangeSet, Text } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { quoteAt } from "../../services/blockAnchors/similarity.js";
import { save, type Stored } from "../helpers/anchorPath.js";
import { check } from "../helpers/propsConfig.js";

type Block = { id: number; text: string };
const WORDS = ["話", "---", "- [ ] 作業", "一樣的一段", "好。"];
const OTHER = ["中間的說明在這裡", "二分搜尋要先排序", "雜湊表用鍵算位置", "堆積可以取最大值", "平衡樹靠旋轉"];
const docOf = (bs: Block[]) => bs.map((b) => b.text).join("\n\n");
const startOf = (bs: Block[], i: number) => bs.slice(0, i).reduce((n, b) => n + b.text.length + 2, 0);

type Edit = { kind: "rewrite" | "insert" | "remove" | "move"; at: number; to: number; text: string };
const edit = fc.record({
  kind: fc.constantFrom<Edit["kind"]>("rewrite", "insert", "remove", "move"), at: fc.nat(), to: fc.nat(),
  text: fc.constantFrom(...WORDS, "全新改寫過的內容", "另外插進來的一段"),
});
/** A paste or import of more lines than copies.ts diffs (LINE_BUDGET): the copies of a whole-text write are then paired in order. */
const PASTE = Array.from({ length: 2100 }, (_, i) => `第${i}行`).join("\n");
const largeEdit = fc.record({ kind: fc.constantFrom<Edit["kind"]>("insert", "rewrite"), at: fc.nat(), to: fc.nat(), text: fc.constant(PASTE) });

function apply(bs: Block[], e: Edit, fresh: number): Block[] {
  const at = e.at % bs.length;
  const out = [...bs];
  if (e.kind === "rewrite") out[at] = { id: out[at]!.id, text: e.text };
  else if (e.kind === "insert") out.splice(e.to % (bs.length + 1), 0, { id: fresh, text: e.text });
  else if (e.kind === "remove") out.splice(at, 1);
  else out.splice(e.to % bs.length, 0, ...out.splice(at, 1));
  return out;
}

/** A base with one paragraph two or three times among different ones. */
const base = fc.record({
  word: fc.constantFrom(...WORDS), copies: fc.integer({ min: 2, max: 3 }), others: fc.subarray(OTHER, { minLength: 1, maxLength: 4 }), mix: fc.array(fc.nat(), { minLength: 8, maxLength: 8 }),
}).map(({ word, copies, others, mix }) => {
  const texts = [...others];
  for (let i = 0; i < copies; i++) texts.splice(mix[i]! % (texts.length + 1), 0, word);
  return texts.map((text, id): Block => ({ id, text }));
});

/** The edit as the editor reports it: what the person did, at the paragraph they did it to (a move is a cut and a paste). */
function typed(bs: Block[], e: Edit): ChangeSet {
  const doc = docOf(bs), at = e.at % bs.length;
  const cut = (i: number) => (bs.length === 1 ? { from: 0, to: doc.length }
    : i === bs.length - 1 ? { from: startOf(bs, i) - 2, to: doc.length } : { from: startOf(bs, i), to: startOf(bs, i + 1) });
  const paste = (i: number, text: string, rest: Block[]) => (i === rest.length
    ? { pos: docOf(rest).length, insert: rest.length ? `\n\n${text}` : text } : { pos: startOf(rest, i), insert: `${text}\n\n` });
  if (e.kind === "rewrite") return ChangeSet.of({ from: startOf(bs, at), to: startOf(bs, at) + bs[at]!.text.length, insert: e.text }, doc.length);
  if (e.kind === "insert") {
    const { pos, insert } = paste(e.to % (bs.length + 1), e.text, bs);
    return ChangeSet.of({ from: pos, insert }, doc.length);
  }
  const removed = ChangeSet.of(cut(at), doc.length);
  if (e.kind === "remove") return removed;
  const rest = bs.filter((_, i) => i !== at);
  const { pos, insert } = paste(e.to % bs.length, bs[at]!.text, rest);
  return removed.compose(ChangeSet.of({ from: pos, insert }, removed.newLength));
}

/** Two paragraphs no text tells apart: identical ones with nothing but identical ones between them. */
const oneRun = (bs: Block[], a: number, b: number) => bs.slice(Math.min(a, b), Math.max(a, b) + 1).every((x) => x.text === bs[a]!.text);

const sideBySide = (bs: Block[], a: number, b: number) => {
  const i = bs.findIndex((x) => x.id === a), j = bs.findIndex((x) => x.id === b);
  return i >= 0 && j >= 0 && oneRun(bs, i, j);
};

function walkFrom(blocks: Block[], edits: Edit[], report: boolean) {
  const doc = docOf(blocks);
  const copied = blocks.filter((b) => blocks.filter((o) => o.text === b.text).length > 1);
  let anchors: Stored[] = copied.map((b) => {
    const from = startOf(blocks, blocks.indexOf(b)), span = { from, to: from + b.text.length };
    return { anchorId: String(b.id), span, quote: quoteAt(doc, span), status: "valid", candidate: null, recoveryPending: false, atBody: doc };
  });
  let cur = blocks;
  // Which paragraph each anchor is about.
  const about = new Map(copied.map((b) => [String(b.id), b]));
  edits.forEach((e, step) => {
    if (cur.length === 0) return;
    const next = apply(cur, e, 100 + step);
    const before = docOf(cur), after = docOf(next);
    if (before === after) return;
    const reported = report ? typed(cur, e) : null;
    if (reported) expect(reported.apply(Text.of(before.split("\n"))).toString()).toBe(after);
    const lost = new Set(anchors.filter((a) => a.status !== "valid").map((a) => a.anchorId));
    const previous = cur;
    const count = (bs: Block[], text: string) => bs.filter((b) => b.text === text).length;
    /** A whole-text write that leaves no fewer copies of these words: it does not say which copy is which. */
    const unsaid = (text: string) => !report && count(next, text) >= count(previous, text);
    anchors = save(anchors, before, after, reported);
    cur = next;
    for (const a of anchors) {
      if (!lost.has(a.anchorId) && unsaid(a.quote.text)) {
        expect(a.status, `anchor ${a.anchorId} lost though no copy was: ${JSON.stringify(previous)} → ${JSON.stringify(next)}`).toBe("valid");
      }
      if (a.status !== "valid") continue;
      const index = next.findIndex((_, i) => startOf(next, i) === a.span.from);
      const there = next[index];
      if (!there) continue;
      const mine = about.get(a.anchorId)!;
      // An anchor that stood nowhere takes words that newly appear (cut in one save and pasted, or undone, in a later one): it is about that paragraph from then on.
      if (lost.has(a.anchorId) && next.some((b, i) => previous.find((o) => o.id === b.id)?.text !== b.text && b.text === there.text && oneRun(next, i, index))) about.set(a.anchorId, there);
      else if (there.id !== mine.id) {
        const own = next.findIndex((b) => b.id === mine.id);
        // Another paragraph with the words it recorded is a copy.
        // Two that were side by side before the write count as one too (copies.ts), and the anchor is about the one it is on from then on.
        if (sideBySide(previous, mine.id, there.id) || (there.text === a.quote.text && unsaid(there.text))) about.set(a.anchorId, there);
        else if (!(own >= 0 && oneRun(next, own, index))) expect(there.text, `anchor ${a.anchorId} moved to another copy: ${JSON.stringify(next)}`).not.toBe(a.quote.text);
      }
    }
  });
}

describe("anchor copies: properties", () => {
  for (const report of [false, true]) {
    it(`anchor copies: rewriting, inserting, removing or moving a paragraph never moves an anchor to an identical one (${report ? "with" : "without"} the editor's change)`, () => {
      check(fc.property(base, fc.array(edit, { minLength: 1, maxLength: 4 }), (blocks, edits) => walkFrom(blocks, edits, report)), 2000);
    });
    it(`anchor copies: a write too large to diff never moves an anchor to an identical one either (${report ? "with" : "without"} the editor's change)`, () => {
      const edits = fc.tuple(fc.array(edit, { maxLength: 2 }), largeEdit, fc.array(edit, { maxLength: 1 })).map(([a, b, c]) => [...a, b, ...c]);
      check(fc.property(base, edits, (blocks, all) => walkFrom(blocks, all, report)), 60);
    });
  }
});
