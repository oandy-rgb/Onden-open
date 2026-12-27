import { IDS } from "../layout-audit/seed.mjs";

// 長標題的欄位跟著欄寬變高：視窗變窄後（開側欄、拉分割線也是同一件事），標題的每一行都要看得到。
export default {
  name: "長標題跟著欄寬變高",
  open: `?view=notes&node=${IDS.longTitle}&lens=editor`,
  steps: [
    ["視窗變窄", (page, { phone }) => page.setViewportSize({ width: phone ? 300 : 1100, height: 844 })],
    ["變回比較寬", (page, { phone }) => page.setViewportSize({ width: phone ? 390 : 1440, height: 844 })],
  ],
};
