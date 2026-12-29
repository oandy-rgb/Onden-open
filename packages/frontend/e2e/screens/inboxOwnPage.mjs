// 直接打開收件匣那一頁（書籤、重新整理）：它站在整頁的中間那欄，不是寬度 0 的第一欄（曾經在桌面只剩 32px 寬）。
const wideEnough = async (page) => {
  const { width } = await page.locator(".capture-inbox").boundingBox();
  if (width < 300) throw new Error(`收件匣只有 ${width}px 寬`);
};

export default {
  name: "收件匣整頁",
  open: "?view=capture",
  steps: [
    ["看整頁的寬度", wideEnough, { still: "只量寬度，不動畫面" }],
    ["記一筆，仍在這一頁", async (page) => {
      await page.keyboard.press("Control+Shift+n");
      await page.locator(".quick-capture-textarea").fill("期末專題想法\n用排程模擬器當題目");
      await page.keyboard.press("Control+Enter");
      await page.getByText("已放進收件匣").first().waitFor();
      await page.keyboard.press("Escape");
      await wideEnough(page);
    }],
  ],
};
