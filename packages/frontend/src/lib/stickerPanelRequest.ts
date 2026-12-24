// 「插入貼紙…」 in the command palette: asks the sticker button of the open handwriting page or board to open its panel. The button registers itself while
// it is on screen; with none on screen the command is not offered (`stickerPanelAvailable`).

import { registerModuleState } from "./moduleState";

let opener: (() => void) | null = null;

/** The sticker button of a page on screen says how to open its panel; the returned function takes it back when the button goes away. */
export function registerStickerPanelOpener(open: () => void): () => void {
  opener = open;
  return () => { if (opener === open) opener = null; };
}

registerModuleState({ name: "stickerPanelRequest", scope: "ui", clear: () => { opener = null; wantedSet = null; } });

export const stickerPanelAvailable = (): boolean => opener !== null;
export const openStickerPanel = (): void => opener?.();

let wantedSet: string | null = null;
/** After an import: the panel shows this set when it is next shown (or now, when it is open). */
export const showStickerSetNext = (setName: string): void => { wantedSet = setName; };
export const takeStickerSetToShow = (): string | null => { const set = wantedSet; wantedSet = null; return set; };
