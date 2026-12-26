// 「插入貼紙…」 in the command palette: asks the sticker button of the open handwriting page or board to open its panel. The button registers itself while
// it is on screen; with none on screen the command is not offered (`stickerPanelAvailable`).

import { registerModuleState } from "./moduleState";

let opener: (() => void) | null = null;

/** The sticker button of a page on screen says how to open its panel; the returned function takes it back when the button goes away. */
export function registerStickerPanelOpener(open: () => void): () => void {
  opener = open;
  return () => { if (opener === open) opener = null; };
}

export type StickerRename = { id: string; name: string };
let renamer: ((sticker: StickerRename) => void) | null = null;

/** The same button shows the 改名 dialog 「存成貼紙」's notice asks for. */
export function registerStickerRenamer(rename: (sticker: StickerRename) => void): () => void {
  renamer = rename;
  return () => { if (renamer === rename) renamer = null; };
}
export const renameSticker = (sticker: StickerRename): void => renamer?.(sticker);

registerModuleState({ name: "stickerPanelRequest", scope: "ui", clear: () => { opener = null; renamer = null; wantedSet = null; } });

export const stickerPanelAvailable = (): boolean => opener !== null;
export const openStickerPanel = (): void => opener?.();

let wantedSet: string | null = null;
/** After an import: the panel shows this set when it is next shown (or now, when it is open). */
export const showStickerSetNext = (setName: string): void => { wantedSet = setName; };
export const takeStickerSetToShow = (): string | null => { const set = wantedSet; wantedSet = null; return set; };
