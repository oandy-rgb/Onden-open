// A space's diary: today's (started here when there is none) and the earlier days, newest first. In a shared space it
// is one note per day that everyone there writes (dayNotes.openDay with that space).
import { ChevronRight, NotebookPen } from "lucide-react";
import EmptyState from "../../components/EmptyState";
import { Button, Pressable } from "../../components/ui";
import { useToday } from "../../hooks/useToday";
import { useT } from "../../lib/i18n";
import { dayIdLabel } from "../../lib/timeLabels";
import type { SpacePageProps } from "../types";
import { useSpaceDiaries } from "./spaceDiaries";
import { useWriteDay } from "./useWriteDay";

export default function SpaceJournal({ spaceId, onOpenNode }: SpacePageProps) {
  const t = useT();
  const today = useToday();
  const days = useSpaceDiaries(spaceId);
  const { writeDay, starting } = useWriteDay((date) => days.find(([day]) => day === date)?.[1], onOpenNode, spaceId);
  return (
    <>
      <Button variant="primary" size="sm" disabled={starting} onClick={() => void writeDay(today)}>
        <NotebookPen size={16} aria-hidden="true" /> {t("Write today's diary")}
      </Button>
      {days.length === 0 ? <EmptyState size="inline" title={t("No diary entries yet.")} /> : (
        <ul className="space-page-list">
          {days.map(([date, note]) => (
            <li key={date} className="space-page-row">
              <Pressable type="button" className="space-page-open" onClick={() => onOpenNode(note.id)}>
                <span className="space-page-name phone-list-text">{dayIdLabel(date)}</span>
                <ChevronRight size={20} aria-hidden="true" className="space-page-chevron" />
              </Pressable>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
