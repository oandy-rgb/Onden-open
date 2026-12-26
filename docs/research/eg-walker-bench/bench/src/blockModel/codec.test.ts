// 存 → 讀 → 重播，和記憶體裡的模型逐字相同（合併文字、畫面、顯示順序、衝突、搬移沒生效的併段）。
import test from "node:test";
import assert from "node:assert/strict";
import { applyBodyEditOps } from "../../../../../../packages/backend/src/spine/bodyEditOps.js";
import { decode, encode, type Row } from "./codec.js";
import { BASE_DOCS, exhaustive, linearExtensions, type Act, type History } from "./harness.js";
import { generate, run } from "./random.js";
import { bodyOf, openPairs, replay, shownChars, type Change, type State } from "./model.js";

function view(st: State) {
  const pairs = openPairs(st);
  return {
    merged: st.str(st.mergedChars()), shown: st.str(shownChars(st, pairs)), all: st.str(st.displayOrder()),
    pairs: pairs.map((p) => [p.id, p.winner.id]), kept: st.keptBreaks().map((k) => k.by.join()).sort(),
  };
}

const seen = { rows: 0, moves: 0, pastes: 0, undos: 0, resolves: 0, tombstonesInRange: 0 };

function roundTrip(changes: Change[]) {
  const rows: Row[] = JSON.parse(JSON.stringify(encode(changes))) as Row[];
  assert.deepEqual(view(decode(rows)), view(replay(changes)));
  // 換一種到達順序讀同一批列。
  for (const order of linearExtensions(changes, 3)) assert.deepEqual(view(decode(order.map((c) => rows[changes.indexOf(c)]!))), view(replay(changes)));
  // ops 是現在的格式：套在父版本正文上得到這版正文（用產品的 applyBodyEditOps 核對）。
  const anc = replay(changes).anc;
  changes.forEach((c, i) => {
    const text = (keep: (id: string) => boolean) => { const st = replay(changes.filter((x) => keep(x.id))); return bodyOf(st.str(st.mergedChars())); };
    assert.equal(applyBodyEditOps(text((id) => anc.get(c.id)!.has(id)), rows[i]!.ops), text((id) => id === c.id || anc.get(c.id)!.has(id)));
  });
  for (const [i, r] of rows.entries()) {
    seen.rows++;
    if (r.move) { seen.moves++; if (r.move.pickup !== r.v) seen.pastes++; }
    if (r.undo) seen.undos++;
    if (r.resolves) seen.resolves++;
    const c = changes[i]!;
    if (c.move) { const st = replay(changes.slice(0, i + 1)); if (c.move.chars.some((x) => st.isDeleted(x))) seen.tombstonesInRange++; }
  }
}

test("隨機歷史 1500 個：存、讀、重播相同", () => {
  const docs = Object.values(BASE_DOCS);
  for (let seed = 1; seed <= 1500; seed++) roundTrip(run(generate(seed, docs[seed % docs.length]!), "ok").history.changes);
});

test("窮舉（兩台兩步，全部動作）：存、讀、重播相同", () => {
  const ALL: ReadonlySet<Act["t"]> = new Set(["typeStart", "typeEnd", "delLast", "split", "join", "addLine", "addPara", "delBlock", "tag", "cut", "move", "moveSection", "paste", "resolve"]);
  let n = 0;
  for (const doc of [BASE_DOCS.small, BASE_DOCS.list, BASE_DOCS.paras]) {
    exhaustive({ doc, devices: 2, ops: 2, menu: ALL }, "ok", (h: History) => { roundTrip(h.changes); n++; });
  }
  assert.ok(n > 0);
  console.log(`[block] 編碼往返：窮舉 ${n} 個＋隨機 1500 個；列 ${seen.rows}、搬移 ${seen.moves}（剪貼 ${seen.pastes}、範圍含已刪的字 ${seen.tombstonesInRange}）、取消刪除 ${seen.undos}、解決 ${seen.resolves}`);
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `${k} 一次都沒走到`);
});

// 每個欄位都少不得：拿掉任何一個，往返就會有歷史對不上（或重放失敗）。
const DROPS: Array<[string, (r: Row) => void]> = [
  ["搬移的目的地", (r) => { if (r.move) r.move.after = null; }],
  ["搬移放在下一個位置前面", (r) => { if (r.move) delete r.move.front; }],
  ["搬移留住的換行", (r) => { if (r.move) r.move.ends = []; }],
  ["範圍的結尾", (r) => { if (r.move) r.move.stop = null; }],
  ["貼上只收回哪一筆", (r) => { if (r.undo) delete r.undo.only; }],
  ["獨立新段的記號", (r) => { delete r.detached; }],
  ["解決了哪幾對", (r) => { delete r.resolves; }],
  ["新字打在誰後面", (r) => { r.new = r.new.map(([, t]) => [null, t]); }],
];
for (const [name, drop] of DROPS) {
  test(`拿掉「${name}」，往返對不上`, () => {
    const docs = Object.values(BASE_DOCS);
    for (let seed = 1; seed <= 20000; seed++) {
      const changes = run(generate(seed, docs[seed % docs.length]!), "ok").history.changes;
      const rows = encode(changes);
      rows.slice(1).forEach(drop);
      try { assert.deepEqual(view(decode(rows)), view(replay(changes))); }
      catch { return; }
    }
    assert.fail("20000 個種子都對得上：這個欄位用不到");
  });
}
