import { displayTitle } from "../../lib/noteLabel";
import type { ContentNode, Tag } from "../../lib/api";
import { useOnline, useCanvasMemberships } from "../../lib/appStore";
import { useCapabilities } from "../../lib/capabilities";
import { useT } from "../../lib/i18n";
import { isViewModuleTag } from "../../modules";
import type { ViewOwner } from "../../lib/data";
import { isRetiredBoardKind, ownsBoard } from "../../lib/whiteboardNote";
import { TAG_NODE_TYPE } from "@onden/markdown/contract";

/** What the tab row and the pane of a page need to know about it: whose views
 *  they are, whether the person may change them, and what the page earns (a whiteboard). */
export type ViewOwnerInfo = {
  owner: ViewOwner & { name: string };
  canManage: boolean;
  /** Cards sit on this page's own board (or it is still of the retired kind
   *  'canvas'): its whiteboard tab shows by itself. */
  hasBoard: boolean;
  /** The note is still of the retired board kind: it opens on its whiteboard. */
  retiredBoard: boolean;
};

/** The page's view owner: a tag, else a note. Null when nothing is open, or for
 *  a retired layout's tag (#月曆…), which has no views of its own. */
export function useViewOwner(node: ContentNode | null, tag: Tag | null): ViewOwnerInfo | null {
  const t = useT();
  const memberships = useCanvasMemberships();
  const online = useOnline();
  const { canEdit } = useCapabilities(online);
  const id = tag?.id ?? node?.id ?? null;
  if (!id || (tag && isViewModuleTag(tag))) return null;
  return {
    owner: tag
      ? { kind: "tag", id: tag.id, name: tag.schema_module ? t(tag.name) : tag.name }
      : { kind: "node", id: node!.id, name: displayTitle(node!.title) },
    canManage: tag ? canEdit({ node_type: TAG_NODE_TYPE, space_id: null }) : canEdit(node!),
    hasBoard: !tag && !!node && ownsBoard(node, memberships),
    retiredBoard: !tag && !!node && isRetiredBoardKind(node),
  };
}
