import ShellDialog from "../../components/ShellDialog";
import { useNode } from "../../lib/appStore";
import { displayTitle } from "../../lib/noteLabel";
import { useT } from "../../lib/i18n";
import PublishNoteRow from "./PublishNoteRow";
import "./PublishNoteDialog.css";

/** Where one note stands on the site and what can be done about it, opened from the note's ⋯. */
export default function PublishNoteDialog({ nodeId, onClose }: { nodeId: string; onClose: () => void }) {
  const t = useT();
  const node = useNode(nodeId);
  return (
    <ShellDialog label={t("Site publishing")} className="publish-note-dialog" sheet onClose={onClose}>
      {node && <><h2 className="publish-note-title">{displayTitle(node.title)}</h2><PublishNoteRow node={node} readOnly={false} /></>}
    </ShellDialog>
  );
}
