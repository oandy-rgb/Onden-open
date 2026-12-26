// 「還原到更新前的備份」的選擇：系統對話框放不下很多按鈕，所以一次一頁、舊的翻頁找，不把任何一份藏起來。
// 不能用的那一份當場說明、留在同一頁重選：這時後端還開著。不依賴 Electron；對話框由呼叫者畫。
export const PICK_PAGE_SIZE = 6;

/**
 * @template T
 * @param {T[]} items 全部，新的在前
 * @param {(page: T[], turns: ("newer" | "older")[]) => Promise<number | "newer" | "older" | "cancel">} ask 回傳選了這一頁的第幾個，或翻到哪一頁（turns 是翻得過去的方向）
 * @param {(item: T) => Promise<boolean>} [refused] 選到的這份不能用：告訴使用者後回 true，重選
 * @returns {Promise<T | null>}
 */
export async function pickFromPages(items, ask, refused = async () => false) {
  for (let start = 0; start < items.length;) {
    const page = items.slice(start, start + PICK_PAGE_SIZE);
    /** @type {("newer" | "older")[]} */
    const turns = [];
    if (start > 0) turns.push("newer");
    if (start + PICK_PAGE_SIZE < items.length) turns.push("older");
    const answer = await ask(page, turns);
    if (answer === "older" || answer === "newer") { start += answer === "older" ? PICK_PAGE_SIZE : -PICK_PAGE_SIZE; continue; }
    const picked = typeof answer === "number" ? page[answer] ?? null : null;
    if (picked === null || !await refused(picked)) return picked;
  }
  return null;
}
