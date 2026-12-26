// PR 審查指出的三個錯，各一個例子（修之前紅、修之後綠），和兩處「規則弄壞了卻沒有測試變紅」的補測。
import test from "node:test";
import assert from "node:assert/strict";
import { Replica } from "./editor.js";
import { linearExtensions } from "./harness.js";
import { conflictNotes, replay, shownChars, type Variant } from "./model.js";
import { run, type RStep, type Scenario } from "./random.js";

function setup(text: string, n = 2, variant: Variant = "ok") {
  const f = new Replica("base", variant);
  const base = f.base(text);
  return Array.from({ length: n }, (_, i) => { const r = new Replica(`n${i}`, variant); r.receive(base); return r; });
}
const sync = (...rs: Replica[]) => { for (let k = 0; k < 2; k++) for (const a of rs) for (const b of rs) for (const c of a.log) b.receive(c); };

test("審查 1：打了又刪掉的換行，不會因為別台拖區塊而跑回來", () => {
  const [a, b] = setup("hello world\n\ncc");
  b!.splice(5, 0, "\n");
  b!.splice(5, 1, "");
  a!.move(0, 1);
  sync(a!, b!);
  assert.deepEqual(a!.body().split("\n").filter(Boolean), ["cc", "hello world"]);
  assert.deepEqual(a!.state().keptBreaks(), []);
});

test("審查 2：貼上只收回剪下那次的刪除，別台刪掉的字維持刪掉（不管先收到還是後收到）", () => {
  for (const receiveFirst of [true, false]) {
    const [a, b] = setup("aa\n\nbbqq\n\ncc");
    const cut = a!.cut(1);
    b!.splice(b!.body().indexOf("qq"), 2, "");
    if (receiveFirst) sync(a!, b!);
    a!.paste(cut, 2);
    sync(a!, b!);
    assert.deepEqual(a!.body().split("\n").filter(Boolean), ["aa", "cc", "bb"], `先收到=${receiveFirst}`);
  }
});

test("審查 3：衝突藏起來的字，衝突說明裡看得到", () => {
  const [a, b] = setup("aa\n\ncc");
  a!.clock = 1; b!.clock = 9;
  a!.splice(2, 0, "\n\nlong new text");
  a!.splice(a!.body().indexOf("text") + 4, 2, " ");
  b!.splice(b!.body().length, 0, "a");
  b!.splice(b!.body().length, 0, "b");
  sync(a!, b!);
  assert.equal(a!.body().includes("long new text"), false, "前提：這段被衝突畫面藏起來");
  assert.ok(a!.notes().some((n) => n.includes("long new text")), JSON.stringify(a!.notes()));
});

test("併段撞上搬移：下一塊也不會黏到不相干的段落（規則：範圍後面到下一塊開頭的換行都留住）", () => {
  const run = (variant: Variant) => {
    const [a, b] = setup("aa\n\nbb\n\ncc", 2, variant);
    a!.move(1, 0);
    b!.splice(b!.body().indexOf("bb") + 2, 2, ""); // cc 併到 bb 後面
    sync(a!, b!);
    return a!.body().replace(/^\n/, "");
  };
  assert.equal(run("ok"), "bb\n\naa\n\ncc");
  assert.notEqual(run("noEndBreak"), "bb\n\naa\n\ncc");
});

test("取消刪除算「碰到」：解決衝突（只取消刪除）和別台同時刪那些字，是一個衝突", () => {
  const run = (variant: Variant) => {
    const [a, b] = setup("abcd\n\nz", 2, variant);
    a!.clock = 1; b!.clock = 9;
    a!.splice(2, 2, "");
    b!.splice(0, 0, "Q");
    sync(a!, b!);
    b!.clock = 20; a!.clock = 30;
    a!.resolve(0);
    b!.splice(3, 2, "");
    sync(a!, b!);
    return a!.body();
  };
  assert.equal(run("ok"), "Qabcd\n\nz");
  assert.equal(run("undelNotTouch"), "Qab\n\nz");
});

test("反向對照 pasteUndoesAll：貼上收回看過的所有刪除，審查 2 的例子就把別台刪的字救回來", () => {
  const [a, b] = setup("aa\n\nbbqq\n\ncc", 2, "pasteUndoesAll");
  const cut = a!.cut(1);
  b!.splice(b!.body().indexOf("qq"), 2, "");
  sync(a!, b!);
  a!.paste(cut, 2);
  assert.match(a!.body(), /bbqq/);
});

// 審查的種子 1296（寫成明確步驟）：第三台打進表格的字，被別處（圖片那塊）的衝突藏起來，而輸的那一支後來自己也看不到它。
test("藏起來的字即使輸方後來看不到，說明裡也有（種子 1296）", () => {
  const run = (variant: Variant) => {
    const [a, b, c] = setup("ab\n\n![p](u)\n\n|x|\n|y|", 3, variant);
    a!.clock = 6; b!.clock = 5; c!.clock = 0;
    const cut = a!.cut(2);
    b!.receive(cut);
    b!.receive(a!.move(1, 0));
    const y = c!.splice(c!.body().length, 0, "y");
    b!.receive(y);
    b!.splice(1, 0, "x");
    a!.paste(cut, 1);
    a!.splice(1, 0, "x");
    sync(a!, b!, c!);
    const st = a!.state();
    const shown = new Set(shownChars(st));
    const noted = new Set(conflictNotes(st).flatMap((n) => n.chars));
    return st.mergedChars().filter((ch) => !shown.has(ch) && st.chars.get(ch)!.ch !== "\n" && !noted.has(ch)).length;
  };
  assert.equal(run("noteHeadsOnly") > 0, true);
  assert.equal(run("ok"), 0);
});

// ── 第二次審查（head 42ddd53d） ──

test("審查二 1：先存空行、交換、再在空行上打字，重播不當機", () => {
  const [a, b] = setup("aa\n\nbb\n\ncc");
  a!.move(0, 2);
  b!.splice(2, 0, "\n\n");
  sync(a!, b!);
  const before = a!.body();
  a!.splice(before.length, 0, "new");
  sync(a!, b!);
  assert.equal(a!.body(), before + "new");
  assert.equal(b!.body(), before + "new");
});

const jumps = (variant: Variant) => {
  const [a, b] = setup("aa\n\nbb", 2, variant);
  a!.splice(a!.body().length, 0, "\n");
  b!.move(1, 0);
  b!.splice(b!.body().indexOf("bb") + 2, 0, "\n\n");
  sync(a!, b!);
  const before = a!.body();
  const at = before.indexOf("bb") + 4; // bb 下面第二個空行
  a!.splice(at, 0, "x");
  return [a!.body(), before.slice(0, at) + "x" + before.slice(at)];
};
test("審查二 1b：打在看得到的空行上的字，存檔後還在原來的地方", () => {
  assert.equal(...(jumps("ok") as [string, string]));
  assert.notEqual(...(jumps("markRewritesSeen") as [string, string]));
});

test("審查二 2：段尾有打過又刪掉的字，新段還是留在原地", () => {
  const [a, b] = setup("aa\n\nbb\n\ncc");
  b!.splice(2, 0, "x");
  b!.splice(2, 1, "");
  sync(a!, b!);
  a!.move(0, 2);
  b!.splice(2, 0, "\n\nnew");
  sync(a!, b!);
  assert.deepEqual(a!.body().split("\n").filter(Boolean), ["new", "bb", "cc", "aa"]);
});

// 審查沒提到的第三台情形：還沒收到記號的裝置，已經對著跟過去的空行打了字。
function thirdTyped(variant: Variant): string {
  const [a, b, c] = setup("aa\n\nbb\n\ncc", 3, variant);
  a!.move(0, 2);
  const blank = b!.splice(2, 0, "\n\n");
  c!.receive(a!.log.at(-1)!); c!.receive(blank);
  const seen = c!.body();
  c!.splice(seen.length, 0, "mine");
  b!.splice(4, 0, "new");
  sync(a!, b!, c!);
  assert.equal(a!.body(), b!.body()); assert.equal(a!.body(), c!.body());
  return a!.body();
}

test("審查二：第三台對著跟過去的空行打了字，之後才到的記號不讓它壞掉或黏段", () => {
  assert.throws(() => thirdTyped("markRemoves"), TypeError);
  console.log(`[block] 第三台打在跟過去的空行上：${JSON.stringify(thirdTyped("ok"))}`);
  // 限制：同一個空行，一台看到它跟著走、一台看到它留在原地；兩邊的字落在同一行。字沒有少。
  assert.equal(thirdTyped("ok").replace(/^\n+/, ""), "bb\n\ncc\n\naa\n\nnewmine");
});

test("反向對照：刪掉的字也算下一個字，新段就跟著飛走", () => {
  const [a, b] = setup("aa\n\nbb\n\ncc", 2, "nextCountsDeleted");
  b!.splice(2, 0, "x"); b!.splice(2, 1, ""); sync(a!, b!);
  a!.move(0, 2); b!.splice(2, 0, "\n\nnew"); sync(a!, b!);
  assert.notDeepEqual(a!.body().split("\n").filter(Boolean), ["new", "bb", "cc", "aa"]);
});

// ── 第三次審查（head 7ed6546d）：後到的紀錄不可以拆開同一台已經連著打好的字 ──

function splitLater(variant: Variant, more = ""): { before: string; after: string } {
  const [a, b, c] = setup("zz\n\naa\n\nbb", 3, variant);
  a!.move(1, 2);
  const blank = b!.splice(6, 0, "\n\n");
  b!.splice(8, 0, "ne");
  c!.receive(a!.log.at(-1)!); c!.receive(blank);
  c!.splice(c!.body().length, 0, "mine");
  sync(a!, b!);
  b!.splice(b!.body().indexOf("ne") + 2, 0, "w words");
  const before = b!.body();
  if (more) b!.splice(b!.body().indexOf("words") + 5, 0, more);
  sync(a!, b!, c!);
  assert.equal(a!.body(), b!.body()); assert.equal(a!.body(), c!.body());
  return { before, after: a!.body() };
}

test("審查三：第三台的紀錄後到，B 的一句話不被拆成兩處", () => {
  const { before, after } = splitLater("ok");
  assert.match(before, /new words/, "前提：B 打完時是一句");
  assert.match(after, /new words/, JSON.stringify(after));
});

test("反向對照 noFollowSeen：看過搬移後接著打的字留在原地，一句話就被拆開", () => {
  assert.doesNotMatch(splitLater("noFollowSeen").after, /new words/);
});

test("審查三：同一情形下另起的新段仍留在原地（三條行為第 3 條）", () => {
  const { after } = splitLater("ok", "\n\nother");
  assert.match(after, /new words/);
  assert.ok(after.indexOf("other") < after.indexOf("bb"), JSON.stringify(after));
});

// ── 隨機測試抓到後縮小的情境，原樣寫在這裡，不靠產生器。 ──

type Step = [kind: "act" | "sync", d: number, from: number, t: RStep["t"], f: number, g: number];
const pinned = (skews: number[], doc: string, steps: Step[]): Scenario =>
  ({ devices: skews.length, skews, doc, steps: steps.map(([kind, d, from, t, f, g]) => ({ kind, d, from, t, f, g })) });
/** 兩個字在合併文字裡的位置之間有沒有換行。 */
function splitApart(sc: Scenario, p: string, x: string, variant: Variant = "ok"): boolean {
  const st = replay(run(sc, variant).history.changes, variant);
  const merged = st.mergedChars();
  const i = merged.indexOf(p), j = merged.indexOf(x);
  assert.ok(i >= 0 && j >= 0, "兩個字都還在");
  return j < i || merged.slice(i + 1, j).some((c) => st.chars.get(c)!.ch === "\n");
}

test("別台搬來的區塊不插進同一台打的兩個字中間（搬到前一個字後面）；做壞版 destAfterLeft 會插進去", () => {
  const sc = pinned([4, 6, 5], "aa\n\nbb\n\ncc", [
    ["act", 1, 2, "move", 0.794, 0.69], ["act", 0, 2, "addLine", 0.633, 0.769], ["sync", 1, 0, "paste", 0.841, 0.125],
    ["act", 2, 0, "addPara", 0.57, 0.417], ["act", 0, 2, "join", 0.026, 0.892], ["act", 0, 1, "move", 0.53, 0.406],
    ["sync", 0, 2, "addBlank", 0.049, 0.151], ["act", 0, 1, "typeEnd", 0.421, 0.444], ["act", 1, 2, "move", 0.548, 0.545],
  ]);
  assert.equal(splitApart(sc, "n0:1", "n0:8"), false); // 「z」和接著打的「y」
  assert.equal(splitApart(sc, "n0:1", "n0:8", "destAfterLeft"), true);
});

test("兩台同時接在同一行尾、之後搬到其中一邊後面，區塊不插進另一邊打的字中間", () => {
  const sc = pinned([2, 5], "- a\n  - b\n\n## t\n\ncd", [
    ["act", 0, 1, "move", 0.146, 0.578], ["act", 1, 0, "typeEnd", 0.512, 0.785], ["sync", 1, 0, "move", 0.877, 0.388],
    ["sync", 0, 1, "resolve", 0.171, 0.408], ["act", 0, 1, "typeEnd", 0.058, 0.767], ["act", 0, 1, "move", 0.852, 0.899],
    ["act", 1, 0, "typeEnd", 0.297, 0.684],
  ]);
  assert.equal(splitApart(sc, "n1:0", "n1:1"), false);
  assert.equal(splitApart(sc, "n1:0", "n1:1", "destAfterLeft"), true);
});

test("已知限制：搬到一個當時已刪、後來回來的字前面，區塊插在它和前一個字中間", () => {
  const sc = pinned([1, 1], "ab\n\n![p](u)\n\n|x|\n|y|", [
    ["act", 0, 1, "tag", 0.51, 0.5], ["sync", 1, 0, "move", 0.48, 0.5], ["act", 1, 0, "cut", 0.92, 0.5], ["sync", 0, 1, "move", 0.01, 0.5],
    ["act", 0, 1, "delLast", 0.88, 0.5], ["act", 0, 1, "move", 0.25, 0.5], ["act", 1, 0, "typeEnd", 0.85, 0.5], ["sync", 0, 1, "move", 0.89, 0.5],
    ["act", 0, 1, "typeEnd", 0.63, 0.5],
  ]);
  assert.equal(splitApart(sc, "n0:2", "n0:3"), true); // 「t」和「}」
});

test("同一組修改，任何到達順序同一個結果（性質 P1）；做壞版 lateUndel 不收斂", () => {
  const sc = pinned([0, 3, 6, 0], "- a\n  - b\n\n## t\n\ncd", [
    ["act", 3, 0, "join", 0.029, 0.701], ["sync", 2, 3, "typeEnd", 0.001, 0.705], ["act", 1, 3, "delBlock", 0.563, 0.7],
    ["sync", 1, 2, "move", 0.647, 0.689], ["act", 3, 0, "move", 0.025, 0.624], ["act", 1, 0, "addPara", 0.415, 0.69],
  ]);
  const results = (variant: Variant) => {
    const all = linearExtensions(run(sc, variant).history.changes, 100);
    assert.ok(all.length > 1, "前提：有不只一種到達順序");
    return new Set(all.map((order) => { const st = replay(order, variant); return JSON.stringify([st.str(st.mergedChars()), st.str(shownChars(st))]); })).size;
  };
  assert.equal(results("ok"), 1);
  assert.equal(results("lateUndel"), 2);
});

test("已知錯誤：兩台接著同一段打、其中一台把圖片拖到它後面，另一台的字黏到圖片那一行", () => {
  const after = (typer: 0 | 1) => {
    const rs = setup("aa\n\n![p](u)\n\nzz");
    const a = rs[typer]!, b = rs[1 - typer]!;
    a.splice(a.body().length, 0, " alpha");
    a.move(1, 2);
    b.splice(b.body().length, 0, " beta");
    sync(a, b);
    return { shown: a.body(), merged: a.state().str(a.state().mergedChars()) };
  };
  const results = [after(0), after(1)];
  assert.deepEqual(results.map((r) => r.merged.includes("![p](u) beta")).sort(), [false, true], JSON.stringify(results));
});
