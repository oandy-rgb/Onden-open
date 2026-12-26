// 「還原到更新前的備份」選哪一份：一次一頁，舊的也要選得到。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickFromPages } from "../src/restorePick.mjs";

const backups = Array.from({ length: 14 }, (_, i) => `b${i}`);

describe("pickFromPages", () => {
  it("每一份都選得到，一次最多 6 份", async () => {
    for (const [i, wanted] of backups.entries()) {
      const picked = await pickFromPages(backups, async (page, turns) => {
        assert.ok(page.length >= 1 && page.length <= 6);
        const at = page.indexOf(wanted);
        if (at >= 0) return at;
        assert.ok(turns.includes("older"), `第 ${i} 份找不到`);
        return "older";
      });
      assert.equal(picked, wanted);
    }
  });

  it("選到不能用的那份：說明後留在同一頁重選", async () => {
    const pages = [], refusedSeen = [];
    const answers = ["older", 1, 2];
    const picked = await pickFromPages(backups, async (page) => { pages.push(page[0]); return answers.shift(); },
      async (item) => { refusedSeen.push(item); return item === "b7"; });
    assert.equal(picked, "b8");
    assert.deepEqual(pages, ["b0", "b6", "b6"]);
    assert.deepEqual(refusedSeen, ["b7", "b8"]);
  });

  it("最後一頁沒有「更舊的」；取消回 null", async () => {
    const seen = [];
    assert.equal(await pickFromPages(backups, async (page, turns) => { seen.push(turns); return turns.includes("older") ? "older" : "cancel"; }), null);
    assert.deepEqual(seen, [["older"], ["newer", "older"], ["newer"]]);
  });

  it("翻過頭可以翻回來", async () => {
    const answers = ["older", "older", "newer", 0];
    assert.equal(await pickFromPages(backups, async () => answers.shift()), "b6");
  });
});
