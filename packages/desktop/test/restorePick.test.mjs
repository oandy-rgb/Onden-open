// 「還原到更新前的備份」選哪一份：一次一頁，舊的也要選得到。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickFromPages } from "../src/restorePick.mjs";

const backups = Array.from({ length: 14 }, (_, i) => `b${i}`);

describe("pickFromPages", () => {
  it("每一份都選得到，一次最多 6 份", async () => {
    for (const [i, wanted] of backups.entries()) {
      const picked = await pickFromPages(backups, async (page, hasOlder) => {
        assert.ok(page.length >= 1 && page.length <= 6);
        const at = page.indexOf(wanted);
        if (at >= 0) return at;
        assert.ok(hasOlder, `第 ${i} 份找不到`);
        return "older";
      });
      assert.equal(picked, wanted);
    }
  });

  it("最後一頁沒有「更舊的」；取消回 null", async () => {
    const seen = [];
    assert.equal(await pickFromPages(backups, async (page, hasOlder) => { seen.push(hasOlder); return hasOlder ? "older" : "cancel"; }), null);
    assert.deepEqual(seen, [true, true, false]);
  });
});
