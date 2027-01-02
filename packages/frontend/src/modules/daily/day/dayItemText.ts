// How a DayItem reads in the day views: its title (a merged run of edits has no
// title of its own) and its time ("10:40–11:30"). Words only; never an id.

import type { DayItem } from "@onden/markdown";
import { clockLabel } from "../../../lib/dayWindow";
import { displayTitle } from "../../../lib/noteLabel";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function itemTitle(item: DayItem, t: Translate): string {
  if (item.kind === "edit" && (item.count ?? 1) > 1) return t("Edited {n} notes", { n: item.count! });
  // A focus with no task has no name of its own; the one still running says so.
  if (item.kind === "focus") return item.title ? displayTitle(item.title) : item.live ? t("Focusing") : t("Focus");
  return displayTitle(item.title);
}

/** "10:40" or "10:40–11:30"; empty for an item with no time. */
export function itemTimeText(item: DayItem): string {
  if (!item.at) return "";
  return item.until ? `${clockLabel(item.at)}–${clockLabel(item.until)}` : clockLabel(item.at);
}

/** What one block on the grid is: its note or task, and which of its times when a task has several. */
export const blockKey = (item: DayItem): string | undefined => item.ref ? (item.ref.span ? `${item.ref.id}#${item.ref.span}` : item.ref.id) : undefined;
/** A block's key, or a plain task id, as its task and time. */
export const taskOfBlock = (key: string): { id: string; span: string | null } => {
  const [id = key, span = null] = key.split("#");
  return { id, span };
};
