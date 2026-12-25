// The one note search (reads.notes.search): the sidebar and the command palette
// (and the `((` / `[[` pickers) ask here, so one query gives the same notes in
// the same order from either door.
//
// Order of answers:
//   1. the server, waited for no longer than any read (lib/api.ts
//      readWithDeadline) (pgroonga; #tag and key:value filters; only what the reader
//      may see; title equal to / starting with the text first). It answers any
//      text of one grapheme or more: there is no "too short to ask" here;
//   2. only when the network is down, the server does not answer in time or the request fails for a retryable reason,
//      this device's own index (localCopy.search, same title-first order), with
//      #tag filtered from the store; key:value cannot be, which the outcome says,
//      and note bodies this device has not downloaded yet cannot be searched,
//      which the outcome says too (`bodiesMayBeMissing`).
//      A page whose backend is in this browser (lib/hostCapabilities.ts
//      "deviceSync") asks it with no network (backendReachable), and has no
//      index of its own: the loaded notes stand in for it (localRows);
//   3. when that source found nothing, a typo-tolerant match over the loaded
//      notes (Fuse.js);
//   4. online with semantic search on and plain text in the query: a few notes
//      whose meaning is near it, after everything above (never ahead of an
//      exact match, never holding it back more than MEANING_GRACE_MS; offline there is none).
// The query syntax is @onden/markdown parseSearchQuery, the parser the server
// itself uses. A text of only excluded words finds nothing, from any source.

import { backendReachable } from "../browserNetwork";
import { hostCan } from "../hostCapabilities";
import { containsTitle } from "../noteSearch";
import { loadFuse } from "../lazyFuse";
import { cutToUnits, graphemeCount, parseSearchQuery, type Snippet } from "@onden/markdown";
import { parseTextQuery, SEARCH_QUERY_MAX_CHARS, SEMANTIC_QUERY_MIN_GRAPHEMES } from "@onden/markdown/contract";
import { api, nodeNeedsBody, readWithDeadline, type ContentNode } from "../api";
import { shellFeatureOnIn } from "../shellFeatures";
import { moduleReads } from "./moduleReads";
import { getAppState, selectSearchableNodes } from "../appStore";
import { nodeTagIds, tagMembersResolver } from "../nodeTags";
import { byUpdatedDesc } from "../noteOrder";
import { classifyWriteFailure } from "./writeErrors";
import { localCopy } from "./sync";

export type NoteSearchRow = {
  id: string;
  title: string;
  node_type: string;
  snippet: Snippet | null;
  /** The server's search hit the note's PDF text on this page and line (services/nodeSearch.ts); opening the note goes there. */
  pdf_hit?: { page: string; y: number };
  /** Half-open [start, end) ranges of `title` a typo-tolerant match hit; absent for other rows. */
  titleRanges?: [number, number][];
};

export type NoteSearchOutcome = {
  rows: NoteSearchRow[];
  /** The rows come from this device's copy, not the server. */
  offline: boolean;
  /** The query holds key:value filters this device could not apply (offline). */
  fieldFilterSkipped: boolean;
  /** The rows come from this device's copy and some note bodies are not on it yet, so a note
   *  matching only in its body may be missing: the list may be incomplete, never "nothing matches". */
  bodiesMayBeMissing: boolean;
};

/** As many rows as the server returns by default (services/nodeSearch.ts). */
const RESULT_LIMIT = 30;
/** How long the meaning search, which may be loading its model, may still take once the exact one has answered. */
const MEANING_GRACE_MS = 1_500;

export async function searchNotes(typed: string, { signal }: { signal?: AbortSignal } = {}): Promise<NoteSearchOutcome> {
  // A pasted text is searched by its first words: the server answers at most this many characters (never in the middle of a character).
  const query = cutToUnits(typed, SEARCH_QUERY_MAX_CHARS);
  const parsed = parseSearchQuery(query);
  // Only excluded words (`-java`): nothing matches, as the server answers. The typo, meaning and device matches read
  // the text as words to look for, so none of them is asked.
  const { groups, excluded } = parseTextQuery(parsed.text);
  if (excluded.length > 0 && groups.length === 0) return { rows: [], offline: false, fieldFilterSkipped: false, bodiesMayBeMissing: false };
  const online = backendReachable();
  if (online) {
    try {
      // Asked together: the meaning search waits on a model, the exact one must not wait behind it.
      const meaning = meaningRows(parsed, signal);
      const rows = await readWithDeadline((read) => api<NoteSearchRow[]>(`/api/nodes/search?q=${encodeURIComponent(query)}`, { signal: read }), signal);
      const byMeaning = await withinGrace(meaning);
      return { rows: withMeaning(rows.length > 0 ? rows : await fuzzyRows(parsed), byMeaning), offline: false, fieldFilterSkipped: false, bodiesMayBeMissing: false };
    } catch (error) {
      if (signal?.aborted || classifyWriteFailure(error) !== "retryable") throw error;
    }
  }
  const fieldFilterSkipped = parsed.attrs.length > 0;
  const local = await localRows(parsed);
  // Only text is read from bodies; a filters-only query never needs them.
  // A page with no index of its own searches the loaded notes: a note whose body is not loaded yet cannot be found by it.
  const bodiesMayBeMissing = !!parsed.text && (hostCan("deviceSync") ? selectSearchableNodes(getAppState()).some(nodeNeedsBody) : await localCopy.hasBodiesMissing());
  return { rows: local.length > 0 ? local : await fuzzyRows(parsed), offline: true, fieldFilterSkipped, bodiesMayBeMissing };
}

type Parsed = ReturnType<typeof parseSearchQuery>;

/** Only a workspace whose server says semantic search is on (an older server sends no list: off). */
function meaningSearchOn(): boolean {
  const modules = getAppState().data.workspace?.modules;
  return Array.isArray(modules) && shellFeatureOnIn(modules, "meaning-search");
}

/** Notes near the query's meaning. The filters (#tag, key:value) cannot be applied to them, so a query with
 *  one asks for none. A failure here costs only the extra rows, never the exact answer. */
async function meaningRows(parsed: Parsed, signal?: AbortSignal): Promise<NoteSearchRow[]> {
  // One character is not a meaning (and each key would cost a model call): only the meaning search has this floor, the exact answer never does.
  if (graphemeCount(parsed.text) < SEMANTIC_QUERY_MIN_GRAPHEMES || parsed.tags.length > 0 || parsed.attrs.length > 0 || !meaningSearchOn()) return [];
  try {
    const hits = await moduleReads.semantic.search(parsed.text, signal);
    const byId = new Map(selectSearchableNodes(getAppState()).map((node) => [node.id, node]));
    return hits.flatMap(({ id }) => {
      const node = byId.get(id);
      return node ? [{ id, title: node.title, node_type: node.node_type, snippet: null }] : [];
    });
  } catch {
    return [];
  }
}

/** The meaning rows if they are here within the grace, else none. */
async function withinGrace(meaning: Promise<NoteSearchRow[]>): Promise<NoteSearchRow[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<NoteSearchRow[]>((resolve) => { timer = setTimeout(resolve, MEANING_GRACE_MS, []); });
  try { return await Promise.race([meaning, late]); } finally { clearTimeout(timer); }
}

function withMeaning(rows: NoteSearchRow[], byMeaning: NoteSearchRow[]): NoteSearchRow[] {
  const seen = new Set(rows.map((row) => row.id));
  const extra = byMeaning.filter((row) => !seen.has(row.id));
  return [...rows, ...extra.splice(0, Math.max(0, RESULT_LIMIT - rows.length))];
}

/** The loaded notes carrying every #tag of the query (the tag, its child tags and
 *  the tags extending it, as the server counts them). key:value is not read here. */
function withTags(parsed: Parsed): ContentNode[] {
  const state = getAppState();
  const nodes = selectSearchableNodes(state);
  if (parsed.tags.length === 0) return nodes;
  const membersOf = tagMembersResolver(state.data.tags ?? []);
  return nodes.filter((node) => {
    const own = nodeTagIds(node);
    return parsed.tags.every((name) => own.some((id) => membersOf(name).has(id)));
  });
}

async function localRows(parsed: Parsed): Promise<NoteSearchRow[]> {
  const candidates = withTags(parsed);
  const byId = new Map(candidates.map((node) => [node.id, node]));
  const toRow = (node: ContentNode, snippet: Snippet | null): NoteSearchRow => ({ id: node.id, title: node.title, node_type: node.node_type, snippet });
  if (!parsed.text) {
    // Filters only: newest first, as on the server. Key:value alone leaves nothing to match on.
    if (parsed.tags.length === 0) return [];
    return [...candidates].sort(byUpdatedDesc).slice(0, RESULT_LIMIT).map((node) => toRow(node, null));
  }
  // The mirror holds no task rows; a note hidden from the tree stays findable, as on the server.
  // A failing local index is a failed search (neither door has an answer), not "no results".
  // A page whose notes the backend in this browser keeps has no index here (no local copy): the loaded notes stand in
  // for it, the text anywhere in the title first, then in the body (a body not loaded is not searched).
  const hits = hostCan("deviceSync") ? loadedHits(parsed.text, candidates) : await (parsed.tags.length > 0 ? localCopy.search(parsed.text, [...byId.keys()]) : localCopy.search(parsed.text));
  return hits.flatMap(({ id, snippet }) => {
    const node = byId.get(id);
    return node ? [toRow(node, snippet)] : [];
  }).slice(0, RESULT_LIMIT);
}

/** The loaded notes holding `text` (lib/noteSearch.ts containsTitle), in the title first, then in the body. */
function loadedHits(text: string, candidates: readonly ContentNode[]): { id: string; snippet: null }[] {
  const has = (value: string | null | undefined) => containsTitle(text, value ?? "") !== null;
  return [...candidates.filter((node) => has(node.title)), ...candidates.filter((node) => !has(node.title) && has(node.markdown))].map((node) => ({ id: node.id, snippet: null }));
}

/** Typo-tolerant match (Fuse.js) over the loaded notes, for what the exact
 *  sources did not find. Needs text to compare; filters narrow the notes. */
async function fuzzyRows(parsed: Parsed): Promise<NoteSearchRow[]> {
  if (!parsed.text || parsed.attrs.length > 0) return [];
  // The snippet code loads with Fuse: only this typo-tolerant path (after the exact sources found nothing) needs it here.
  const [Fuse, { snippetAround }] = await Promise.all([loadFuse(), import("@onden/markdown/snippet")]);
  const fuse = new Fuse(withTags(parsed), {
    keys: [{ name: "title", weight: 2 }, { name: "markdown", weight: 0.5 }],
    threshold: 0.4,
    includeScore: true,
    includeMatches: true,
    minMatchCharLength: 2,
    ignoreLocation: true,
  });
  return fuse.search(parsed.text, { limit: RESULT_LIMIT }).map((result) => {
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
}
