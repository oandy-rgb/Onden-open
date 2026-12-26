// Anchor path: does the state an anchor ends in depend only on the text before and after, or also on HOW the text got
// there (one save or many, with or without the editor's ChangeSet, which order)?  Pure — services/blockAnchors/mapping.ts.
//
// Owner finding 2026-11-16: 「錨點的狀態取決於存檔分批，這和分散式同步要求的確定性互相衝突。」
// Proposal: docs/architecture/proposals/anchors-deterministic-2026-11-16.md. NO product code changes here.
//
// `itFailsBecause` = the two paths DIFFER today, one line says which rule makes them differ (the assertion states what a
// path-independent design would give; fixing the product flips it, and vitest then asks for the `.fails` to be removed).
// plain `it` = the two paths already agree.
// Compared: span, status, candidate, quote (text/prefix/suffix), recoveryPending (helpers/anchorPath.ts).

import { describe, expect, it } from "vitest";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import { FIND_BUDGET } from "../services/blockAnchors/mapping.js";
import { anchorOn, csOf, diffStates, recoveryPass, save, walk } from "./helpers/anchorPath.js";

const P = [
  "二分搜尋要先排序，再比較中間值，找不到就縮小範圍。",
  "雜湊表用鍵直接算出位置，碰撞要另外處理，例如鏈結法。",
  "圖的最短路徑可以用 Dijkstra，但是邊的權重不能是負數。",
  "動態規劃要先找出子問題，再記下答案避免重算。",
  "堆積可以快速取出最大值，插入和刪除都是對數時間。",
  "排序演算法裡快速排序平均最快，但最壞情況很慢。",
  "字串比對可以用 KMP，先建立失敗函式再掃描文字。",
  "平衡二元樹靠旋轉維持高度，查詢時間才穩定。",
];
const doc = (ps: string[]) => ps.join("\n\n");
const anchorsOf = (d: string, ps: string[]) => ps.map((p, i) => anchorOn(d, p, `a${i}`));
const same = (a: ReturnType<typeof walk>, b: ReturnType<typeof walk>) => { expect(diffStates(a, b)).toEqual([]); expect(a).toEqual(b); };

// A paragraph rewritten a little at a time: every step still resembles the previous one, the last does not resemble the first.
const REWRITE = [
  P[1]!,
  "雜湊表用鍵直接算出位置，碰撞要另外處理，可以用鏈結。",
  "雜湊表用鍵直接算出位置，碰撞用開放定址，可以用鏈結。",
  "雜湊表用鍵直接算出位置，碰撞用開放定址，探測要小心。",
  "散列表用鍵直接算出位置，碰撞用開放定址，探測要小心。",
  "散列表把鍵算成位置，碰撞用開放定址，探測要小心。",
  "散列表把鍵算成位置，碰撞以開放定址法解決，探測宜小心。",
];
const rewriteDocs = REWRITE.map((r) => doc(P.map((p, i) => (i === 1 ? r : p))));

describe("anchor path (a): one save vs the same edit in many saves", () => {
  itFailsBecause(/expected \[ 'a\d+(?:\.\d+)?: valid \[\d+(?:\.\d+)?,\d+(?:\.\d+)?\) vs lost \[\d+(?:\.\d+)?,\d+(?:\.\d+)?\)' \] to deeply equal \[\]/)("anchor path: a paragraph rewritten in six small saves stays valid, in one save it is lost — mapping.ts KEEP_MOVED is checked against the quote refreshed by the previous save", () => {
    const start = anchorsOf(rewriteDocs[0]!, P);
    same(walk(start, rewriteDocs), walk(start, [rewriteDocs[0]!, rewriteDocs.at(-1)!]));
  });
  it("anchor path: the anchors of the paragraphs that were not touched agree either way", () => {
    const start = anchorsOf(rewriteDocs[0]!, P);
    const many = walk(start, rewriteDocs), one = walk(start, [rewriteDocs[0]!, rewriteDocs.at(-1)!]);
    expect(many.filter((a) => a.anchorId !== "a1")).toEqual(one.filter((a) => a.anchorId !== "a1"));
  });
});

describe("anchor path (b): the editor's ChangeSet vs a derived diff", () => {
  const ten = "好好好好好好好好好好";
  const d1 = doc(["前", ten, "後"]);
  const at = d1.indexOf(ten);
  itFailsBecause(/expected \[ 'b: valid \[\d+(?:\.\d+)?,\d+(?:\.\d+)?\) vs valid \[\d+(?:\.\d+)?,\d+(?:\.\d+)?\)' \] to deeply equal \[\]/)("anchor path: one character typed in front of a block of the same character — the editor's ChangeSet keeps the block after it, the line/char diff puts the insertion at the other end (mapping.ts changes(): editorChanges ?? deriveChangeSet)", () => {
    const d2 = d1.slice(0, at) + "好" + d1.slice(at);
    const start = [anchorOn(d1, ten, "b")];
    same(save(start, d1, d2, csOf(d1, { from: at, insert: "好" })), save(start, d1, d2));
  });
  it("anchor path: typing at the end of the block agrees", () => {
    const e = at + ten.length, d2 = d1.slice(0, e) + "好" + d1.slice(e);
    const start = [anchorOn(d1, ten, "b")];
    same(save(start, d1, d2, csOf(d1, { from: e, insert: "好" })), save(start, d1, d2));
  });
  it("anchor path: text inserted before the block, and an edit inside it, agree", () => {
    const d = doc(P.slice(0, 3)), start = anchorsOf(d, P.slice(0, 3));
    const before = "新增的一行\n\n" + d;
    same(save(start, d, before, csOf(d, { from: 0, insert: "新增的一行\n\n" })), save(start, d, before));
    const inside = d.replace("碰撞要另外處理", "碰撞用鏈結處理");
    const from = d.indexOf("要另外處理");
    same(save(start, d, inside, csOf(d, { from, to: from + 3, insert: "用鏈結" })), save(start, d, inside));
  });
  it("anchor path: a paragraph cut in two by Enter agrees (cutParagraphAt exists to make the two routes equal)", () => {
    const d = doc(P.slice(0, 3)), start = anchorsOf(d, P.slice(0, 3));
    const cut = d.indexOf("再比較中間值");
    const after = d.slice(0, cut) + "\n\n" + d.slice(cut);
    same(save(start, d, after, csOf(d, { from: cut, insert: "\n\n" })), save(start, d, after));
  });
});

describe("anchor path (c): more anchors needing a lookup than FIND_BUDGET", () => {
  const d0 = doc(P), start = anchorsOf(d0, P);
  const reversed = doc([...P].reverse());
  // the same reversal as a bubble sort: each save moves one paragraph one step, so at most one lookup per save
  function bubble() {
    let cur = [...P], anchors = start, prev = d0;
    for (let i = 0; i < cur.length; i++) {
      for (let j = 0; j < cur.length - 1 - i; j++) {
        const n = [...cur]; [n[j], n[j + 1]] = [n[j + 1]!, n[j]!];
        const nd = doc(n);
        anchors = save(anchors, prev, nd); prev = nd; cur = n;
      }
    }
    expect(prev).toBe(reversed);
    return anchors;
  }
  // reversed and each line's full stop changed: no quote and no words are intact, so each needs a lookup
  const retouched = doc([...P].reverse().map((p) => p.replace(/。$/, "！")));
  it("anchor path: the fixture really needs more than FIND_BUDGET lookups in one save", () => {
    expect(P.length).toBeGreaterThan(FIND_BUDGET + 1);
    expect(save(start, d0, retouched).filter((a) => a.recoveryPending).length).toBeGreaterThan(0);
  });
  it("anchor path: reversing eight intact paragraphs in one save leaves every one valid at once, as moving them one step at a time does — an intact quote takes no lookup", () => {
    same(save(start, d0, reversed), bubble());
  });
  it("anchor path: after the recovery pass the one-save result agrees with the many-save result", () => {
    same(recoveryPass(save(start, d0, reversed), reversed), bubble());
  });
  // Flipped by 1a although the proposal §5.1 names two pins: the one thing that differed was the stale span of the lost anchor (proposal §1 row #12, listed there as a cause of this case).
  it("anchor path: a pending anchor whose paragraph is then rewritten ends in the same state whether the recovery pass ran in between or not (the lost anchor has no position, mapping.ts NO_POSITION)", () => {
    const rewritten = retouched.replace(P[7]!, "AVL 樹與紅黑樹都靠旋轉；查詢最壞也是對數時間。");
    const s1 = save(start, d0, retouched);
    // Where it stands, not the quote it keeps: the pass found the retouched line and took its text as the quote.
    const stands = (rows: ReturnType<typeof save>) => rows.map((a) => [a.anchorId, a.status, a.span, a.recoveryPending]);
    expect(stands(save(s1, retouched, rewritten))).toEqual(stands(save(recoveryPass(s1, retouched), retouched, rewritten)));
  });
});

describe("anchor path (c2): settle with a budget smaller than the number of anchors still to look up", () => {
  // Six of eight paragraphs deleted in one save: six anchors are lost, FIND_BUDGET is 5.
  const d0 = doc(P), start = anchorsOf(d0, P);
  const kept = doc([P[0]!, P[1]!]);
  it("anchor path: lost anchors are told apart by id, not by where the rows sit (the same anchors in any row order end in the same state)", () => {
    const shuffled = [...start].reverse();
    const byId = (a: ReturnType<typeof save>) => [...a].sort((x, y) => (x.anchorId < y.anchorId ? -1 : 1));
    const settled = (rows: typeof start) => byId(recoveryPass(save(rows, d0, kept), kept));
    expect(settled(shuffled)).toEqual(settled(start));
  });
  it("anchor path: with more lost anchors than the budget, settle finishes — an anchor is looked up once per body, so the lost ones already concluded on it take no part in the next pass", () => {
    const after = save(start, d0, kept);
    expect(after.filter((a) => a.status === "lost")).toHaveLength(FIND_BUDGET); // five lost, the sixth is left pending
    expect(after.filter((a) => a.recoveryPending)).toHaveLength(1);
    const settled = recoveryPass(after, kept);
    expect(settled.filter((a) => a.recoveryPending)).toEqual([]);
    expect(settled.filter((a) => a.status === "lost")).toHaveLength(6);
  });
  it("anchor path: with no more lost anchors than the budget, settle finishes", () => {
    const fewer = doc(P.slice(0, 4));
    const after = save(start, d0, fewer);
    expect(after.filter((a) => a.status === "lost")).toHaveLength(4);
    expect(recoveryPass(after, fewer).filter((a) => a.recoveryPending)).toEqual([]);
  });
});

describe("anchor path (d): a body that arrives already merged vs the writer's own sequence", () => {
  // From the receiving node's view: its anchors are at the OLD body, the next body it gets is the other node's final text
  // (merged or not), never the writer's intermediate saves.
  itFailsBecause(/expected \[ 'a\d+(?:\.\d+)?: lost \[\d+(?:\.\d+)?,\d+(?:\.\d+)?\) vs valid \[\d+(?:\.\d+)?,\d+(?:\.\d+)?\)' \] to deeply equal \[\]/)("anchor path: the writer's six saves vs the body jumping to the final text — same cause as (a), the second node cannot reproduce the first node's state", () => {
    const start = anchorsOf(rewriteDocs[0]!, P);
    const writer = walk(start, rewriteDocs);
    const otherNode = save(start, rewriteDocs[0]!, rewriteDocs.at(-1)!);
    same(otherNode, writer);
  });
  it("anchor path: a paragraph deleted in one save and typed back unchanged in a later one ends where a body that never changed would", () => {
    const d = doc(P), start = anchorsOf(d, P);
    const without = doc(P.filter((_, i) => i !== 3));
    same(walk(start, [d, without, d]), walk(start, [d, d]));
  });
  it("anchor path: two edits in two different paragraphs arriving as one merged body agree with the two saves", () => {
    const d0 = doc(P), start = anchorsOf(d0, P);
    const e1 = doc(P.map((p, i) => (i === 1 ? p + "再補一句說明。" : p)));
    const e2 = doc(P.map((p, i) => (i === 1 ? p + "再補一句說明。" : i === 5 ? "新：" + p : p)));
    same(walk(start, [d0, e1, e2]), walk(start, [d0, e2]));
  });
});

describe("anchor path (e): two orders of the same two edits", () => {
  const a = "快速排序先選一個基準值，", b = "再把比它小的放左邊、比它大的放右邊，", c = "最後對兩邊遞迴處理直到只剩一個元素。";
  const para = a + b + c;
  const X = "合併排序先切成兩半並且各自排序好，接著把兩個結果合併成一個有序序列，" + c; // rewrites the first two sentences
  const Y = a + b + "最後對兩邊遞迴處理，直到每一塊都只剩一個元素為止。"; // rewrites the last
  const XY = "合併排序先切成兩半並且各自排序好，接著把兩個結果合併成一個有序序列，最後對兩邊遞迴處理，直到每一塊都只剩一個元素為止。";
  const wrap = (m: string) => doc(["前言", m, "後記"]);
  itFailsBecause(/expected \[ 'e: lost \[\d+(?:\.\d+)?,\d+(?:\.\d+)?\) vs valid \[\d+(?:\.\d+)?,\d+(?:\.\d+)?\)' \] to deeply equal \[\]/)("anchor path: two edits to different sentences of one paragraph — X then Y ends lost, Y then X ends valid (each save compares with the quote the previous save refreshed)", () => {
    const base = wrap(para), start = [anchorOn(base, para, "e")];
    same(walk(start, [base, wrap(X), wrap(XY)]), walk(start, [base, wrap(Y), wrap(XY)]));
  });
  it("anchor path: two edits to two different paragraphs agree in either order", () => {
    const d0 = doc(P), start = anchorsOf(d0, P);
    const up = (ps: string[], i: number, t: string) => ps.map((p, k) => (k === i ? t : p));
    const E1 = "二分搜尋要先排序，再比較中間值，找不到就縮小範圍，最後回傳位置。", E2 = "圖的最短路徑可以用 Dijkstra，邊的權重不能是負數，否則改用 Bellman-Ford。";
    const afterBoth = up(up(P, 0, E1), 2, E2);
    same(walk(start, [d0, doc(up(P, 0, E1)), doc(afterBoth)]), walk(start, [d0, doc(up(P, 2, E2)), doc(afterBoth)]));
  });
  it("anchor path: an edit that loses one paragraph and an unrelated edit before it end in the same state in either order — a lost anchor has no position (mapping.ts NO_POSITION), so there is no stale span to differ", () => {
    const d0 = doc(P), start = anchorsOf(d0, P);
    const lostEdit = P[3]!.replace(/.*/, "完全不同的內容：樹狀結構與遞迴走訪，先序、中序、後序三種順序各有用途。");
    const upstream = P[0]! + "多加了幾個字。";
    const withEdits = (a: boolean, b: boolean) => doc(P.map((p, i) => (i === 0 && a ? upstream : i === 3 && b ? lostEdit : p)));
    const lostFirst = walk(start, [d0, withEdits(false, true), withEdits(true, true)]);
    const shiftFirst = walk(start, [d0, withEdits(true, false), withEdits(true, true)]);
    same(lostFirst, shiftFirst);
  });
});
