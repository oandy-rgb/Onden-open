import { CalendarDays } from "lucide-react";
import { dayNoteDate } from "@onden/markdown";
import { t } from "../../lib/i18n";
import { noteNeighborhood } from "../../lib/noteNeighborhood";
import { dateLabel } from "../../lib/timeLabels";
import type { NoteFunctionEnv, NoteFunctionRow } from "../types";

// Noon UTC: the same calendar day in any zone the label may be read in.
const dayText = (date: string) => dateLabel(`${date}T12:00:00Z`, "short", "UTC");

/** The days whose diary links to this note (its backlinks that are day notes), newest first, each opening
 *  that day. No diary mentions it, nothing. */
export default function dailyNoteFunctionRows({ node, nodes, edges, nav }: NoteFunctionEnv): NoteFunctionRow[] {
  if (dayNoteDate(node)) return [];
  const seen = new Set<string>();
  const days = noteNeighborhood(node, nodes, edges).relations.flatMap((relation) => {
    const date = relation.direction === "in" && relation.plainLink ? dayNoteDate(relation.node) : null;
    if (!date || seen.has(relation.node.id)) return [];
    seen.add(relation.node.id);
    return [{ date, noteId: relation.node.id }];
  }).sort((a, b) => b.date.localeCompare(a.date));
  if (days.length === 0) return [];
  const entries = days.map(({ date, noteId }) => ({ text: dayText(date), run: () => nav.openNote(noteId) }));
  return [{ id: "daily", related: { Icon: CalendarDays, name: t("Daily notes"), entries } }];
}
