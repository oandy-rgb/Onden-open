// P3b：寫的人記下「獨立新段」，搬移只帶走「接著寫」的字。打字切成幾次存檔的所有切法都試。
// ok＝現在的規則（之後的存檔可以補記）；detachEager／detachStrict＝試過、不成立的記法；followNewParagraph＝舊規則。
import test from "node:test";
import assert from "node:assert/strict";
import { Replica } from "./editor.js";
import { blocksOf } from "./blocks.js";
import type { Variant } from "./model.js";

/** 有字的區塊，照順序。 */
const blocks = (body: string) => { const l = body.split("\n"); return blocksOf(l).filter((b) => b.kind !== "blank").map((b) => l.slice(b.from, b.to + 1).join("\n")); };
/** 字串切成幾次存檔的所有切法。 */
const chunkings = (s: string): string[][] => (s === "" ? [[]] : Array.from({ length: s.length }, (_, i) => chunkings(s.slice(i + 1)).map((r) => [s.slice(0, i + 1), ...r])).flat());

interface Case { name: string; doc: string[]; typed: string; own: boolean }
const CASES: Case[] = [
  { name: "另起新段", doc: ["aa", "bb", "cc"], typed: "\n\nnew", own: true },
  { name: "表格加一列", doc: ["|x|", "bb", "cc"], typed: "\n|z|", own: false },
  { name: "清單加一項", doc: ["- a", "bb", "cc"], typed: "\n- z", own: false },
  { name: "同段加一行", doc: ["aa", "bb", "cc"], typed: "\nmore", own: false },
  { name: "同段加字", doc: ["aa", "bb", "cc"], typed: " tail", own: false },
];

/** n0 拖一個區塊，n1 同時在那個區塊後面打字（分幾次存）。回傳：切法 × 搬法裡有幾個結果不是預期。 */
function run(c: Case, variant: Variant, pieces: (parts: string[]) => boolean = () => true) {
  let total = 0, wrong = 0, first = "";
  for (const parts of chunkings(c.typed).filter(pieces)) for (let k = 0; k < c.doc.length; k++) for (let j = 0; j < c.doc.length; j++) {
    if (j === k) continue;
    const founder = new Replica("base", variant);
    const base = founder.base(c.doc.join("\n\n"));
    const a = new Replica("n0", variant), b = new Replica("n1", variant);
    a.receive(base); b.receive(base);
    a.move(k, j);
    let at = c.doc.slice(0, k + 1).join("\n\n").length;
    for (const p of parts) { b.splice(at, 0, p); at += p.length; }
    for (const x of b.log) a.receive(x);
    // 預期：接著寫＝字跟著那一塊；另起新段＝那一塊搬走，新段留在原本前後鄰居之間。
    const moved = c.doc.map((t, i) => (i === k && !c.own ? t + c.typed : t));
    const rest = moved.filter((_, i) => i !== k);
    rest.splice(j, 0, moved[k]!);
    let want = blocks(rest.join("\n\n"));
    if (c.own) {
      const others = c.doc.filter((_, i) => i !== k);
      const prev = k === 0 ? -1 : others.indexOf(c.doc[k - 1]!);
      const stay = [...others.slice(0, prev + 1), "new", ...others.slice(prev + 1)];
      // 搬走的那塊放到第 j 個舊區塊前面（新段是同時打的，兩個落點都算對）。
      const before = others[j];
      const i1 = before === undefined ? stay.length : stay.indexOf(before);
      want = [...stay.slice(0, i1), c.doc[k]!, ...stay.slice(i1)];
      const alt = before === undefined ? want : (() => { const s = [...stay]; const i2 = j === 0 ? 0 : s.indexOf(others[j - 1]!) + 1; s.splice(i2, 0, c.doc[k]!); return s; })();
      if (JSON.stringify(blocks(a.body())) === JSON.stringify(alt)) want = alt;
    }
    total++;
    if (JSON.stringify(blocks(a.body())) !== JSON.stringify(want)) {
      wrong++;
      first ||= `搬 ${k}→${j}，分成 ${JSON.stringify(parts)}，結果 ${JSON.stringify(blocks(a.body()))}，預期 ${JSON.stringify(want)}`;
    }
  }
  return { total, wrong, first };
}

const oneSave = (p: string[]) => p.length === 1;
for (const variant of ["followNewParagraph", "detachEager", "detachStrict", "ok"] as const) {
  test(`獨立新段：${variant}`, () => {
    for (const c of CASES) {
      const all = run(c, variant), one = run(c, variant, oneSave);
      console.log(`[block] ${variant}｜${c.name}：一次存完錯 ${one.wrong}/${one.total}；所有切法錯 ${all.wrong}/${all.total}${all.first ? `\n[block]     例：${all.first}` : ""}`);
      assert.ok(all.total > 0);
      // 現在的規則：所有切法全對。舊規則：接著寫全對。其他記法：一次存完全對。
      if (variant === "ok") assert.equal(all.wrong, 0, all.first);
      else if (variant !== "followNewParagraph" || !c.own) assert.equal(one.wrong, 0, one.first);
    }
  });
}

test("獨立新段：拆段、拖整節、兩台各搬一次、舊紀錄沒有記號", () => {
  for (const variant of ["detachEager", "detachStrict", "ok"] as const) {
    const setup = (doc: string, n = 2) => { const f = new Replica("base", variant); const base = f.base(doc); return Array.from({ length: n }, (_, i) => { const r = new Replica(`n${i}`, variant); r.receive(base); return r; }); };
    const sync = (...rs: Replica[]) => { for (const a of rs) for (const b of rs) for (const x of a.log) b.receive(x); };
    // 搬移時另一台把它拆成兩段：兩半都跟著走。
    const [a, b] = setup("abcd\n\nbb");
    a!.move(0, 1); b!.splice(2, 0, "\n\n"); sync(a!, b!);
    assert.deepEqual(blocks(a!.body()), ["bb", "ab", "cd"], variant);
    // 拖整節：節尾另起的新段仍跟著走。
    const [c, d] = setup("## a\n\nx\n\n## b\n\ny");
    c!.move(0, 2, true); d!.splice(d!.body().indexOf("x") + 1, 0, "\n\nmore"); sync(c!, d!);
    assert.deepEqual(blocks(c!.body()), ["## b", "y", "## a", "x", "more"], variant);
    // 兩台各搬一次、第三台另起新段：到達順序不影響，新段不跟任何一邊走。
    const [p, q, r] = setup("aa\n\nbb\n\ncc", 3);
    p!.move(0, 1); q!.move(0, 2); r!.splice(2, 0, "\n\nnew"); sync(p!, q!, r!);
    assert.equal(p!.body(), q!.body()); assert.equal(p!.body(), r!.body());
    assert.deepEqual(blocks(p!.body()), ["new", "bb", "cc", "aa"], variant);
    // 舊紀錄（沒有 detached）：和現行規則一樣，新段跟著走。
    const [e, f] = setup("aa\n\nbb\n\ncc");
    e!.move(0, 2); const old = f!.splice(2, 0, "\n\nnew"); delete old.detached; sync(e!, f!);
    assert.deepEqual(blocks(e!.body()), ["bb", "cc", "aa", "new"], variant);
  }
});

// 「後來補記」版的反例與限制。
test("獨立新段：後來補記——另一台還沒收到補記那一筆時，空行暫時跟著走", () => {
  const f = new Replica("base", "ok");
  const base = f.base("aa\n\nbb\n\ncc");
  const a = new Replica("n0", "ok"), b = new Replica("n1", "ok");
  a.receive(base); b.receive(base);
  a.move(0, 2);
  const first = b.splice(2, 0, "\n\n");
  const second = b.splice(4, 0, "new");
  a.receive(first);
  const between = a.body();
  a.receive(second);
  assert.notEqual(between.indexOf("aa"), -1);
  assert.deepEqual(blocks(a.body()), ["new", "bb", "cc", "aa"]);
});

// 仍然不對的情形：新段不是「接在前一塊後面」打的，而是打在下一塊的開頭。記號只記換行，這些字照樣跟著下一塊走。
test("獨立新段：反例——在下一塊開頭打「新段＋空行」，搬那一塊時新段仍被帶走", () => {
  for (const variant of ["followNewParagraph", "ok"] as const) {
    const f = new Replica("base", variant);
    const base = f.base("aa\n\nbb\n\ncc");
    const a = new Replica("n0", variant), b = new Replica("n1", variant);
    a.receive(base); b.receive(base);
    a.move(1, 0); // 把 bb 搬到最前面
    b.splice(4, 0, "new\n\n"); // 游標在 bb 開頭
    for (const x of b.log) a.receive(x);
    assert.deepEqual(blocks(a.body()), ["new", "bb", "aa", "cc"], variant);
  }
});
