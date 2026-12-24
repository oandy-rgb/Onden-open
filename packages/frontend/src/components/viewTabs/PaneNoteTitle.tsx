import { useEffect, useRef, type KeyboardEvent } from "react";
import NoteTitleField from "../NoteTitleField";
import { useTitleRename } from "../../hooks/useTitleRename";
import { nodeNeedsBody, type ContentNode } from "../../lib/api";
import { drafts } from "../../lib/data";
import { isEnterKey, isImeComposing } from "../../lib/keys";

/** The note's title above a note view's pane, for a note that shows no 「內容」 tab (a note born handwritten): the title field
 *  is otherwise on that tab. Typed text is saved the way the content tab's title is (lib/data drafts), offline included. */
export default function PaneNoteTitle({ node, canEdit }: { node: ContentNode; canEdit: boolean }) {
  // A row whose body is not on this device yet cannot start a draft: its title shows, read-only, until it is.
  const loaded = nodeNeedsBody(node) ? null : node;
  useEffect(() => loaded ? drafts.join(loaded) : undefined, [loaded?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (loaded) drafts.applyRemote(loaded); }, [loaded]);
  const draft = drafts.useSnapshot(node.id)?.title ?? node.title;
  const rename = useTitleRename(node.id);
  const field = useRef<HTMLTextAreaElement>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!isEnterKey(event) || isImeComposing(event)) return;
    event.preventDefault();
    field.current?.blur();
  };
  return (
    <div className="view-pane-note-title" onBlur={rename.settled}>
      <NoteTitleField fieldRef={field} value={draft} readOnly={!canEdit || !loaded} onKeyDown={onKeyDown}
        onType={(title) => { rename.typed(); drafts.type(node.id, { title }); }} />
    </div>
  );
}
