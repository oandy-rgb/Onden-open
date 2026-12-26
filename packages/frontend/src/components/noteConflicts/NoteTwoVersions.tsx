// The one quiet line above a note that holds two versions (lib/data useHasTwoVersions), with 「比較」. Nothing is drawn, loaded or asked for while there
// is none. It stays until the versions are settled: it opens nothing by itself and typing does not touch it.
import { useState } from "react";
import { useHasTwoVersions } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { Button } from "../ui";
import { NoteConflictDialog } from "./LazyNoteConflictDialog";
import "./NoteTwoVersions.css";

export default function NoteTwoVersions({ nodeId }: { nodeId: string }) {
  const tr = useT();
  const two = useHasTwoVersions(nodeId);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = openFor === nodeId;
  if (!two && !open) return null;
  return (
    <>
      {two && (
        <div className="note-two-versions">
          <span>{tr("This note has two versions.")}</span>
          <Button size="sm" className="tap-target" onClick={() => setOpenFor(nodeId)}>{tr("Compare")}</Button>
        </div>
      )}
      {open && <NoteConflictDialog noteId={nodeId} onClose={() => setOpenFor(null)} />}
    </>
  );
}
