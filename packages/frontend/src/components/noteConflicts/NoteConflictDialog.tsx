// 「比較」 for a note with two versions: what differs between what the note shows and a version beside it, and the three choices. Everything about the
// versions comes from and goes back to lib/data noteConflicts; this screen only shows a view and names a choice.
import { useCallback, useEffect, useState } from "react";
import type { NoteConflictChoice, NoteConflictPart, NoteConflictView } from "@onden/contract";
import { noteConflicts, writeErrors } from "../../lib/data";
import { addToast, useOnline } from "../../lib/appStore";
import { useT } from "../../lib/i18n";
import ShellDialog from "../ShellDialog";
import { TextCompare } from "../compare";
import { Button, FieldError, Segmented, SheetHeader } from "../ui";
import ConflictFields from "./ConflictFields";
import "./NoteConflictDialog.css";

const PART_LABEL: Record<NoteConflictPart, string> = { text: "the note's text", title: "the title", place: "where it is", other: "other details" };

/** What one choice would leave out; nothing while it leaves out nothing. */
function DroppedByChoice({ says, paragraphs = [] }: { says: string; paragraphs?: string[] }) {
  if (paragraphs.length === 0) return null;
  return (
    <>
      <p>{says}</p>
      <ul>{paragraphs.map((paragraph, i) => <li key={i}>{paragraph}</li>)}</ul>
    </>
  );
}

export default function NoteConflictDialog({ noteId, onClose }: { noteId: string; onClose: () => void }) {
  const tr = useT();
  const online = useOnline();
  const [view, setView] = useState<NoteConflictView | null>(null);
  const [picked, setPicked] = useState(0);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => noteConflicts.read(noteId).then(
    (read) => { setView(read); setPicked(0); setError(null); },
    (failure: unknown) => setError(writeErrors.message(failure)),
  ), [noteId]);
  useEffect(() => { if (online) void load(); }, [online, load]);

  async function choose(choice: NoteConflictChoice) {
    if (!view || busy) return;
    setBusy(true);
    setError(null);
    setChanged(false);
    try {
      const done = await noteConflicts.resolve(view, choice);
      if (done === "changed") {
        setChanged(true);
        await load();
        return;
      }
      const event = done.undo_event_id;
      addToast(
        choice === "keep" ? tr("Kept this version. The other one is in version history.") : tr("Done. What was there is in version history."),
        "success",
        event ? { label: tr("Undo"), onClick: () => void noteConflicts.undo(noteId, event).catch((failure) => addToast(writeErrors.message(failure), "error")) } : undefined,
      );
      onClose();
    } catch (failure) {
      setError(writeErrors.message(failure));
    } finally { setBusy(false); }
  }

  const version = view?.versions[picked];
  const disabled = busy || !online;
  return (
    <ShellDialog label={tr("Two versions")} className="note-conflict-dialog" sheet busy={busy} onClose={onClose}>
      <SheetHeader title={tr("Two versions")} onClose={onClose} closeDisabled={busy} />
      {!online && <p role="status">{tr("Connect to the server to compare and choose.")}</p>}
      {changed && <p role="status">{tr("The note changed while you were looking. Look again, then choose.")}</p>}
      {error && <FieldError>{error}</FieldError>}
      {online && !view && !error && <p>{tr("Loading…")}</p>}
      {view && view.parts.length === 0 && <p role="status">{tr("No note has two versions now.")}</p>}
      {view && view.parts.length > 0 && (
        <>
          {view.versions.length > 1 && (
            <Segmented label={tr("Other version")} value={String(picked)} onChange={(v: string) => setPicked(Number(v))}
              options={view.versions.map((_, i) => ({ value: String(i), label: tr("Version {n}", { n: i + 1 }) }))} />
          )}
          {version && version.title !== null && (
            <p className="note-conflict-title">{tr("Title here: “{now}”. Other title: “{other}”.", { now: view.current.title, other: version.title })}</p>
          )}
          {version && version.text !== null && (
            <div className="note-conflict-compare">
              <TextCompare before={view.current.text} after={version.text} beforeLabel={tr("Shown now")} afterLabel={tr("Other version")} />
            </div>
          )}
          <ConflictFields fields={view.fields} />
          {view.can_resolve && [view.keep_drops, version?.drops, view.both_drops].some((list) => list?.length) && (
            <div className="note-conflict-drops">
              <DroppedByChoice says={tr("Keeping this one leaves out these paragraphs:")} paragraphs={view.keep_drops} />
              <DroppedByChoice says={tr("Using the other version removes these paragraphs:")} paragraphs={version?.drops} />
              <DroppedByChoice says={tr("Keeping the words of both leaves out these paragraphs:")} paragraphs={view.both_drops} />
            </div>
          )}
          {!version && <p>{tr("Differs in: {parts}", { parts: view.parts.map((p) => tr(PART_LABEL[p])).join(tr(", ")) })}</p>}
          {view.can_resolve ? (
            <div className="note-conflict-choices">
              <Button variant="primary" disabled={disabled} onClick={() => void choose("keep")}>{tr("Keep this one")}</Button>
              {version && <Button disabled={disabled} onClick={() => void choose({ use: version.id })}>{tr("Use the other one")}</Button>}
              {view.versions.some((v) => v.text !== null) && <Button disabled={disabled} onClick={() => void choose("both")}>{tr("Keep the words of both")}</Button>}
            </div>
          ) : <p role="status">{tr("You can read this note but not change it, so you cannot choose.")}</p>}
        </>
      )}
    </ShellDialog>
  );
}
