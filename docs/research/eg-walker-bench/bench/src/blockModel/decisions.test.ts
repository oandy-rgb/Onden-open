// 三條行為（block-model.md 第 0.1 節；PR 留言轉述業主看過後回「可以」），各一個固定案例、一個隨機測試、一個會讓它紅的做壞版。
// 重播隨機測試：BLOCK_SEED=<種子> BLOCK_N=1 npm run test:block
import test from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { makeRng, type Rng } from "../prng.js";
import { blocksOf } from "./blocks.js";
import { Replica } from "./editor.js";
import { openPairs, type Variant } from "./model.js";

const N = Number(process.env.BLOCK_N ?? 1000);
const BASE = Number(process.env.BLOCK_SEED ?? randomInt(1, 2 ** 31 - N));

const blocks = (body: string) => { const l = body.split("\n"); return blocksOf(l).filter((b) => b.kind !== "blank").map((b) => l.slice(b.from, b.to + 1).join("\n")); };
function setup(doc: string, n: number, variant: Variant) {
  const f = new Replica("base", variant);
  const base = f.base(doc);
  return Array.from({ length: n }, (_, i) => { const r = new Replica(`n${i}`, variant); r.receive(base); return r; });
}
const sync = (...rs: Replica[]) => { for (let k = 0; k < 2; k++) for (const a of rs) for (const b of rs) for (const c of a.log) b.receive(c); };
/** 一篇幾個段落，字都不同。 */
const paragraphs = (rng: Rng) => Array.from({ length: 2 + rng.int(4) }, (_, i) => "abcde"[i]!.repeat(2 + rng.int(3)));
const endOf = (doc: readonly string[], k: number) => doc.slice(0, k + 1).join("\n\n").length;
const moveTarget = (rng: Rng, n: number, k: number) => (k + 1 + rng.int(n - 1)) % n;
/** 把字串切成隨機幾次存檔。 */
const chunks = (rng: Rng, s: string) => { const out: string[] = [""]; for (const ch of s) { out[out.length - 1] += ch; if (rng.chance(0.5)) out.push(""); } return out.filter(Boolean); };

// 每個案例回傳 null＝符合；否則說明哪裡不符。
type Trial = (rng: Rng, variant: Variant) => string | null;

/** 1. 併兩行對上搬走其中一行：搬動為準，留標記。 */
const joinVsMove: Trial = (rng, variant) => {
  const doc = paragraphs(rng);
  const [a, b] = setup(doc.join("\n\n"), 2, variant);
  const k = rng.int(doc.length), j = moveTarget(rng, doc.length, k);
  const joinAt = k === 0 ? 0 : k === doc.length - 1 ? k - 1 : k - rng.int(2); // 和上一段或下一段併
  a!.clock = rng.int(9); b!.clock = rng.int(9);
  a!.move(k, j);
  b!.splice(endOf(doc, joinAt), 2, "");
  sync(a!, b!);
  const want = doc.filter((_, i) => i !== k);
  want.splice(j, 0, doc[k]!);
  if (JSON.stringify(blocks(a!.body())) !== JSON.stringify(want)) return `${JSON.stringify(blocks(a!.body()))}，預期 ${JSON.stringify(want)}`;
  if (a!.state().keptBreaks().length === 0) return "沒有標記";
  return a!.body() === b!.body() ? null : "兩台不同";
};

/** 2. 在有衝突的段落打字：標記留著，直到按「解決」。 */
const typingKeepsMark: Trial = (rng, variant) => {
  const doc = paragraphs(rng);
  const [a, b] = setup(doc.join("\n\n"), 2, variant);
  const k = rng.int(doc.length), start = endOf(doc, k) - doc[k]!.length;
  a!.clock = rng.int(9); b!.clock = rng.int(9);
  a!.splice(start + rng.int(doc[k]!.length + 1), 0, "X");
  b!.splice(start + rng.int(doc[k]!.length + 1), 0, "Y");
  sync(a!, b!);
  const open = () => openPairs(a!.state()).length;
  if (open() !== 1) return `一開始衝突 ${open()} 個`;
  for (let i = 1 + rng.int(4); i > 0; i--) {
    const body = a!.body();
    const to = blocks(body).slice(0, k + 1).join("\n\n").length;
    a!.splice(to - rng.int(2), 0, "z");
    if (open() !== 1) return "打字之後衝突標記不見了";
  }
  const shown = a!.body();
  a!.resolve(k);
  sync(a!, b!);
  if (open() !== 0) return "按了解決還在";
  return a!.body() === shown && b!.body() === shown ? null : "解決改了畫面";
};

/** 3. 普通段落後面新打的一段，那個段落同時被搬走：新段留在原地（打字不管分幾次存）。 */
const newParagraphStays: Trial = (rng, variant) => {
  const doc = paragraphs(rng);
  const devices = 2 + rng.int(2);
  const [w, ...movers] = setup(doc.join("\n\n"), devices + 0, variant);
  const k = rng.int(doc.length);
  for (const m of movers) { m.clock = rng.int(9); m.move(k, moveTarget(rng, doc.length, k)); }
  let at = endOf(doc, k);
  const parts = chunks(rng, "\n\nnew words");
  for (const p of parts) { w!.splice(at, 0, p); at += p.length; }
  sync(w!, ...movers);
  const got = blocks(w!.body()).filter((x) => x !== doc[k]);
  const want = [...doc.slice(0, k), "new words", ...doc.slice(k + 1)];
  if (JSON.stringify(got) !== JSON.stringify(want)) return `分成 ${JSON.stringify(parts)}：${JSON.stringify(blocks(w!.body()))}，除了搬走的那段應是 ${JSON.stringify(want)}`;
  return movers.every((m) => m.body() === w!.body()) ? null : "各台不同";
};

const CASES: Array<[string, Trial, Variant]> = [
  ["併段對上搬移：搬動為準、有標記", joinVsMove, "joinBeatsMove"],
  ["衝突段落打字：標記留到按解決", typingKeepsMark, "autoResolve"],
  ["後面新打的一段：留在原地", newParagraphStays, "followNewParagraph"],
];

for (const [name, trial, broken] of CASES) {
  test(`${name}（隨機 ${N} 個，種子 ${BASE}）`, () => {
    for (let seed = BASE; seed < BASE + N; seed++) assert.equal(trial(makeRng(seed), "ok"), null, `種子 ${seed}`);
  });
  test(`反向對照 ${broken}：「${name}」變紅`, () => {
    for (let seed = 1; seed <= 500; seed++) if (trial(makeRng(seed), broken) !== null) return;
    assert.fail("500 個種子都沒紅");
  });
}

test("固定案例：併段對上搬移", () => {
  const [a, b] = setup("aa\n\nbb\n\ncc", 2, "ok");
  a!.move(1, 2); b!.splice(2, 2, ""); sync(a!, b!);
  assert.deepEqual(blocks(a!.body()), ["aa", "cc", "bb"]);
  assert.ok(a!.state().keptBreaks().length > 0);
});

test("固定案例：衝突段落打字，標記留著", () => {
  const [a, b] = setup("ab\n\ncd", 2, "ok");
  a!.clock = 1; b!.clock = 9;
  a!.splice(1, 0, "X"); b!.splice(2, 0, "Y"); sync(a!, b!);
  a!.splice(3, 0, "!");
  assert.equal(a!.body(), "abY!\n\ncd");
  assert.equal(openPairs(a!.state()).length, 1);
});

test("固定案例：後面新打的一段留在原地；同一段往下打的一行跟著走", () => {
  for (const [typed, want] of [["\n\nnew", ["new", "bb", "cc", "aa"]], ["\nmore", ["bb", "cc", "aa\nmore"]]] as const) {
    const [a, b] = setup("aa\n\nbb\n\ncc", 2, "ok");
    a!.move(0, 2); b!.splice(2, 0, typed); sync(a!, b!);
    assert.deepEqual(blocks(a!.body()), want);
  }
});
