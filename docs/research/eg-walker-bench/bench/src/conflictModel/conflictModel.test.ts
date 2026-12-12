// 內文衝突層的性質測試（規則：../../../conflict-model.md；結果：../../../conflict-model-findings.md）。
// 執行：npm run test:conflict。每次用新的隨機起始種子並印出；重播：CONFLICT_SEED=<種子> CONFLICT_N=1 npm run test:conflict。
// 紅了是發現：照實寫進 findings，不要放寬性質讓它變綠。
import test from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { Node } from "./model.js";
import { describe as describeScenario, genScenario, paragraphCase, runScenario, shrink, type Failure, type Prop, type Stats } from "./scenario.js";
import type { Variant } from "./model.js";
import type { PatchOp } from "../types.js";

const N = Number(process.env.CONFLICT_N ?? 1000);
const BASE = process.env.CONFLICT_SEED !== undefined ? Number(process.env.CONFLICT_SEED) : randomInt(1, 2 ** 31 - 2 * N);
const CONTROL_SEEDS = Number(process.env.CONFLICT_CONTROL_N ?? 300);
const replayHint = (seed: number) => `CONFLICT_SEED=${seed} CONFLICT_N=1 npm run test:conflict`;
console.log(`[conflict] 起始種子 ${BASE}，種子 ${BASE}..${BASE + N - 1}（共 ${N} 個）`);

// ---- 隨機情境：一次跑完，P1–P5 各自看結果 ----

const t0 = Date.now();
const firstFail = new Map<Prop, { seed: number; f: Failure }>();
const failCount = new Map<Prop, number>();
const total: Stats = { changes: 0, conflictsSeen: 0, reverts: 0, partialChecks: 0, done: {}, newWhileOpen: 0, partialStops: 0 };
for (let seed = BASE; seed < BASE + N; seed++) {
  const r = runScenario(genScenario(seed), "ok");
  for (const f of r.failures) {
    failCount.set(f.prop, (failCount.get(f.prop) ?? 0) + 1);
    if (!firstFail.has(f.prop)) firstFail.set(f.prop, { seed, f });
  }
  const s = r.stats;
  total.changes += s.changes; total.conflictsSeen += s.conflictsSeen; total.reverts += s.reverts;
  total.partialChecks += s.partialChecks; total.newWhileOpen += s.newWhileOpen; total.partialStops += s.partialStops;
  for (const [k, v] of Object.entries(s.done)) total.done[k as keyof Stats["done"]] = (total.done[k as keyof Stats["done"]] ?? 0) + v!;
}
console.log(`[conflict] ${N} 個種子 ${Date.now() - t0} ms；修改 ${total.changes}、衝突（配對）${total.conflictsSeen}、反向修改 ${total.reverts}、` +
  `中間狀態比對 ${total.partialChecks}、未解前又多一個衝突 ${total.newWhileOpen}、只同步一部分就停 ${total.partialStops}`);
console.log(`[conflict] 實際做了的操作：${Object.entries(total.done).map(([k, v]) => `${k} ${v}`).join("、")}`);

function report(prop: Prop): string {
  const ff = firstFail.get(prop)!;
  const small = shrink(genScenario(ff.seed), "ok", prop);
  const again = runScenario(small, "ok").failures.find((f) => f.prop === prop);
  return `${prop} 紅了：${failCount.get(prop)} / ${N} 個種子；第一個種子 ${ff.seed}（重播：${replayHint(ff.seed)}）\n` +
    `縮小後的情境：\n${describeScenario(small)}\n原因：${(again ?? ff.f).msg}`;
}

const PROPS: Array<[Prop, string]> = [
  ["P1", "收斂：拿到同一組修改的節點，文字、衝突、反向修改完全相同（含只同步一部分的中間狀態）"],
  ["P2", "順序無關：同一組修改換送達順序與批次，結果相同"],
  ["P3", "輸的不丟：每個衝突的輸方當時的完整內文能從歷史逐字還原"],
  ["P4", "解決後一致：解決修改送到所有節點後衝突消失、文字相同"],
  ["P5", "不重複撤銷：每個輸方合併後恰好一筆反向修改"],
];
for (const [prop, title] of PROPS) {
  test(`${prop} ${title}（${N} 個種子）`, () => {
    if (firstFail.has(prop)) assert.fail(report(prop));
  });
}
test(`沒有引擎例外（${N} 個種子）`, () => {
  if (firstFail.has("例外")) assert.fail(report("例外"));
});
test("隨機情境真的走到每一種操作", { skip: N < 100 && "種子太少（重播單一種子時不檢查覆蓋率）" }, () => {
  for (const k of ["ins", "del", "move", "split", "join", "fork", "editConflict", "resolve", "sync", "syncPart"] as const) {
    assert.ok((total.done[k] ?? 0) > 0, `${k} 一次都沒做到`);
  }
  assert.ok(total.newWhileOpen > 0, "沒有出現「衝突未解前又產生新衝突」");
  assert.ok(total.partialStops > 0, "沒有出現只同步一部分的中間狀態");
  assert.ok(total.reverts > 0 && total.conflictsSeen > 0);
});

// ---- P6：不同段落不衝突、同一段落衝突（兩個送達方向都測） ----

test(`P6 不同段落不衝突、兩邊都生效；同一段落有衝突（${N} 個種子 × 兩種 × 兩個方向）`, () => {
  for (let seed = BASE; seed < BASE + N; seed++) for (const same of [false, true]) for (const dir of [0, 1] as const) {
    const r = paragraphCase(seed, same, dir);
    assert.ok(r.ok, `P6 種子 ${seed}（${same ? "同一段落" : "不同段落"}，先 n${dir} 送）：${r.why}`);
  }
});

// ---- 反向對照：故意做壞的變體一定要讓測試紅 ----

const CONTROLS: Array<[Variant, string]> = [
  ["localRevertId", "(a) 反向修改用本機遞增編號"],
  ["arrivalLater", "(b) 「較晚」用收到的順序"],
  ["staleRevert", "(c) 反向修改補回刪掉的字時忽略之後的並行修改"],
];
for (const [variant, title] of CONTROLS) {
  test(`反向對照 ${title}：性質測試會紅`, () => {
    const caught = new Map<Prop, number>();
    let first: { seed: number; f: Failure } | null = null;
    for (let seed = BASE; seed < BASE + CONTROL_SEEDS; seed++) {
      for (const f of runScenario(genScenario(seed), variant).failures) {
        caught.set(f.prop, (caught.get(f.prop) ?? 0) + 1);
        first ??= { seed, f };
      }
    }
    console.log(`[conflict] 反向對照 ${title}：${CONTROL_SEEDS} 個種子裡紅的性質 ${[...caught].map(([p, n]) => `${p}×${n}`).join("、") || "（沒有）"}` +
      (first ? `；第一個種子 ${first.seed}` : ""));
    assert.ok(first, `${title} 應該至少讓一條性質紅`);
  });
}

// ---- 最小例子 ----

const ins = (pos: number, s: string): PatchOp[] => [...s].map((ch, i) => [pos + i, 0, ch]);
function twoNodes(base: string) {
  const a = new Node("n0"), b = new Node("n1");
  b.add(a.local("user", ins(0, base)));
  return { a, b };
}
const sendAll = (from: Node, to: Node) => { for (const c of from.order) if (!to.has(c.id)) { to.add(c); to.settle(); } };

test("最小例子：同一段兩邊加字，較晚的留下；兩台各自產生的反向修改是同一筆", () => {
  const { a, b } = twoNodes("ab\ncd");
  a.clock = 1; b.clock = 5;
  const x = a.local("user", ins(1, "X")); // n0：aXb
  const y = b.local("user", ins(2, "Y")); // n1：abY，較晚
  // 兩台各自收到對方的修改、各自產生反向修改，再互送
  a.add(y); a.settle();
  b.add(x); b.settle();
  const rid = `~r/${x.agent}#${x.seq}`;
  assert.deepEqual(a.revertsOf(x.id), [rid]);
  assert.deepEqual(b.revertsOf(x.id), [rid]);
  sendAll(a, b); sendAll(b, a);
  assert.equal(a.derive().state.text, "abY\ncd");
  assert.equal(JSON.stringify(a.derive().state), JSON.stringify(b.derive().state));
  assert.deepEqual(a.derive().state.conflicts, [{ id: `${x.id}|${y.id}`, winner: y.id, loser: x.id }]);
});

test("最小例子：一邊拆段、另一邊改後半——仍算同一段落（拆段不切段）", () => {
  const { a, b } = twoNodes("abcd\nef");
  a.local("user", ins(2, "\n")); // ab / cd
  b.local("user", ins(4, "Z")); // abcdZ
  sendAll(a, b); sendAll(b, a);
  assert.equal(a.derive().state.conflicts.length, 1);
});

test("最小例子：一邊併段、另一邊改下一行——算同一段落（併段碰到前後兩段）", () => {
  const { a, b } = twoNodes("ab\ncd\nef");
  a.local("user", [[2, 1, ""]]); // abcd / ef
  b.local("user", ins(4, "Z")); // ab / cZd / ef
  sendAll(a, b); sendAll(b, a);
  assert.equal(a.derive().state.conflicts.length, 1);
  const { a: a2, b: b2 } = twoNodes("ab\ncd\nef");
  a2.local("user", [[2, 1, ""]]);
  b2.local("user", ins(7, "Z")); // 第三行
  sendAll(a2, b2); sendAll(b2, a2);
  assert.equal(a2.derive().state.conflicts.length, 0);
});

test("發現：兩邊刪掉同一個字時，輸方的反向修改把字補回來，內文不等於勝方看到的內文", () => {
  // 規則 R6「它刪的字補回來」沒有看勝方是不是也刪了同一個字。這個測試記錄目前模型的行為（不是期望的行為），
  // 見 conflict-model-findings.md 的「發現 1」。
  const { a, b } = twoNodes("abc");
  a.clock = 1; b.clock = 5;
  const x = a.local("user", [[1, 1, ""]]); // ac
  const y = b.local("user", [[1, 1, ""]]); // ac，較晚
  sendAll(a, b); sendAll(b, a);
  const s = a.derive().state;
  assert.deepEqual(s.conflicts.map((c) => c.loser), [x.id]);
  void y;
  assert.equal(s.text, "abc", "勝方看到的是 ac，合併後卻是 abc：b 被輸方的反向修改補回來了");
});

test("發現 1 的範圍：只有一對衝突（各一個單字編輯）時，內文≠勝方當時內文的情形全都是「兩邊刪同一個字」", () => {
  let tot = 0, bad = 0, badOther = 0;
  for (let seed = BASE; seed < BASE + N; seed++) {
    let s = seed >>> 0;
    const rnd = (n: number) => { s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0; return s % n; };
    const base = Array.from({ length: 3 + rnd(5) }, () => "abcdef"[rnd(6)]).join("");
    const { a, b } = twoNodes(base);
    a.clock = rnd(5); b.clock = rnd(5);
    const ed = (nd: Node, tag: string) => {
      const t = nd.derive().state.text;
      return rnd(2) === 0 ? nd.local("user", [[rnd(t.length), 1, ""]]) : nd.local("user", ins(rnd(t.length + 1), tag));
    };
    const x = ed(a, "X"), y = ed(b, "Y");
    const ta = a.derive().state.text, tb = b.derive().state.text;
    sendAll(a, b); sendAll(b, a);
    const st = a.derive().state;
    if (st.conflicts.length !== 1) continue;
    tot++;
    const want = st.conflicts[0]!.winner === x.id ? ta : tb;
    if (st.text === want) continue;
    bad++;
    const sameDelete = x.ops[0]![1] > 0 && JSON.stringify(x.ops) === JSON.stringify(y.ops);
    if (!sameDelete) badOther++;
  }
  console.log(`[conflict] 發現 1：${tot} 個單一衝突裡 ${bad} 個內文≠勝方當時內文（其中非「兩邊刪同一字」的 ${badOther} 個）`);
  assert.equal(badOther, 0, "出現了「兩邊刪同一字」以外的情形：要寫進 findings");
});

test("發現：連鎖輸會撤掉勝方的祖先——勝方看到的字在合併後不見了", () => {
  // n0 打 X（x）並傳給 n2；n1 同時打 Y（y，比 x 晚）；n2 在 X 後面打 Z（z，最晚，接在 x 之後）。
  // x 輸給 y、y 輸給 z：x、y 都被撤，z 留下。z 的作者看到 aXZb，合併後卻是 aZb。見 findings 的「發現 2」。
  const a = new Node("n0"), b = new Node("n1"), c = new Node("n2");
  const base = a.local("user", ins(0, "ab"));
  b.add(base); c.add(base);
  a.clock = 1; b.clock = 3; c.clock = 5;
  const x = a.local("user", ins(1, "X"));
  c.add(x); c.settle();
  const y = b.local("user", ins(1, "Y"));
  const z = c.local("user", ins(2, "Z"));
  assert.equal(c.derive().state.text, "aXZb");
  for (let k = 0; k < 2; k++) for (const p of [a, b, c]) for (const q of [a, b, c]) if (p !== q) sendAll(p, q);
  const s = a.derive().state;
  assert.deepEqual(s.conflicts.map((cf) => [cf.winner, cf.loser]), [[y.id, x.id], [z.id, y.id]]);
  assert.equal(s.text, "aZb");
  assert.equal(JSON.stringify(b.derive().state), JSON.stringify(s));
});
