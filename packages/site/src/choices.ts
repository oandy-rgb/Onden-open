// The choices a site's design makes over what it would otherwise follow: the slides'
// own colours, and where a note list shows its dates. Absent = not chosen.
import { isHexColor } from "@onden/markdown";
import type { AppSeed } from "./appLook.js";
import { isObj } from "./isObj.js";

/** Where a note list shows a note's date: beside the title, under it, or not at all. */
export const LIST_DATES = ["same", "below", "hidden"] as const;
export type ListDate = (typeof LIST_DATES)[number];

/** A stored date choice; the default (`same`) and anything unknown are not a choice. */
export function cleanListDate(raw: unknown): Exclude<ListDate, "same"> | undefined {
  return raw === "below" || raw === "hidden" ? raw : undefined;
}

/** The colours chosen over the site's own: only the `#rrggbb` ones; none at all is not a choice. */
export function cleanColorChoice(raw: unknown): Partial<AppSeed> | undefined {
  if (!isObj(raw)) return undefined;
  const chosen: Partial<AppSeed> = {};
  for (const key of ["accent", "paper"] as const) {
    const value = raw[key];
    if (typeof value === "string" && isHexColor(value)) chosen[key] = value.toLowerCase();
  }
  return Object.keys(chosen).length > 0 ? chosen : undefined;
}
