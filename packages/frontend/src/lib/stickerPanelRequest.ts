// 「插入貼紙…」 in the command palette: asks the sticker button of the open handwriting page or board to open its panel. The button registers itself while
// it is on screen; with none on screen the command is not offered (`stickerPanelAvailable`).

import { registerModuleState } from "./moduleState";

let opener: (() => void) | null = null;

/** The sticker button of a page on screen says how to open its panel; the returned function takes it back when the button goes away. */
export function registerStickerPanelOpener(open: () => void): () => void {
  opener = open;
  return () => { if (opener === open) opener = null; };
}

registerModuleState({ name: "stickerPanelRequest", scope: "ui", clear: () => { opener = null; } });

export const stickerPanelAvailable = (): boolean => opener !== null;
export function openStickerPanel(): boolean {
  if (!opener) return false;
  opener();
  return true;
}
