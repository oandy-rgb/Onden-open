// The notes of one space that the person hid from their tree (lib/hiddenFromTree): the space page's row for them and
// the list it opens. Only the chosen notes are listed; what is under one is reached by opening it. A mark for a note
// that is not on this device (deleted, access gone) lists nothing, and with nothing to list there is no row.

import { useMemo } from "react";
import { ChevronRight, EyeOff } from "lucide-react";
import EmptyState from "../../components/EmptyState";
import { putBackOnTree } from "../../components/putBackOnTree";
import { Button, Pressable } from "../../components/ui";
import { useAllNodes } from "../../lib/appStore";
import type { ContentNode } from "../../lib/api";
import { hiddenNotesBySpace, useHiddenNoteIds } from "../../lib/hiddenFromTree";
import { useT } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import type { Space } from "../../lib/spaces";

export function useHiddenNotes(spaces: readonly Space[], space: Space | undefined): ContentNode[] {
  const nodes = useAllNodes();
  const hidden = useHiddenNoteIds();
  return useMemo(() => [...(hiddenNotesBySpace(nodes, hidden, spaces).get(space?.id ?? "") ?? [])]
    .sort((a, b) => a.title.localeCompare(b.title)), [nodes, hidden, spaces, space?.id]);
}

export function HiddenNotesRow({ count, onOpen }: { count: number; onOpen: () => void }) {
  const t = useT();
  return (
    <li className="space-page-row">
      <Pressable type="button" className="space-page-open" onClick={onOpen}>
        <EyeOff size={20} aria-hidden="true" />
        <span className="space-page-name phone-list-text">{t("Hidden notes")}</span>
        <span className="space-page-summary phone-small-label">{count}</span>
        <ChevronRight size={20} aria-hidden="true" className="space-page-chevron" />
      </Pressable>
    </li>
  );
}

export function HiddenNotesList({ notes, onOpenNode }: { notes: ContentNode[]; onOpenNode: (id: string) => void }) {
  const t = useT();
  if (notes.length === 0) return <EmptyState size="inline" title={t("No hidden notes")} />;
  return (
    <ul className="space-page-list">
      {notes.map((note) => (
        <li key={note.id} className="space-page-row">
          <Pressable type="button" className="space-page-open" onClick={() => onOpenNode(note.id)}>
            <span className="space-page-name phone-list-text" data-user-content>{displayTitle(note.title)}</span>
          </Pressable>
          <Button type="button" variant="ghost" size="sm" className="space-page-put-back" onClick={() => putBackOnTree(note.id)}>
            {t("Put back on the tree")}
          </Button>
        </li>
      ))}
    </ul>
  );
}
