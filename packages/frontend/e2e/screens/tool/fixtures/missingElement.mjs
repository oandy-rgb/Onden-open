// Self-test fixture (tool/selftest.mjs): a step whose button does not exist must fail the walk ("做不到").
export default {
  name: "自我測試：按一個不存在的按鈕",
  open: "?view=notes",
  steps: [["按「沒有這個按鈕」", (page) => page.getByRole("button", { name: "沒有這個按鈕" }).click({ timeout: 2_000 })]],
};
