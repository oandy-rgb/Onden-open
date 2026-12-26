import { useEffect, useRef, useState } from "react";
import { Lock, Users } from "lucide-react";
import { addToast, useAllNodes, useOnline } from "../lib/appStore";
import { useBoardPane } from "../hooks/useBoardPane";
import { boardSpaceId } from "../lib/boardLayout";
import { spaceLabel, useSpaces } from "../lib/spaces";
import { writeErrors } from "../lib/data";
import { t } from "../lib/i18n";
import { Modal, Pressable, SearchField, SheetHeader } from "./ui";
import { displayTitle } from "../lib/noteLabel";
import { containsTitle } from "../lib/noteSearch";
import { listsAsNote } from "../lib/nodeTags";
import EmptyState from "./EmptyState";

/** Lists membership of the whole board, independent of graph filters. The
 * writer owns acknowledgement/errors; this picker retains input until it
 * accepts the placement. Mount a new picker for each board/opening.
 * A note from another space than the board's says which space it is in, so the
 * person knows before picking; who may then see the card is the placement's
 * reminder (onAdd → useBoardWorkspace `placeExistingNote`), not decided here. */
export default function CanvasNotePicker({ canvasId, onAdd, onAdded, onClose }: {
  canvasId: string;
  onAdd: (nodeId: string) => Promise<unknown>;
  onAdded: (nodeId: string) => void;
  onClose: () => void;
}) {
  const nodes = useAllNodes();
  const { canvas } = useBoardPane();
  const { spaces } = useSpaces(useOnline());
  // A tag's board has no space: its cards come from every space, so none is marked.
  const boardSpace = boardSpaceId(nodes, canvasId);
  const [query, setQuery] = useState("");
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const onBoard = new Set(canvas?.id === canvasId ? canvas.data.nodes.map((n) => n.nodeId) : []);
  const search = query.trim().toLowerCase();
  const matches = nodes.filter((n) => listsAsNote(n) && n.id !== canvasId && !onBoard.has(n.id))
    .filter((n) => !search || containsTitle(search, n.title)).slice(0, 12);

  async function add(nodeId: string) {
    if (busy.current || canvas?.id !== canvasId) return;
    busy.current = true; setWorking(true);
    try {
      // false: the person declined at the reminder about who can see the card (nothing was placed).
      const placed = await onAdd(nodeId);
      if (placed !== false && mounted.current) onAdded(nodeId);
    } catch (error) {
      // The common helper avoids a second toast if the writer already reported.
      writeErrors.report(error, addToast);
    } finally {
      busy.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  return <Modal label={t("Add existing note")} className="canvas-add-overlay" busy={working} onClose={onClose}>
    <div className="canvas-add-popover ui-surface--float">
    <SheetHeader title={t("Add existing note")} onClose={onClose} />
    <SearchField value={query} onValueChange={setQuery} label={t("Search notes to add…")} />
    {working && <div className="canvas-add-status" role="status">{t("Adding…")}</div>}
    <div className="canvas-add-results" aria-busy={working}>
      {matches.length === 0 && !working && <EmptyState size="inline" as="div" title={t("No notes match")} />}
      {matches.map((n) => {
        const elsewhere = !!boardSpace && !!n.space_id && n.space_id !== boardSpace;
        const space = elsewhere ? spaces.find((s) => s.id === n.space_id) : undefined;
        const Icon = space?.kind === "personal" ? Lock : Users;
        return <Pressable type="button" key={n.id} className="canvas-add-item" disabled={working}
          title={displayTitle(n.title)} onClick={() => void add(n.id)}>
          <span className="canvas-add-title phone-list-text">{displayTitle(n.title)}</span>
          {elsewhere && <span className="canvas-add-space"><Icon size={12} aria-hidden="true" />{space ? spaceLabel(space) : t("Shared space")}</span>}
        </Pressable>;
      })}
    </div>
    </div>
  </Modal>;
}
