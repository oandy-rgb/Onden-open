// 「還原到更新前的備份」的選擇：系統對話框放不下很多按鈕，所以一次一頁、舊的翻頁找，不把任何一份藏起來。
// 不依賴 Electron；對話框由呼叫者畫。
export const PICK_PAGE_SIZE = 6;

/**
 * @template T
 * @param {T[]} items 全部，新的在前
 * @param {(page: T[], hasOlder: boolean) => Promise<number | "older" | "cancel">} ask 回傳選了這一頁的第幾個
 * @returns {Promise<T | null>}
 */
export async function pickFromPages(items, ask) {
  for (let start = 0; start < items.length; start += PICK_PAGE_SIZE) {
    const page = items.slice(start, start + PICK_PAGE_SIZE);
    const answer = await ask(page, start + PICK_PAGE_SIZE < items.length);
    if (answer !== "older") return typeof answer === "number" ? page[answer] ?? null : null;
  }
  return null;
}
