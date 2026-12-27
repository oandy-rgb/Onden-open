// The line above the notes list after a pane was asked for a note that is not here (lib/data/missingNote).
import { dismissMissingNote, nodeMutations, useMissingNote } from "../lib/data";
import { useT } from "../lib/i18n";
import { X } from "lucide-react";
import { Button } from "./ui";
import "./MissingNoteNotice.css";

/** `inPane`: the copy in the empty note pane, shown only while the list is folded away. */
export default function MissingNoteNotice({ inPane = false }: { inPane?: boolean }) {
  const t = useT();
  const notice = useMissingNote();
  if (!notice) return null;
  const restore = async () => {
    if (!await nodeMutations.undeleteNode(notice.id)) return;
    dismissMissingNote();
    notice.reopen();
  };
  return (
    <div className={inPane ? "missing-note-notice missing-note-notice--pane" : "missing-note-notice"} role="status">
      <p>{notice.deleted ? t("This note has been deleted.") : t("It no longer exists, or you can't see it.")}</p>
      {notice.deleted && <Button variant="ghost" size="sm" onClick={() => void restore()}>{t("Undo")}</Button>}
      <Button variant="icon" size="sm" aria-label={t("Dismiss")} onClick={dismissMissingNote}><X size={16} aria-hidden="true" /></Button>
    </div>
  );
}
