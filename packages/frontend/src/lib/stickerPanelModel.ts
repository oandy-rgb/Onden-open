// What the sticker panel lists (proposal stickers-2026-12-06 §5.3), as pure functions over the person's stickers: the tabs (最近用過, 收藏, each set with
// 「未分類」 last, 最近刪除的貼紙 always last), what a tab shows, and the search over names and set names. No screen, no saving.

import type { Sticker } from "@onden/contract";
import { isUuid } from "@onden/markdown";
import { displayTitle } from "./noteLabel";

export type StickerTabId = "recent" | "favourites" | "deleted" | `set:${string}`;
type StickerTab = { id: StickerTabId; kind: "recent" | "favourites" | "set" | "deleted"; /** The set's name (empty: 「未分類」); only for a set. */ setName?: string; count: number };

const collator = new Intl.Collator("zh-Hant", { numeric: true, sensitivity: "base" });

export const setTabId = (setName: string): StickerTabId => `set:${setName}`;

/** The tabs: 最近用過 and 收藏 when they hold something, each set by name (「未分類」 last), then 最近刪除的貼紙 (always, so a way back is always in reach).
 *  `recentIds`: the placed-lately ids, newest first; the ones with no live sticker are not counted. */
export function stickerTabs(live: readonly Sticker[], deleted: readonly Sticker[], recentIds: readonly string[]): StickerTab[] {
  const tabs: StickerTab[] = [];
  const recent = recentStickers(live, recentIds).length;
  if (recent > 0) tabs.push({ id: "recent", kind: "recent", count: recent });
  const favourites = live.filter((s) => s.favourite).length;
  if (favourites > 0) tabs.push({ id: "favourites", kind: "favourites", count: favourites });
  const sets = new Map<string, number>();
  for (const s of live) sets.set(s.set_name, (sets.get(s.set_name) ?? 0) + 1);
  const named = [...sets.keys()].filter((name) => name !== "").sort(collator.compare);
  for (const name of sets.has("") ? [...named, ""] : named) tabs.push({ id: setTabId(name), kind: "set", setName: name, count: sets.get(name)! });
  tabs.push({ id: "deleted", kind: "deleted", count: deleted.length });
  return tabs;
}

/** The live stickers placed lately, in the order they were placed (an id with no live sticker is skipped). */
export function recentStickers(live: readonly Sticker[], recentIds: readonly string[]): Sticker[] {
  const byId = new Map(live.map((s) => [s.id, s]));
  return recentIds.flatMap((id) => { const s = byId.get(id); return s ? [s] : []; });
}

/** What a tab shows. Stickers inside a set or the favourites keep the server's order (newest first). */
export function stickersOfTab(tab: StickerTabId, live: readonly Sticker[], deleted: readonly Sticker[], recentIds: readonly string[]): Sticker[] {
  if (tab === "recent") return recentStickers(live, recentIds);
  if (tab === "favourites") return live.filter((s) => s.favourite);
  if (tab === "deleted") return [...deleted];
  return live.filter((s) => `set:${s.set_name}` === tab);
}

/** The tab to open on: the first one that holds something (最近用過, then 收藏, then the first set); the sets when none does. */
export function defaultStickerTab(tabs: readonly StickerTab[]): StickerTabId {
  return (tabs.find((tab) => tab.kind !== "deleted" && tab.count > 0) ?? tabs[0])?.id ?? "deleted";
}

/** The stickers whose name or set's name holds every word of `query` (any case); all of them when the query is blank. The name 「未命名」 and the set
 *  「未分類」 count as what they show, so searching for them finds the stickers that have none. */
export function searchStickers(list: readonly Sticker[], query: string, labels: { unnamed: string; unsorted: string }): Sticker[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...list];
  return list.filter((s) => {
    const haystack = `${s.name || labels.unnamed} ${s.set_name || labels.unsorted}`.toLocaleLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** What a sticker is called on screen (never its id). */
export const stickerLabel = (s: Pick<Sticker, "name">): string => displayTitle(s.name);

const RECENT_STICKERS_MAX = 24;

/** The ids of 「最近用過」 as stored: each once, newest first, at most 24. */
export const tidyRecentStickers = (ids: readonly string[]): string[] => [...new Set(ids)].filter((_, i) => i < RECENT_STICKERS_MAX);

/** A stored 「最近用過」 read back, or null when it is not a list of ids. */
export function parseRecentStickers(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((id) => typeof id === "string" && isUuid(id)) ? tidyRecentStickers(value as string[]) : null;
}

/** `list` with `id` moved (or added) to the front. */
export const withRecentSticker = (list: readonly string[], id: string): string[] => tidyRecentStickers([id, ...list]);
