// Query blocks frozen for readers (D113, the user's decision): when a note is
// published, each `onden-query` / `onden-base` block in it is evaluated ONCE
// and its result saved as a static list on the note (`query_blocks` in the
// snapshot payload), listing only notes that are themselves published. The
// HTML exports use the same rule: the zip carries the snapshot's lists, and a
// single-note export evaluates at export time, listing only notes on the
// served site. The site never runs a query (@onden/markdown queryBlocks.ts).
//
// The ONE evaluation for both, freezeQueryBlocks:
//   - onden-query: the block parsed as the app parses it (parseQuerySpec),
//     run by the app's own executor (nodeQuery.runNodeQuery — the shared
//     filter compiler, the read policy) as `actor`, restricted to the listed
//     pages (pushed down, so the block's limit counts listed notes only);
//   - onden-base: the same entrance the app's live block reads
//     (services/baseBlockQuery.ts), as `actor`, restricted to the listed pages,
//     in the site's reading: who edited a note is not the reader's to see, so
//     file.modifiedBy / file.lastActor match nothing, and a note's place is
//     not a property.
// Rows carry the listed page's id, title and served slug; nothing else of a
// note leaves, except the columns an onden-base table asks for.

import {
  FROZEN_ROWS_MAX, baseTableColumns, isTitleColumn, parseQuerySpec, queryBlocksIn,
  type FrozenQueryBlock, type FrozenQueryRow, type ParsedQuery,
} from "@onden/markdown";
import type { ActorCtx } from "../../../types.js";
import { nodeQuerySchema, runNodeQuery } from "../../../services/nodeQuery.js";
import { baseView, runBaseBlock } from "../../../services/baseBlockQuery.js";
import { inertUnpublishedWikilinks, publishedAliases, publishedNames } from "./redaction.js";

/** A page a frozen list may name and link: its id, title and slug as the
 *  site serves them. */
export type ListedPage = { id: string; title: string; slug: string };

/** The frozen result of every onden-query / onden-base block in each of
 *  `notes`, keyed by note id (a note without such a block is absent).
 *  Evaluated as `actor` (null: an anonymous reader, who lists nothing) and
 *  listing only `listed` — the published pages for a publish, the served
 *  site's pages for an export. Read-only. */
export async function freezeQueryBlocks(
  workspaceId: string,
  notes: ReadonlyArray<{ id: string; title: string; markdown: string }>,
  scope: { actor: ActorCtx | null; listed: readonly ListedPage[]; /** A frozen cell's link to a page not listed reads as this (siteWords privateText). */ privateText: string },
): Promise<Map<string, FrozenQueryBlock[]>> {
  const out = new Map<string, FrozenQueryBlock[]>();
  const listed = new Map(scope.listed.map((p) => [p.id, p]));
  const ids = [...listed.keys()];
  // What a frozen cell or block label may still name: the listed pages only (redaction.ts).
  let inert: Inert | null = null;
  const listedNames = async (): Promise<Inert> => {
    if (inert) return inert;
    const names = publishedNames(scope.listed, await publishedAliases(ids));
    return inert = (text) => inertUnpublishedWikilinks(text, names, scope.privateText);
  };
  for (const note of notes) {
    const blocks = queryBlocksIn(note.markdown);
    if (blocks.length === 0) continue;
    const frozen: FrozenQueryBlock[] = [];
    for (const { lang, source } of blocks) {
      if (lang === "onden-query") {
        frozen.push({ lang, source, columns: [], ...await frozenQuery(workspaceId, source, scope.actor, ids, listed, await listedNames()) });
      } else {
        frozen.push({ lang, source, ...await frozenBase(workspaceId, source, note.title, scope.actor, ids, listed, await listedNames()) });
      }
    }
    out.set(note.id, frozen);
  }
  return out;
}

type Frozen = Pick<FrozenQueryBlock, "rows" | "more" | "problem">;
/** A frozen text with its links to pages not listed made inert (redaction.ts). */
type Inert = (text: string) => string;

/** What the app shows for a block it can't read (OndenQueryBlock). */
function queryProblem(parsed: Extract<ParsedQuery, { ok: false }>): string {
  switch (parsed.problem) {
    case "unknown_key": return `Unknown query key “${parsed.detail}”. Use tags, where, sort, limit or offset.`;
    case "bad_number": return `“${parsed.detail}” needs a whole number.`;
    case "unreadable_line": return `Can't read this query line: ${parsed.detail}`;
  }
}

async function frozenQuery(
  workspaceId: string, source: string, actor: ActorCtx | null, ids: string[], listed: ReadonlyMap<string, ListedPage>,
  inert: Inert,
): Promise<Frozen> {
  const parsed = parseQuerySpec(source);
  if (!parsed.ok) return { rows: [], more: 0, problem: queryProblem(parsed) };
  const spec = nodeQuerySchema.safeParse(parsed.spec);
  if (!spec.success) return { rows: [], more: 0, problem: "This query can't be read." };
  if (ids.length === 0) return { rows: [], more: 0 };
  // The block's own page size (the app's default 50), never above the bound.
  const limit = Math.min(spec.data.limit ?? 50, FROZEN_ROWS_MAX);
  const result = await runNodeQuery(actor, workspaceId, { ...spec.data, limit }, { within: ids });
  const rows: FrozenQueryRow[] = [];
  for (const row of result.rows) {
    const page = listed.get(row.id);
    if (!page) continue;
    // A block's row names the block, under its note's page; its label is the block's text as typed.
    rows.push(row.block ? { id: page.id, title: inert(row.block.label), slug: page.slug, note: page.title } : { id: page.id, title: page.title, slug: page.slug });
  }
  return { rows, more: Math.max(0, result.total - result.rows.length) };
}

async function frozenBase(
  workspaceId: string, source: string, hostTitle: string, actor: ActorCtx | null, ids: string[], listed: ReadonlyMap<string, ListedPage>,
  inert: Inert,
): Promise<Pick<FrozenQueryBlock, "columns"> & Frozen> {
  const parsed = baseView(source);
  if ("problem" in parsed) {
    const problem = parsed.problem === "unreadable" ? `Base parse error: ${parsed.detail}`
      : parsed.problem === "too_big" ? "This query is too large." : "No views defined.";
    return { columns: [], rows: [], more: 0, problem };
  }
  const { view } = parsed;
  // A table shows its `order` keys as columns (BasesTable); a list or cards
  // view, the titles.
  const columns = view.type === "table"
    ? baseTableColumns(view).filter((key) => !isTitleColumn(key)) : [];
  if (ids.length === 0) return { columns, rows: [], more: 0 };
  // The block is embedded in its host note: `this` is the host's title, as
  // in the app (OndenBaseBlock).
  const result = await runBaseBlock(actor, workspaceId, parsed, { limit: FROZEN_ROWS_MAX, offset: 0 },
    { thisTitle: hostTitle || undefined, within: ids, published: true });
  const shown = result.rows.flatMap((n): FrozenQueryRow[] => {
    const page = listed.get(n.id);
    if (!page) return [];
    return [{
      id: page.id, title: page.title, slug: page.slug,
      ...(columns.length ? { values: columns.map((key) => inert(n.attributes[key] ?? "")) } : {}),
    }];
  });
  return { columns, rows: shown, more: Math.max(0, result.total - result.rows.length) };
}
