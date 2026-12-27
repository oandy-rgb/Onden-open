// 「最近用過」 in the sticker panel: the ids of the stickers the person placed lately, newest first, at most 24 — an account preference
// (lib/accountPrefStore, pref key "recentStickers"), so the same list follows them to every device. Placing one only changes this list, never a sticker.
// An id whose sticker is gone (deleted for good) is skipped when the list is shown, not here.

import { createAccountPref } from "./accountPrefStore";
import { getPref, PREFS, setPref } from "./prefs";
import { parseRecentStickers, tidyRecentStickers, withRecentSticker } from "./stickerPanelModel";
import type { SyncedPrefStore } from "./syncedPrefStore";

const recentStickersPref = createAccountPref<readonly string[]>({
  serverKey: "recentStickers",
  follows: "account", // what they placed lately: about their stickers, not the screen
  copy: PREFS.recentStickers,
  parse: parseRecentStickers,
  // This device's list first, then what the other device had: a sticker placed there while this one was offline stays.
  merge: (theirs, mine) => tidyRecentStickers([...mine, ...(theirs ?? [])]),
});

const recentStickersStore: SyncedPrefStore<readonly string[]> = recentStickersPref.store;
export const useRecentStickers = recentStickersPref.useValue;

/** Put the sticker first in 「最近用過」, here and on the server. */
export const rememberPlacedSticker = (id: string): void => recentStickersStore.save(withRecentSticker(recentStickersStore.get().value ?? [], id));

/** The set used last on this browser (saved into, placed from or moved to): where 「存成貼紙」 puts the next one without asking. */
export const lastStickerSet = (): string => getPref(PREFS.stickerSet) ?? "";
export const rememberStickerSet = (setName: string): void => { setPref(PREFS.stickerSet, setName); };

/** Whether the next sticker placed gets a white edge: as last chosen on this browser; off at first. */
export const stickerEdgeChosen = (): boolean => getPref(PREFS.stickerEdge) === "white";
export const rememberStickerEdge = (on: boolean): void => { setPref(PREFS.stickerEdge, on ? "white" : "none"); };
