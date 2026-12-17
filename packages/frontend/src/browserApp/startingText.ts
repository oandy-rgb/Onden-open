import type { BootPhase } from "../lib/browserAppWorker";
import { systemLanguageTag } from "../lib/i18n";

/** What the opening screen says. Before the app's dictionary is loaded, so the two languages are written here. */
export function startingText(replay: { done: number; total: number } | null, tag: string = systemLanguageTag(), phase: BootPhase | null = null): string {
  const zh = /^zh/i.test(tag);
  if (replay && replay.total > 0) {
    return zh
      ? `正在恢復上次關閉前還沒存好的修改（${replay.done} / ${replay.total}）…`
      : `Restoring changes you made before the last close (${replay.done} of ${replay.total})…`;
  }
  switch (phase) {
    case "reading-copy": return zh ? "正在讀取這個瀏覽器裡存的資料…" : "Reading the notes saved in this browser…";
    case "starting-database": return zh ? "正在啟動資料庫…" : "Starting the database…";
    case "upgrading": return zh ? "正在檢查資料是否要升級…" : "Checking whether the data needs an upgrade…";
    case "finishing": return zh ? "快好了，正在準備畫面…" : "Almost there, getting the screen ready…";
    case null: return zh ? "正在開啟 Onden 試用版…" : "Opening Onden…";
  }
}

/** How long the opening may go without reaching its next step before the screen says it is taking long and offers a retry. */
export const STARTING_STALL_MS = 30_000;

/** Said (with a retry button) when the opening stopped moving: nothing was changed, so trying again loses nothing. */
export function startingStalledText(tag: string = systemLanguageTag()): string {
  return /^zh/i.test(tag)
    ? "開啟的時間比平常久，可能卡住了。你的筆記沒有被動到；可以再等一下，或按「重試」重新開啟。"
    : "Opening is taking longer than usual and may be stuck. Your notes have not been touched; you can wait a little longer or press Retry.";
}

/** The retry button's label. */
export const startingRetryLabel = (tag: string = systemLanguageTag()): string => (/^zh/i.test(tag) ? "重試" : "Retry");

/** The standing line while the app is already shown on the page's own copy but nothing can be edited yet. */
export function openingEarlyText(tag: string = systemLanguageTag()): string {
  return /^zh/i.test(tag) ? "正在開啟…現在先只能看，開好就能編輯。" : "Opening… you can only read for now; editing starts in a moment.";
}

/** Said when someone tries to edit before the opening has finished (notes are read-only until then). Shown in the app before its dictionary may be loaded. */
export function openingReadOnlyText(tag: string = systemLanguageTag()): string {
  return /^zh/i.test(tag) ? "還在開啟，等一下就能改。" : "Still opening. You can edit in a moment.";
}
