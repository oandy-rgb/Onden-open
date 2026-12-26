// 搬任意一段字（不只整個區塊）：5 個字上的每一種搬法，三台同時搬的所有組合、所有到達順序。
import test from "node:test";
import assert from "node:assert/strict";
import { Replica } from "./editor.js";
import { bodyOf, overriddenMoves, replay, type Change } from "./model.js";

const TEXT = "abcde";
interface Move { from: number; to: number; gap: number }
const MOVES: Move[] = [];
for (let from = 0; from < 5; from++) for (let to = from + 1; to <= 5; to++) for (let gap = 0; gap <= 5; gap++) if (gap < from || gap > to) MOVES.push({ from, to, gap });

const founder = new Replica("base");
const base = founder.base(TEXT);
// moveText 只給這裡的測試用：範圍不含中間刪掉的字，不是畫面動作，codec 不保證存得回來（畫面的搬移照 P4）。
// 每台每種搬法只做一次；at＝台號，所以 n2 最晚。
const made: Change[][] = [0, 1, 2].map((n) => MOVES.map((m) => { const r = new Replica(`n${n}`); r.clock = n + 1; r.receive(base); return r.moveText(m.from, m.to, m.gap); }));
const text = (changes: Change[]) => { const st = replay(changes); return bodyOf(st.str(st.mergedChars())); };
const part = (m: Move) => TEXT.slice(m.from, m.to);
const once = (s: string) => [...s].sort().join("") === TEXT;
const overlaps = (x: Move, y: Move) => x.from < y.to && y.from < x.to;

test(`三台同時搬（${MOVES.length}³ 種、6 種到達順序）：每個字剛好一次、順序無關、最晚那次搬的一段保持完整`, () => {
  let n = 0;
  for (let i = 0; i < MOVES.length; i++) for (let j = 0; j < MOVES.length; j++) for (let k = 0; k < MOVES.length; k++) {
    const [x, y, z] = [made[0]![i]!, made[1]![j]!, made[2]![k]!];
    const got = text([base, x, y, z]);
    for (const order of [[x, z, y], [y, x, z], [y, z, x], [z, x, y], [z, y, x]]) assert.equal(text([base, ...order]), got);
    assert.ok(once(got), `${got}`);
    assert.ok(got.includes(part(MOVES[k]!)), `最晚的 ${JSON.stringify(MOVES[k])} 在 ${got} 被撕開`);
    n++;
  }
  console.log(`[block] 任意段落搬移：三台 ${n} 種`);
  assert.ok(n > 0);
});

test("兩台同時搬：不重疊的兩段各自完整；重疊時最晚的完整，較早的那段可能只剩一部分跟它走", () => {
  let apart = 0, apartWhole = 0, over = 0, earlierTorn = 0;
  for (let i = 0; i < MOVES.length; i++) for (let j = i + 1; j < MOVES.length; j++) {
    const got = text([base, made[0]![i]!, made[1]![j]!]);
    assert.ok(once(got));
    assert.ok(got.includes(part(MOVES[j]!)));
    const whole = got.includes(part(MOVES[i]!));
    // 通知：重疊 ⇔ 較早那次收到「被蓋過」，而且只有它。
    const told = overriddenMoves(replay([base, made[0]![i]!, made[1]![j]!]));
    assert.deepEqual(told.map((t) => [t.move, t.by]), overlaps(MOVES[i]!, MOVES[j]!) ? [[made[0]![i]!.id, made[1]![j]!.id]] : []);
    if (overlaps(MOVES[i]!, MOVES[j]!)) { over++; if (!whole) earlierTorn++; }
    else { apart++; if (whole) apartWhole++; }
  }
  console.log(`[block] 兩台：不重疊 ${apart} 對（兩段都完整 ${apartWhole}）；重疊 ${over} 對（較早那段被拆開 ${earlierTorn}）`);
  assert.ok(apart > 0 && over > 0);
});
