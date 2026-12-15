// What a row of the rescue list (「最近刪除」's block of later changes from another device) offers. Every row has 「存成新筆記」 and 「不要了」; a row the
// server says is one of the person's own day notes (`day`) offers 「放回 <那一天> 的日記」 first (permanent-delete redesign §2.3, the owner's question 8 丙): the
// lines go back into that day's journal note, and the row keeps only what hung on the note (a tag, a value). A row shows every action whose `offers` says yes,
// in this order. Nothing here knows the screen: an action is a label and what it does.
//
// Example: rescueActionsFor(row).map((a) => a.label(t))  // ["Put back into Dec 3, 2026's journal", "Save as a new note", "Let go"] for a day's row

import type { RescueRow } from "@onden/contract";
import { noteRescues } from "../data";
import type { t as translate } from "../i18n";
import { dayIdLabel } from "../timeLabels";

type T = typeof translate;
export type RescueAction = {
  id: string;
  label: (t: T, row: RescueRow) => string;
  /** The quieter look (a button that lets go of something). */
  quiet?: boolean;
  /** Whether a row offers it; absent: every row. */
  offers?: (row: RescueRow) => boolean;
  /** Does it, and says what happened in one sentence. Throws what the write throws (the row shows writeErrors' sentence). */
  run: (row: RescueRow, ctx: { t: T }) => Promise<string>;
};

const dayOf = (r: RescueRow): string => dayIdLabel(r.day ?? "");

const ACTIONS: readonly RescueAction[] = [
  {
    id: "back-to-day", offers: (r) => r.day !== null,
    label: (t, r) => t("Put back into {day}'s journal", { day: dayOf(r) }),
    run: async (r, { t }) => { await noteRescues.putBackIntoDay(r.id); return t("The lines are back in {day}'s journal", { day: dayOf(r) }); },
  },
  { id: "save", label: (t) => t("Save as a new note"), run: async (r, { t }) => { await noteRescues.save(r.id, t("Rescued content")); return t("Saved as a new note"); } },
  { id: "dismiss", label: (t) => t("Let go"), quiet: true, run: async (r, { t }) => { await noteRescues.dismiss(r.id); return t("Let the changes go"); } },
];

/** The actions a row offers, in the order it shows them. */
export const rescueActionsFor = (row: RescueRow): RescueAction[] => ACTIONS.filter((a) => !a.offers || a.offers(row));
