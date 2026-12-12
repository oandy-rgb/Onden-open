// What a row of the rescue list (「最近刪除」's block of later changes from another device) offers. Every row has 「存成新筆記」 and 「不要了」; another part of the
// app adds its own action with `addRescueAction` (the day note's 「放回那天的日記」 is the next one), and a row shows every action whose `offers` says yes, in
// the order they were added, after the two. Nothing here knows the screen: an action is a label and what it does.
//
// Example: const off = addRescueAction({ id: "back-to-day", label: (t) => t(<its words>), offers: (r) => isDay(r), run: async (r, { t }) => … });

import type { RescueRow } from "@onden/contract";
import { noteRescues } from "../data";
import type { t as translate } from "../i18n";

type T = typeof translate;
export type RescueAction = {
  id: string;
  label: (t: T) => string;
  /** The quieter look (a button that lets go of something). */
  quiet?: boolean;
  /** Whether a row offers it; absent: every row. */
  offers?: (row: RescueRow) => boolean;
  /** Does it, and says what happened in one sentence. Throws what the write throws (the row shows writeErrors' sentence). */
  run: (row: RescueRow, ctx: { t: T }) => Promise<string>;
};

const BUILT_IN: readonly RescueAction[] = [
  { id: "save", label: (t) => t("Save as a new note"), run: async (r, { t }) => { await noteRescues.save(r.id, t("Rescued content")); return t("Saved as a new note"); } },
  { id: "dismiss", label: (t) => t("Let go"), quiet: true, run: async (r, { t }) => { await noteRescues.dismiss(r.id); return t("Let the changes go"); } },
];
const added: RescueAction[] = [];

/** Adds an action to every row that `offers` it. Returns the call that takes it away again. */
export function addRescueAction(action: RescueAction): () => void {
  added.push(action);
  return () => { const at = added.indexOf(action); if (at >= 0) added.splice(at, 1); };
}

/** The actions a row offers, the two every row has first. */
export const rescueActionsFor = (row: RescueRow): RescueAction[] => [...BUILT_IN, ...added].filter((a) => !a.offers || a.offers(row));
