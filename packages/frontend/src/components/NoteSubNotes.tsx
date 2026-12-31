import { memo, Suspense, useMemo } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ContentNode } from "../lib/api";
import { useAllNodes, useEdges } from "../lib/appStore";
import { useT } from "../lib/i18n";
import { noteLinks, noteNeighborhood } from "../lib/noteNeighborhood";
import { lazyWithReload } from "../lib/lazyWithReload";
import "./OverviewEditor.css";
import { usePersistedFlag, PREFS } from "../lib/prefs";
import "./NoteRelations.css";
import { Pressable } from "./ui";

// The sub-notes list: loaded when a note with sub-notes opens, and kept for
// offline use (lib/offlineWarmup).
const SubNotesList = lazyWithReload(() => import("./SubNotesList"));

// A note's sub-notes under its body, as a plain list (the table, calendar,
// board and cards views of them are tabs above the note). The rest of what
// relates to the note is 「有關」 (NoteMargin). No sub-notes, nothing here.

type Props = { node: ContentNode; onOpenNote: (id: string) => void };

function NoteSubNotes({ node, onOpenNote }: Props) {
  const t = useT();
  const nodes = useAllNodes();
  const edges = useEdges();
  const [folded, setFolded] = usePersistedFlag(PREFS.noteSubNotesFolded, false);
  const children = useMemo(() => noteLinks(noteNeighborhood(node, nodes, edges).relations).children, [node, nodes, edges]);
  if (children.length === 0) return null;
  const headingId = `${node.id}-sub-notes`;

  return (
    <section className="note-relations" aria-labelledby={headingId}>
      <section className="note-relations-section note-relations-children" aria-labelledby={headingId}>
        <h2 id={headingId} className="note-relations-heading">
          <Pressable type="button" className="note-relations-toggle tap-target" aria-expanded={!folded} onClick={() => setFolded((v) => !v)}>
            {folded ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
            <span>{t("Sub-notes")}</span><span className="ov-panel-count">{children.length}</span>
          </Pressable>
        </h2>
        {!folded && (
          <Suspense fallback={null}>
            <SubNotesList subNotes={children} onOpenNote={onOpenNote} />
          </Suspense>
        )}
      </section>
    </section>
  );
}

export default memo(NoteSubNotes);
