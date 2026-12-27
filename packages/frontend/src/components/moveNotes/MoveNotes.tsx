// The one quiet line above a note of which a merge placed something otherwise than one side had it, with its list. Nothing is drawn or asked for while there is
// none. It opens nothing by itself; 「知道了」 takes one away on every device of the account.
import { useEffect, useRef } from "react";
import { ChevronDown } from "lucide-react";
import { plainText } from "@onden/markdown";
import type { MoveNote } from "@onden/contract";
import { tn, useT } from "../../lib/i18n";
import { markMoveNotesRead, useUnreadMoveNotes } from "../../lib/moveNotesSeen";
import { Button, Pressable } from "../ui";
import { openMoveNotes, useMoveNotesOpen } from "./openStore";
import "./MoveNotes.css";

const SAYS: Record<MoveNote["kind"], string> = {
  moved_twice: "Two devices moved this paragraph to different places. It is where the later move put it.",
  join_lost: "Another device joined two lines, but one of them was moved away at the same time, so they are not joined.",
};

export default function MoveNotes({ nodeId }: { nodeId: string }) {
  const tr = useT();
  const notes = useUnreadMoveNotes(nodeId);
  const open = useMoveNotesOpen(nodeId);
  const root = useRef<HTMLDivElement>(null);
  // A mark far down the note opened it: bring the list into view.
  useEffect(() => { if (open) root.current?.scrollIntoView?.({ block: "nearest" }); }, [open]);
  useEffect(() => () => openMoveNotes(null), [nodeId]);
  if (notes.length === 0) return null;
  const listId = `move-notes-${nodeId}`;
  return (
    <div className="move-notes" ref={root}>
      <Pressable className="move-notes-line tap-target" aria-expanded={open} aria-controls={listId} onClick={() => openMoveNotes(open ? null : nodeId)}>
        <ChevronDown size={12} aria-hidden="true" className="move-notes-chev" />
        {tn("1 move was settled by the later one", "{n} moves were settled by the later one", notes.length)}
      </Pressable>
      {open && (
        <ul id={listId} className="move-notes-list">
          {notes.map((note) => (
            <li key={note.key}>
              <div className="move-notes-text"><strong>{plainText(note.preview) || note.preview}</strong><span>{tr(SAYS[note.kind])}</span></div>
              <Button size="sm" className="tap-target" onClick={() => markMoveNotesRead([note])}>{tr("Got it")}</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
