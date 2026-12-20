import type { ContentNode } from "@onden/contract";
import { linkNamesNote } from "@onden/markdown";

/** Whether a `[[label]]` names this note — @onden/markdown's linkNamesNote,
 *  the rule the server's wikilink edges use (title, slug or alias). */
export function nodeMatchesLink(node: Pick<ContentNode, "title" | "slug" | "attrs">, label: string): boolean {
  return linkNamesNote(label, { title: node.title, slug: node.slug, aliases: noteAliases(node.attrs?.aliases) });
}

/** A note's `aliases` attribute: a JSON array (frontmatter import) or one bare alias. */
export function noteAliases(value: string | undefined): string[] {
  if (!value) return [];
  if (!value.startsWith("[")) return [value];
  try {
    const list = JSON.parse(value) as unknown;
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}

export function classNames(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** The parent a node is shown under: its `parent_id` while that note is among `held` (a set of ids, or the store's id index, lib/nodeIndex.ts), else none
 *  (the top). A note deleted for good leaves the notes another device made under it naming it (the server keeps the id, migration 265), and a note made
 *  again under that id has them back. */
export function shownParentId(node: Pick<ContentNode, "parent_id">, held: Pick<ReadonlySet<string>, "has">): string | null {
  return node.parent_id && held.has(node.parent_id) ? node.parent_id : null;
}

/** The nodes in `nodes` that are the parent of another node in `nodes`, in
 *  list order. Linear: the sidebar calls it on every render, and the old
 *  `filter(n => nodes.some(c => c.parent_id === n.id))` was quadratic
 *  (25M comparisons, ~350 ms per render at 5,000 notes). */
export function groupNodes<T extends Pick<ContentNode, "id" | "parent_id">>(nodes: readonly T[]): T[] {
  const parents = new Set<string>();
  for (const node of nodes) if (node.parent_id) parents.add(node.parent_id);
  return nodes.filter((node) => parents.has(node.id));
}

