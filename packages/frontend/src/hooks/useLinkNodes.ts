import { useRef } from "react";
import type { ContentNode } from "../lib/api";
import { useAllNodes } from "../lib/appStore";

/** The notes a [[link]] in rendered Markdown (an AI answer, a review card) can name, as the same array until one of them is added,
 *  removed, renamed or moved to another space. The store hands out a new array for every save of any note; given that, the Markdown
 *  reader would rebuild the text (and drop the selection) each time the note beside the panel is saved. */
export function useLinkNodes(): ContentNode[] {
  const nodes = useAllNodes();
  const held = useRef<{ nodes: ContentNode[]; names: string }>({ nodes, names: "" });
  const names = nodes.map((n) => `${n.id}\u0000${n.title}\u0000${n.slug}\u0000${n.space_id ?? ""}\u0000${n.deleted_at ? 1 : 0}`).join("\u0001");
  if (held.current.names !== names) held.current = { nodes, names };
  return held.current.nodes;
}
