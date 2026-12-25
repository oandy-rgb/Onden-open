// Self-test fixture (tool/selftest.mjs): a page stuck in a loop must fail the walk, and the walks after it still run.
export default {
  name: "自我測試：頁面卡死",
  open: "?view=notes",
  steps: [["頁面進了不會結束的迴圈", (page) => page.evaluate(() => { for (;;); })]],
};
