// Settings › 資料與備份 › 有兩個版本的筆記: the notes two of the person's devices changed before they synced (lib/data noteConflicts; backend
// services/noteConflicts.ts). Read when the row is drawn; draws nothing while there is none. 「比較」 opens the same screen as the line above the note
// (components/noteConflicts).
import { useState } from "react";
import { useT } from "../lib/i18n";
import type { NoteConflictPart } from "@onden/contract";
import { useNoteConflicts } from "../lib/data";
import { ConflictFields, NoteConflictDialog } from "../components/noteConflicts";
import type { SettingContext } from "../lib/settingsTypes";
import { Button } from "../components/ui";
import { DataRow } from "./DataRow";
import "./NoteConflictsSetting.css";

const PART_LABEL: Record<NoteConflictPart, string> = { text: "the note's text", title: "the title", place: "where it is", other: "other details" };

export function NoteConflictsSetting({ ctx }: { ctx: SettingContext }) {
  const tr = useT();
  const { notes } = useNoteConflicts(ctx.online);
  const [comparing, setComparing] = useState<string | null>(null);
  if (notes.length === 0 && !comparing) return null;

  return (
    <DataRow
      className="note-conflicts"
      title={tr("Notes with two versions")}
      hint={notes.length > 0
        ? tr("{n} notes were changed on two of your devices before they synced. Compare them and choose.", { n: notes.length })
        : tr("No note has two versions now.")}
    >
      {notes.length > 0 && (
        <ul className="note-conflicts-list">
          {notes.map((note) => {
            const title = note.title.trim() || tr("Untitled");
            return (
              <li key={note.note_id} className="note-conflicts-item">
                <div className="note-conflicts-text">
                  <p className="note-conflicts-title">{title}</p>
                  <p className="note-conflicts-parts">{tr("Differs in: {parts}", { parts: note.parts.map((p) => tr(PART_LABEL[p])).join(tr(", ")) })}</p>
                  <ConflictFields fields={note.fields} className="note-conflicts-parts" />
                </div>
                <div className="note-conflicts-actions" role="group" aria-label={title}>
                  {ctx.openNote && <Button onClick={() => ctx.openNote!(note.note_id)}>{tr("Open note")}</Button>}
                  <Button variant="primary" onClick={() => setComparing(note.note_id)}>{tr("Compare")}</Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {comparing && <NoteConflictDialog noteId={comparing} onClose={() => setComparing(null)} />}
    </DataRow>
  );
}
