import { useT } from "../../lib/i18n";
import { sendQuickLine, typeQuickLine, useQuickLine } from "../../lib/quickLines";
import { Button, TextField } from "../ui";

/** 「記一下」: a line typed here goes to the end of the note the pane shows. What is typed belongs to that note, not to
 *  this box (lib/quickLines): another note in the pane shows its own line. */
export default function QuickNote({ noteId }: { noteId: string }) {
  const t = useT();
  const { text, sending } = useQuickLine(noteId);
  return (
    <form className="split-quick" onSubmit={(event) => { event.preventDefault(); void sendQuickLine(noteId); }}>
      <TextField className="ui-text-input split-quick-input" value={text} aria-label={t("Jot down")} placeholder={t("Jot down…")}
        onChange={(event) => typeQuickLine(noteId, event.target.value)} disabled={sending} />
      <Button type="submit" variant="primary" disabled={sending || text.trim() === ""}>{t("Add")}</Button>
    </form>
  );
}
