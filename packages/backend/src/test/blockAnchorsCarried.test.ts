// A save's `carried_anchors` (where the editor says it moved anchored paragraphs) as the anchor mover takes it
// (services/blockAnchors/mapping.ts): a hint, believed only where the new text bears it out. Pure, no database.
// The moves are the editor's own (@onden/markdown movable blocks), and the hints are what the editor sends for them:
// each anchor inside a shifted stretch at its new place (lib/editorAnchors movedAnchors).
import { describe, expect, it } from "vitest";
import { ChangeSet } from "@codemirror/state";
import { movableBlockAt, moveBlockStep } from "@onden/markdown/movable-blocks";
import { moveAnchors, type AnchorState, type MoveContext } from "../services/blockAnchors/mapping.js";
import { lineAlign, quoteAt } from "../services/blockAnchors/similarity.js";
import { readEditorBodyChange } from "../services/blockAnchors/changes.js";

type Hint = { id: string; from: number; to: number };

/** An anchor on the `nth` line (or lines) of `doc` that reads `text`. */
function anchorOn(doc: string, id: string, text: string, nth = 0): AnchorState {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = doc.indexOf(text, at + 1);
  if (at < 0) throw new Error(`not in doc: ${text}`);
  const span = lineAlign(doc, { from: at, to: at + text.length });
  return { anchorId: id, span, quote: quoteAt(doc, span), status: "valid", candidate: null, recoveryPending: false };
}

/** The block that opens where `anchor` stands, moved one step: the new text, the editor's change and its hints. */
function step(doc: string, anchors: AnchorState[], moved: AnchorState, direction: -1 | 1) {
  const block = movableBlockAt(doc, moved.span.from)!;
  const result = moveBlockStep(doc, block, direction)!;
  const changes = ChangeSet.of(result.changes, doc.length);
  let after = doc;
  for (const c of [...result.changes].reverse()) after = after.slice(0, c.from) + c.insert + after.slice(c.to);
  const hints: Hint[] = anchors.flatMap((a) => {
    const run = result.shifted.find((r) => a.span.from >= r.from && a.span.to <= r.to);
    return run ? [{ id: a.anchorId, from: run.at + a.span.from - run.from, to: run.at + a.span.to - run.from }] : [];
  });
  return { after, changes, hints };
}

const move = (anchors: AnchorState[], before: string, after: string, changes: ChangeSet, carried?: Hint[], extra: Partial<MoveContext> = {}) =>
  moveAnchors(anchors, { before, after, editorChanges: changes, trusted: () => true, carried, ...extra });

const LIST = "- [ ] 複習\n- [ ] 寫作業\n- [ ] 複習\n- [ ] 交報告";
const PARAS = "記得複習\n\n二分搜尋要先排序。\n\n記得複習\n\n雜湊表用鍵算位置。";

/** The seven cases of the review of the block-move change: four whose words are unique, three whose words repeat. */
const CASES: Array<{ name: string; doc: string; text: string; nth?: number; direction: -1 | 1 }> = [
  { name: "a unique list item down", doc: LIST, text: "- [ ] 寫作業", direction: 1 },
  { name: "a unique list item up", doc: LIST, text: "- [ ] 交報告", direction: -1 },
  { name: "a unique paragraph down", doc: PARAS, text: "二分搜尋要先排序。", direction: 1 },
  { name: "a unique paragraph up", doc: PARAS, text: "雜湊表用鍵算位置。", direction: -1 },
  { name: "the first of two 複習 items down", doc: LIST, text: "- [ ] 複習", direction: 1 },
  { name: "the second of two 複習 items up", doc: LIST, text: "- [ ] 複習", nth: 1, direction: -1 },
  { name: "the first of two same paragraphs down", doc: PARAS, text: "記得複習", direction: 1 },
];

describe("a moved paragraph's anchor follows the editor's hint", () => {
  for (const c of CASES) {
    it(c.name, () => {
      const anchors = [anchorOn(c.doc, "a1", c.text, c.nth)];
      const { after, changes, hints } = step(c.doc, anchors, anchors[0]!, c.direction);
      const [m] = move(anchors, c.doc, after, changes, hints);
      expect(m!.status).toBe("valid");
      expect({ id: m!.anchorId, from: m!.span.from, to: m!.span.to }).toEqual(hints[0]);
    });
  }

  it("two anchors on the same words, one moved past the other, keep their own paragraphs", () => {
    const anchors = [anchorOn(LIST, "a1", "- [ ] 複習"), anchorOn(LIST, "a2", "- [ ] 寫作業"), anchorOn(LIST, "a3", "- [ ] 複習", 1)];
    const first = step(LIST, anchors, anchors[0]!, 1);
    const once = move(anchors, LIST, first.after, first.changes, first.hints);
    const second = step(first.after, once, once[0]!, 1);
    const twice = move(once, first.after, second.after, second.changes, second.hints);
    expect(twice.map((m) => m.status)).toEqual(["valid", "valid", "valid"]);
    expect(twice[0]!.span.from).toBeGreaterThan(twice[2]!.span.from);
  });
});

describe("a hint the text does not bear out changes nothing", () => {
  const anchors = [anchorOn(LIST, "a1", "- [ ] 複習"), anchorOn(LIST, "a2", "- [ ] 寫作業")];
  const { after, changes, hints } = step(LIST, anchors, anchors[0]!, 1);
  const plain = move(anchors, LIST, after, changes);
  const at = (text: string, nth = 0) => anchorOn(after, "x", text, nth).span;
  const lies: Array<[string, Hint[]]> = [
    ["other words stand there", [{ id: "a1", ...at("- [ ] 交報告") }]],
    ["past the end of the note", [{ id: "a1", from: after.length, to: after.length + 9 }]],
    ["before the start", [{ id: "a1", from: -9, to: -1 }]],
    ["an empty span", [{ id: "a1", from: 3, to: 3 }]],
    ["two anchors to one place", [{ id: "a1", ...at("- [ ] 寫作業") }, { id: "a2", ...at("- [ ] 寫作業") }]],
    ["one anchor to two places", [{ id: "a1", ...at("- [ ] 複習") }, { id: "a1", ...at("- [ ] 複習", 1) }]],
    ["a paragraph another anchor keeps", [{ id: "a1", ...at("- [ ] 寫作業") }]],
    ["an anchor the note does not have", [{ id: "zz", from: 0, to: 8 }]],
  ];
  for (const [name, carried] of lies) {
    it(name, () => expect(move(anchors, LIST, after, changes, carried)).toEqual(plain));
  }

  it("the words inside a longer line are no paragraph of their own", () => {
    const doc = "複習\n\n其他";
    const next = "其他\n\n考前要複習";
    const one = [anchorOn(doc, "a1", "複習")];
    const cs = ChangeSet.of({ from: 0, to: doc.length, insert: next }, doc.length);
    const moved = move(one, doc, next, cs, [{ id: "a1", from: next.length - 2, to: next.length }]);
    expect(moved.map((m) => m.status)).toEqual(["lost"]);
    expect(moved).toEqual(move(one, doc, next, cs));
  });

  it("a hint onto a paragraph another anchor keeps by its place is dropped", () => {
    const two = [anchorOn(LIST, "a1", "- [ ] 複習"), anchorOn(LIST, "a3", "- [ ] 複習", 1)];
    const next = `${LIST}\n新的一行`;
    const cs = ChangeSet.of({ from: LIST.length, insert: "\n新的一行" }, LIST.length);
    const { from, to } = two[1]!.span;
    const moved = move(two, LIST, next, cs, [{ id: "a1", from, to }]);
    expect(moved.map((m) => [m.status, m.span.from])).toEqual([["valid", two[0]!.span.from], ["valid", from]]);
  });

  // Hints are unverified input: a chain of them, each onto the next anchor's place, must not buy one whole pass per hint.
  it("a chain of hints onto taken places places every anchor by position once", () => {
    const doc = Array.from({ length: 30 }, () => "複習").join("\n\n");
    const same = Array.from({ length: 30 }, (_, i) => anchorOn(doc, `a${i}`, "複習", i));
    const next = `${doc}\n\n完`;
    const cs = ChangeSet.of({ from: doc.length, insert: "\n\n完" }, doc.length);
    const chain = same.slice(0, -1).map((a, i) => ({ id: a.anchorId, ...same[i + 1]!.span }));
    let placed = 0;
    const moved = move(same, doc, next, cs, chain, { trusted: () => { placed++; return true; } });
    expect(moved.map((m) => m.span)).toEqual(same.map((a) => a.span));
    expect(placed).toBe(same.length);
  });

  it("without the editor's change the places were measured on another text", () => {
    expect(move(anchors, LIST, after, changes, hints, { editorChanges: null })).toEqual(move(anchors, LIST, after, changes, undefined, { editorChanges: null }));
  });
});

describe("the request's carried_anchors", () => {
  it("is read with the change, and an entry of another shape is left out", () => {
    const read = readEditorBodyChange({ changes: [], device: "d", carried_anchors: [{ id: "a", from: 1, to: 2 }, { id: 3, from: 1, to: 2 }, null, { id: "b", from: 1.5, to: 2 }] });
    expect(read).toEqual({ changes: [], device: "d", carried: [{ id: "a", from: 1, to: 2 }] });
    expect(readEditorBodyChange({ changes: [], carried_anchors: "a" })).toEqual({ changes: [], device: null });
  });
});
