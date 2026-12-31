// What the workspace graph is about, from what the app holds.

import { TASKS_NOTE_TITLE } from "@onden/markdown";
import { isTag } from "@onden/markdown/contract";
import type { ContentNode, NodeEdge, Tag } from "../../lib/api";
import { tasksNoteId } from "../../lib/dayNode";
import { TAG_LINK_KIND } from "../../lib/edgeKinds";
import { nodeIndexOf } from "../../lib/nodeIndex";
import { buildTree } from "./graphGroups";
import type { Link } from "./graphPage";
import { graphView } from "./graphVisibility";

/** The 「任務」 note the app keeps in each space for tasks with no day. By its id, so a note the
 *  person called 「任務」 is drawn. */
const isAppNote = (n: ContentNode, personal: string | null) => {
  const space = n.space_id ?? personal;
  return !!space && n.title === TASKS_NOTE_TITLE && n.id === tasksNoteId(space);
};

/** What the graph is about: the person's notes, their tags, and the links between them. */
export function workspaceGraphData(nodes: readonly ContentNode[], edges: readonly NodeEdge[], tags: readonly Tag[], personal: string | null) {
  const view = graphView(nodes.filter((n) => !isAppNote(n, personal)), edges, tags);
  const byId = nodeIndexOf(view.nodes);
  const notes = view.nodes.filter((n) => !isTag(n));
  const note = (id: string) => { const n = byId.get(id); return !!n && !isTag(n); };
  const seen = new Set<string>();
  const links: Link[] = view.lines.flatMap((l): Link[] => {
    if (l.type === "parent" || !note(l.source)) return [];
    const tag = l.type === TAG_LINK_KIND;
    if (tag ? !byId.has(l.target) : !note(l.target)) return [];
    // Two notes are linked once, however many ways and kinds.
    const key = tag ? `#${l.source} ${l.target}` : [l.source, l.target].sort().join(" ");
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ source: l.source, target: l.target, ...(tag || !note(l.target) ? { tag: true } : {}) }];
  });
  const tree = buildTree(notes.map((n) => ({ id: n.id, parentId: n.parent_id ?? null, createdAt: n.created_at ?? "" })));
  return { byId, notes, links, tree };
}
