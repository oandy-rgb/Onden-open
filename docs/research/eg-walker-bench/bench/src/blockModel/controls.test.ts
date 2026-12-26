// 反向對照：故意做壞的版本一定要讓它針對的那條性質變紅（證明性質抓得到東西）。固定種子，結果可重現。
import test from "node:test";
import assert from "node:assert/strict";
import { BASE_DOCS, check, exhaustive, Violation, type Prop } from "./harness.js";
import { failure, generate } from "./random.js";
import type { Variant } from "./model.js";

const DOCS = Object.values(BASE_DOCS);
const CONTROLS: Array<[Variant, Prop, string]> = [
  ["tieDesc", "P3 同現在的引擎", "同一點插入的先後反過來"],
  ["rankByArrival", "P1 收斂", "搬移以到達順序分勝負"],
  ["laterByArrival", "P1 收斂", "衝突的「較晚」用到達順序"],
  ["followerAnyRight", "P1 收斂", "跟著走的字拿搬來那串裡任何字當右原點（模型第一版的 bug）"],
  ["allPlacesShow", "P2 不丟不重", "字元的每個位置都顯示"],
  ["destChases", "P2 不丟不重", "目的地追著字走（會成環）"],
  ["noKeepers", "P4 勝方看到的", "一律藏掉輸方，不看勝方看過什麼"],
  ["reviveShared", "P4 勝方看到的", "兩邊都刪的字也救回來（舊模型的發現 1）"],
  ["refByPosition", "P5 引用", "引用記行號"],
  ["refByOpener", "P5 引用", "引用記開頭的換行"],
  ["moveAsCopy", "P6 打字跟著搬走的區塊", "搬移＝刪掉再打一份（今天的行為）"],
  ["noFollow", "P6 打字跟著搬走的區塊", "同時打的字不跟著搬"],
  ["noFollowSeen", "P12 後到的紀錄不拆開同一台打好的字", "看過剪下或搬移、接在原地打的字不跟著走（修之前的規則）"],
  ["noteLoserOnly", "P11 藏起來的字在衝突說明裡找得到", "衝突說明只列輸方那一筆打的字"],
  ["noMaterialize", "P10 存得進位置格式", "在衝突的區塊打字前不把畫面變成真的"],
];

/** 這幾個要到很後面的種子才紅，從 1 找起要好幾分鐘（整組超過 CI 分給它的時間）：從已知會紅的種子起找，生成器改了仍會往後找到 20000。 */
const FIRST_SEED: Partial<Record<Variant, number>> = { followerAnyRight: 7204, moveAsCopy: 13780, noFollow: 13244 };

for (const [variant, prop, title] of CONTROLS) {
  test(`反向對照 ${variant}（${title}）讓「${prop}」變紅`, () => {
    for (let seed = FIRST_SEED[variant] ?? 1; seed <= 20000; seed++) {
      if (failure(generate(seed, DOCS[seed % DOCS.length]!), variant)?.prop === prop) { console.log(`[block] ${variant} → ${prop}：種子 ${seed}`); return; }
    }
    assert.fail(`20000 個種子都沒讓 ${prop} 紅`);
  });
}

// P7 只在「剛好兩筆同時的搬移」上比，隨機的長歷史幾乎碰不到，用窮舉找。
test("反向對照 moveAsCopy（兩邊各刪各打）讓「P7 兩邊搬同一塊只剩一份」變紅", () => {
  let caught = false;
  exhaustive({ doc: BASE_DOCS.small, devices: 2, ops: 2, menu: new Set(["move"]) }, "moveAsCopy", (h) => {
    try { check(h, "moveAsCopy", 1); } catch (e) { if (e instanceof Violation && e.prop === "P7 兩邊搬同一塊只剩一份") caught = true; else if (!(e instanceof Violation)) throw e; }
    return !caught;
  });
  assert.ok(caught);
});

test("反向對照 noSeparator（搬移不補空行）讓「P9 只有搬移時每塊原樣各一份」變紅", () => {
  let caught = false;
  exhaustive({ doc: BASE_DOCS.paras, devices: 2, ops: 2, menu: new Set(["move"]) }, "noSeparator", (h) => {
    try { check(h, "noSeparator", 1); } catch (e) { if (e instanceof Violation && e.prop === "P9 只有搬移時每塊原樣各一份") caught = true; else if (!(e instanceof Violation)) throw e; }
    return !caught;
  });
  assert.ok(caught);
});
