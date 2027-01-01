import { useState, type ReactNode } from "react";
import { useDismiss } from "../hooks/useEscapeKey";
import { useT } from "../lib/i18n";
import { DockedSheet, SheetDockSizeButton, SheetHeader, type SheetDockHeight } from "./ui";
import "./NoteMargin.css";

/** A phone's frame of the info panel (components/NodeInspector `sheet`): the shared docked bottom panel over the note,
 *  half the screen or full. Dragged down from half, ×, Esc and Back all close it. It is an overlay: opening, raising
 *  and closing it leave the note where it was read. */
export default function NoteInfoSheet({ noteId, className, onClose, title, actions, children }: {
  noteId: string; className: string; onClose: () => void;
  /** What the sheet shows: 「有關」, or the panel's tabs where it has more than one. */
  title: ReactNode;
  /** Drawn in the header before the size button (the ＋). */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const [height, setHeight] = useState<SheetDockHeight>("half");
  const change = (next: SheetDockHeight) => { if (next === "bar") onClose(); else setHeight(next); };
  useDismiss(onClose, true);
  return (
    <DockedSheet label={t("Info")} className="note-info-sheet" overlay dock={{ height, onHeightChange: change, bar: null }}>
      <SheetHeader title={title} onClose={onClose} actions={<>{actions}<SheetDockSizeButton height={height} onHeightChange={change} /></>} />
      <div data-note-id={noteId} className={className}>{children}</div>
    </DockedSheet>
  );
}
