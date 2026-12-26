// 提案裡講到的行為，各一個看得懂的例子（含舊衝突層的兩個反例，和模型做不到的事）。
import test from "node:test";
import assert from "node:assert/strict";
import { Replica } from "./editor.js";
import { bodyOf, makeRef, openPairs, replay, resolveRef, shownChars, overriddenMoves, type Change, type Ref, type Variant } from "./model.js";

function setup(text: string, n = 2, variant: Variant = "ok") {
  const founder = new Replica("base", variant);
  const base = founder.base(text);
  return Array.from({ length: n }, (_, i) => { const r = new Replica(`n${i}`, variant); r.receive(base); return r; });
}
const sync = (...rs: Replica[]) => { for (let k = 0; k < 2; k++) for (const a of rs) for (const b of rs) for (const c of a.log) b.receive(c); };
const conflicts = (r: Replica) => openPairs(r.state()).length;
function ref(r: Replica, block: number): Ref { const st = r.state(); return makeRef(st, shownChars(st), block); }
function target(r: Replica, x: Ref): string {
  const st = r.state();
  const t = resolveRef(st, shownChars(st), x);
  return t.state === "lost" ? "lost" : `${t.state}: ${bodyOf(st.str(t.chars))}`;
}
const at = (r: Replica, needle: string) => r.body().indexOf(needle);

const DOC = "intro\n\n![p](u)\n\n|x|\n|y|";

test("拖圖片，另一台同時改圖片的說明：改到的字跟著圖片走，沒有衝突", () => {
  const [a, b] = setup(DOC);
  a!.move(1, 2);
  b!.splice(at(b!, "p]") + 1, 0, "hoto");
  sync(a!, b!);
  assert.equal(a!.body(), "intro\n\n|x|\n|y|\n\n![photo](u)");
  assert.equal(b!.body(), a!.body());
  assert.equal(conflicts(a!), 0);
});

test("搬表格，另一台同時加一列：新的一列跟著表格走", () => {
  const [a, b] = setup(DOC);
  a!.move(2, 0);
  b!.splice(b!.body().length, 0, "\n|z|");
  sync(a!, b!);
  assert.match(a!.body(), /^\n\|x\|\n\|y\|\n\|z\|\n/);
});

test("兩台把同一張圖片搬到不同地方：只有一張，在較晚那台放的地方", () => {
  const [a, b] = setup(DOC);
  a!.clock = 1; b!.clock = 9;
  a!.move(1, 2); // 到最後
  b!.move(1, 0); // 到最前（較晚）
  sync(a!, b!);
  assert.equal(a!.body().split("![p](u)").length, 2);
  // 拖到最前面時，區塊帶著它的空行過去：最上面多一個空行。
  assert.ok(a!.body().startsWith("\n![p](u)\n"));
});

test("互相搬到對方後面：兩塊都在、各一份（沒有環）", () => {
  const [a, b] = setup("A\n\nB\n\nC");
  a!.move(0, 1); // A 放到 B 後面
  b!.move(1, 0); // B 放到 A 前面（相對 A 是搬到另一側）
  sync(a!, b!);
  assert.deepEqual(a!.body().split("\n").filter(Boolean).sort(), ["A", "B", "C"]);
});

test("剪下之後、貼上之前，另一台改了被剪的段落：貼上的是改過的版本", () => {
  const [a, b] = setup("one\n\ntwo\n\nthree");
  const cut = a!.cut(1);
  b!.splice(at(b!, "two") + 3, 0, " more");
  sync(a!, b!);
  a!.paste(cut, 2);
  sync(a!, b!);
  assert.deepEqual(a!.body().split("\n").filter(Boolean), ["one", "three", "two more"]);
  assert.equal(conflicts(a!), 0, "貼上之後，剪下不再算刪除");
});

test("舊模型發現 1：兩邊刪同一個字，不會補回來", () => {
  const [a, b] = setup("abc");
  a!.splice(1, 1, "");
  b!.splice(1, 1, "");
  sync(a!, b!);
  assert.equal(conflicts(a!), 1);
  assert.equal(a!.body(), "ac");
});

test("舊模型發現 2：連鎖輸不會撤掉勝方的祖先", () => {
  const [a, b, c] = setup("ab", 3);
  a!.clock = 1; b!.clock = 3; c!.clock = 5;
  const x = a!.splice(1, 0, "X");
  c!.receive(x);
  b!.splice(1, 0, "Y");
  c!.splice(2, 0, "Z");
  sync(a!, b!, c!);
  assert.equal(a!.body(), "aXZb");
});

test("衝突開著時在那一段打字：打什麼看到什麼，衝突還開著，按解決才關；兩台看到一樣", () => {
  const [a, b] = setup("ab\n\ncd");
  a!.clock = 1; b!.clock = 9;
  a!.splice(1, 0, "X");
  b!.splice(2, 0, "Y");
  sync(a!, b!);
  assert.equal(a!.body(), "abY\n\ncd");
  assert.equal(conflicts(a!), 1);
  a!.splice(3, 0, "!");
  assert.equal(a!.body(), "abY!\n\ncd");
  assert.equal(conflicts(a!), 1);
  sync(a!, b!);
  assert.equal(b!.body(), "abY!\n\ncd");
  b!.resolve(0);
  sync(a!, b!);
  assert.equal(conflicts(a!), 0);
  assert.equal(a!.body(), "abY!\n\ncd");
});

test("輸方刪掉、勝方留著的字，畫面上照樣在；在它後面打字要先把刪除取消，身分不變", () => {
  const [a, b] = setup("abcd\n\nz");
  a!.clock = 1; b!.clock = 9;
  a!.splice(2, 2, ""); // ab（輸）
  b!.splice(0, 0, "Q"); // Qabcd（勝）
  sync(a!, b!);
  assert.equal(a!.body(), "Qabcd\n\nz");
  a!.splice(5, 0, "!");
  assert.equal(a!.body(), "Qabcd!\n\nz");
  sync(a!, b!);
  assert.equal(b!.body(), "Qabcd!\n\nz");
});

test("在別的段落打字不影響衝突", () => {
  const [a, b] = setup("ab\n\ncd");
  a!.splice(1, 0, "X");
  b!.splice(2, 0, "Y");
  sync(a!, b!);
  const before = a!.body();
  a!.splice(before.length, 0, "!");
  assert.equal(a!.body(), before + "!");
  assert.equal(conflicts(a!), 1);
});

test("兩台各自在衝突的段落打字：是一個新衝突，只顯示較晚那台的段落，不會重複兩份", () => {
  const [a, b] = setup("ab\n\ncd");
  a!.splice(1, 0, "X");
  b!.splice(2, 0, "Y");
  sync(a!, b!);
  a!.clock = 20; b!.clock = 30;
  a!.splice(0, 0, "1");
  b!.splice(0, 0, "2");
  const later = b!.body();
  sync(a!, b!);
  assert.equal(a!.body(), later);
  assert.ok(conflicts(a!) >= 1);
});

test("併段碰上搬移：搬移贏，沒有併（模型的取捨，不顯示衝突）", () => {
  const [a, b] = setup("aa\n\nbb\n\ncc");
  a!.move(1, 2);
  b!.splice(2, 2, ""); // bb 併到 aa 後面
  sync(a!, b!);
  assert.deepEqual(a!.body().split("\n").filter(Boolean), ["aa", "cc", "bb"]);
});

test("引用：拆段、搬移、整段改寫", () => {
  const [a] = setup("hello world\n\nother");
  const r = ref(a!, 0);
  a!.splice(5, 1, "\n\n");
  assert.equal(target(a!, r), "sure: hello");
  a!.move(0, 2);
  assert.equal(target(a!, r), "sure: hello");
  const [b] = setup("hello\n\nother");
  const r2 = ref(b!, 0);
  b!.splice(0, 5, "HELLO"); // 整段改寫＝全是新字
  assert.equal(target(b!, r2), "lost");
});

test("限制：舊版只看得懂刪除加插入，同時有人改被搬的段落時，算出來的文字和新版不同（所以要升資料形狀）", () => {
  // 舊版＝同一份歷史，但搬移當成打新字（moveAsCopy）。
  const run = (variant: Variant) => {
    const [a, b] = setup("one\n\ntwo", 2, variant);
    a!.move(0, 1);
    b!.splice(3, 0, "!");
    sync(a!, b!);
    const changes: Change[] = a!.log;
    const st = replay(changes, variant);
    return bodyOf(st.str(st.mergedChars()));
  };
  assert.notEqual(run("moveAsCopy"), run("ok"));
  // 沒有同時修改時兩版相同。
  const solo = (variant: Variant) => { const [a] = setup("one\n\ntwo", 1, variant); a!.move(0, 1); return a!.body(); };
  assert.equal(solo("moveAsCopy").replace(/\n+/g, "\n"), solo("ok").replace(/\n+/g, "\n"));
});

test("在別人正在改的段落後面加一個新段落：不算衝突，兩邊都看得到", () => {
  for (const [first, second] of [[1, 9], [9, 1]] as const) {
    const [a, b] = setup("aa\n\nbb");
    a!.clock = first; b!.clock = second;
    a!.splice(2, 0, "\n\nnew");
    b!.splice(0, 0, "Z");
    sync(a!, b!);
    assert.equal(a!.body(), "Zaa\n\nnew\n\nbb");
    assert.equal(conflicts(a!), 0);
  }
  // 做壞版（第一版的規則：打在誰後面就算碰到誰）：會報一個不存在的衝突。
  const [a, b] = setup("aa\n\nbb", 2, "touchByPosition");
  a!.clock = 1; b!.clock = 9;
  a!.splice(2, 0, "\n\nnew");
  b!.splice(0, 0, "Z");
  sync(a!, b!);
  assert.equal(conflicts(a!), 1);
});

test("限制：緊接著同一段往下打一行（沒有空行）是同一段：有衝突，畫面只顯示較晚那台的版本", () => {
  const [a, b] = setup("aa\n\nbb");
  a!.clock = 1; b!.clock = 9;
  a!.splice(2, 0, "\nmore");
  b!.splice(0, 0, "Z");
  sync(a!, b!);
  assert.equal(a!.body(), "Zaa\n\nbb");
  assert.equal(conflicts(a!), 1);
});

test("打進搬過去的區塊的字，不會被另一台較早的搬移拉走（沒有性質抓得到這條，只有這個例子）", () => {
  const run = (variant: Variant) => {
    const [a, b] = setup("aa\n\nbb\n\ncc", 2, variant);
    b!.clock = 1; a!.clock = 9;
    b!.move(0, 1);
    a!.move(0, 2); // 較晚
    a!.splice(a!.body().indexOf("aa") + 2, 0, "X");
    sync(a!, b!);
    return a!.body();
  };
  assert.match(run("ok"), /aaX/);
  assert.doesNotMatch(run("noRankInherit"), /aaX/);
});

test("併段撞上搬移：沒生效的併段由修改集合算得出來（畫面可放小標記），那筆修改還在歷史裡", () => {
  const [a, b] = setup("aa\n\nbb\n\ncc");
  a!.move(1, 2);
  const join = b!.splice(2, 2, "");
  assert.deepEqual(b!.state().keptBreaks(), []);
  sync(a!, b!);
  const kept = a!.state().keptBreaks();
  assert.ok(kept.length > 0 && kept.every((k) => k.by.includes(join.id)));
  assert.deepEqual(kept, b!.state().keptBreaks());
  assert.ok(a!.log.some((c) => c.id === join.id));
});

test("拖標題＝整個小節一起搬；同時加進那一節的段落跟著走", () => {
  const [a, b] = setup("## a\n\nx\n\n## b\n\ny");
  a!.move(0, 2, true);
  b!.splice(b!.body().indexOf("x") + 1, 0, "\n\nmore");
  sync(a!, b!);
  assert.deepEqual(a!.body().split("\n").filter(Boolean), ["## b", "y", "## a", "x", "more"]);
});

test("兩台把同一塊搬到不同地方：較早那台收到「你的搬移被蓋過」，每台算出一樣；看過之後再搬不算", () => {
  const [a, b] = setup("aa\n\nbb\n\ncc");
  a!.clock = 1; b!.clock = 9;
  const early = a!.move(0, 2);
  const late = b!.move(0, 1);
  assert.deepEqual(overriddenMoves(a!.state()), []);
  sync(a!, b!);
  const told = overriddenMoves(a!.state()).map((t) => [t.move, t.by]);
  assert.deepEqual(told, [[early.id, late.id]]);
  assert.deepEqual(overriddenMoves(b!.state()).map((t) => [t.move, t.by]), told);
  const [c] = setup("aa\n\nbb\n\ncc", 1);
  c!.move(0, 2); c!.move(2, 0);
  assert.deepEqual(overriddenMoves(c!.state()), []);
});
