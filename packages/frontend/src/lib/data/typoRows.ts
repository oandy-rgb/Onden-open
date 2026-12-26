// Typo-tolerant note matching (Fuse.js), the last step of the one note search (noteSearch.ts). Its own file so that none
// of it is in the boot JS; lib/offlineWarmup.ts fetches it ahead for offline.
import type { Snippet } from "@onden/markdown";
import type { ContentNode } from "../api";
import { loadFuse } from "../lazyFuse";
import type { LimitedRows, NoteSearchRow } from "./noteSearch";

/** `match`: how short a match still counts (the caller's: a search rule, kept with the search). */
export async function typoRows(text: string, notes: ContentNode[], limit: number, match: { minMatchCharLength: number }): Promise<LimitedRows> {
  // The snippet code loads with Fuse: only this typo-tolerant path (after the exact sources found nothing) needs it here.
  const [Fuse, { snippetAround }] = await Promise.all([loadFuse(), import("@onden/markdown/snippet")]);
  const fuse = new Fuse(notes, {
    keys: [{ name: "title", weight: 2 }, { name: "markdown", weight: 0.5 }],
    threshold: 0.4,
    includeScore: true,
    includeMatches: true,
    ...match,
    ignoreLocation: true,
  });
  const hits = fuse.search(text);
  const rows = hits.slice(0, limit).map((result): NoteSearchRow => {
    const node = result.item;
    const titleMatch = result.matches?.find((m) => m.key === "title");
    const markdownMatch = result.matches?.find((m) => m.key === "markdown");
    // The fuzzy hit's own text is the term: the same snippetAround (and
    // contract) as every other search, around what Fuse matched.
    let snippet: Snippet | null = null;
    if (markdownMatch && markdownMatch.indices.length > 0 && node.markdown) {
      const [start, end] = markdownMatch.indices[0];
      snippet = snippetAround(node.markdown, [node.markdown.slice(start, end + 1)]);
    }
    return { id: node.id, title: node.title, node_type: node.node_type, snippet, titleRanges: (titleMatch?.indices ?? []).map(([a, b]): [number, number] => [a, b + 1]) };
  });
  return { rows, capped: hits.length > limit };
}
