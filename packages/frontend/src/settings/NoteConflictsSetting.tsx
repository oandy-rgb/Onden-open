// Settings › 資料與備份 › 有兩個版本的筆記: the notes two of the person's devices changed before they synced (lib/data noteConflicts; backend
// services/noteConflicts.ts). Read when the row is drawn; draws nothing while there is none. Each note can be opened, or its version shown here kept: one write of the
// person's, which ends the conflict on every device it reaches and changes nothing the note shows. To use the other version, the person edits the note. An attribute
// that differs is written out, by name with both values, so nothing is chosen unseen.
import { useState } from "react";
import { useT } from "../lib/i18n";
import { attributeValues, isUuid } from "@onden/markdown";
import type { NoteConflictPart } from "@onden/contract";
import { noteConflicts, useNoteConflicts, writeErrors } from "../lib/data";
import type { SettingContext } from "../lib/settingsTypes";
import { Button, FieldError } from "../components/ui";
import { DataRow } from "./DataRow";
import "./NoteConflictsSetting.css";

const PART_LABEL: Record<NoteConflictPart, string> = { text: "the note's text", title: "the title", place: "where it is", other: "other details" };

export function NoteConflictsSetting({ ctx }: { ctx: SettingContext }) {
  const tr = useT();
  const { notes } = useNoteConflicts(ctx.online);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ note: string; message: string } | null>(null);
  const [kept, setKept] = useState<string | null>(null);
  if (notes.length === 0 && !kept) return null;

  // a value as a person reads it: a list's items, nothing for no value, never an id
  const value = (raw: string) => attributeValues(raw).map((v) => (isUuid(v) ? tr("another note") : v)).join(tr(", ")) || tr("(no value)");

  async function keep(noteId: string, title: string) {
    if (busy) return;
    setBusy(noteId);
    setError(null);
    setKept(null);
    try {
      await noteConflicts.keepShown(noteId);
      setKept(title);
    } catch (failure) {
      setError({ note: noteId, message: writeErrors.message(failure) });
    } finally { setBusy(null); }
  }

  return (
    <DataRow
      className="note-conflicts"
      title={tr("Notes with two versions")}
      hint={notes.length > 0
        ? tr("{n} notes were changed on two of your devices before they synced. Keep the version shown here, or open the note and edit it.", { n: notes.length })
        : tr("No note has two versions now.")}
    >
      {kept && <p className="note-conflicts-done" role="status">{tr("Kept the version shown here of “{title}”.", { title: kept })}</p>}
      {notes.length > 0 && (
        <ul className="note-conflicts-list">
          {notes.map((note) => {
            const title = note.title.trim() || tr("Untitled");
            return (
              <li key={note.note_id} className="note-conflicts-item">
                <div className="note-conflicts-text">
                  <p className="note-conflicts-title">{title}</p>
                  <p className="note-conflicts-parts">{tr("Differs in: {parts}", { parts: note.parts.map((p) => tr(PART_LABEL[p])).join(tr(", ")) })}</p>
                  {(note.fields ?? []).map((field) => (
                    <p key={field.name} className="note-conflicts-parts">
                      {tr("{name}: kept as “{shown}”, other “{other}”", { name: field.name, shown: value(field.shown), other: field.others.map(value).join(tr(", ")) })}
                    </p>
                  ))}
                  {error && error.note === note.note_id && <FieldError>{error.message}</FieldError>}
                </div>
                <div className="note-conflicts-actions" role="group" aria-label={title}>
                  {ctx.openNote && <Button onClick={() => ctx.openNote!(note.note_id)}>{tr("Open note")}</Button>}
                  <Button variant="primary" disabled={!ctx.online || busy !== null} onClick={() => void keep(note.note_id, title)}>
                    {busy === note.note_id ? tr("Keeping…") : tr("Keep this version")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </DataRow>
  );
}
