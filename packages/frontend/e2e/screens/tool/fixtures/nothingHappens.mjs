// Self-test fixture (tool/selftest.mjs): a step after which the screen is the same picture must fail the walk.
import { IDS } from "../../../layout-audit/seed.mjs";

export default {
  name: "自我測試：什麼都沒做的一步",
  open: `?view=notes&node=${IDS.parent}&lens=editor`,
  steps: [["只是等一下", (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))]],
};
