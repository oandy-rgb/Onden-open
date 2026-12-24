// A QueryMatch tree (@onden/markdown workspaceQuery.ts: what an onden-base block's filters say) with its names looked
// up, ready for the SQL compiler (sqlClauses.ts, which also compiles saved views' filters, so a base and a view read
// a value alike). `linksTo` cannot be SQL (the link grammar and the naming rule are @onden/markdown's): it is answered
// here, in batches, as the ids of the notes that match.

import { sql as kysql } from "kysely";
import { isCalendarDay, linkNamesNote } from "@onden/markdown";
import { noteLinksTo, type LinkTargetNote } from "@onden/markdown/base-query";
import { PLACE_ATTR, type QueryMatch } from "@onden/markdown/contract";
import { db, numberedSql } from "../../dbKysely.js";
import { dayStartInstant } from "../../localDay.js";
import { liveNodeSql } from "../../spine/nodeSql.js";
import type { ActorCtx } from "../../types.js";
import { readableScopeSql } from "../readPolicy.js";
import { shownMarkdownSql } from "../shownBodySql.js";
import { memberTagIdsNamed } from "../tagHierarchy.js";
import { nodeAliasesSql } from "../wikilinkEdges.js";
import type { ResolvedMatch } from "./sqlClauses.js";

export type MatchContext = {
  actor: ActorCtx | null;
  workspaceId: string;
  /** Predicates on `n` that every row of the query already meets (narrows what `linksTo` reads). */
  rows: { where: string; params: readonly unknown[] };
  /** The published site's reading: who changed a note is not the reader's to see, a note's change time is its
   *  updated_at, and its place is not a property. */
  published: boolean;
};

/** `match` with its names looked up. All its `linksTo` names are answered by one pass over the notes. */
export async function resolveMatch(match: QueryMatch, ctx: MatchContext): Promise<ResolvedMatch> {
  const names = linkNames(match);
  return resolve(match, ctx, names.size === 0 ? new Map() : await notesLinkingTo([...names], ctx));
}

function linkNames(match: QueryMatch, found = new Set<string>()): Set<string> {
  if ("linksTo" in match) found.add(match.linksTo);
  for (const item of "all" in match ? match.all : "any" in match ? match.any : "none" in match ? match.none : []) linkNames(item, found);
  return found;
}

async function resolve(match: QueryMatch, ctx: MatchContext, linking: ReadonlyMap<string, string[]>): Promise<ResolvedMatch> {
  const each = async (items: QueryMatch[]) => {
    const resolved: ResolvedMatch[] = [];
    for (const item of items) resolved.push(await resolve(item, ctx, linking));
    return resolved;
  };
  if ("all" in match) return { all: await each(match.all) };
  if ("any" in match) return { any: await each(match.any) };
  if ("none" in match) return { none: await each(match.none) };
  if ("always" in match) return match;
  if ("tagNamed" in match) return { tagIds: await memberTagIdsNamed(ctx.workspaceId, match.tagNamed) };
  if ("property" in match) {
    if (ctx.published && match.property === PLACE_ATTR) return { always: match.op === "ne" };
    return { field: match.property, op: match.op, value: match.value, property: true };
  }
  if ("changedBy" in match) return ctx.published ? { always: false } : match;
  if ("changedSince" in match) {
    const since = isCalendarDay(match.changedSince) ? dayStartInstant(match.changedSince).getTime() : Date.parse(match.changedSince);
    if (!Number.isFinite(since)) return { always: false };
    // A year the database has no timestamp for (0000, -000001) means "since always" or "never": the nearest it has.
    const held = Math.min(Math.max(since, FIRST_INSTANT), LAST_INSTANT);
    return { changedSince: new Date(held).toISOString(), published: ctx.published };
  }
  return { noteIds: linking.get(match.linksTo) ?? [] };
}

const BATCH = 500;
const FIRST_INSTANT = Date.parse("0001-01-01T00:00:00Z");
const LAST_INSTANT = Date.parse("9999-12-31T23:59:59Z");

/** `read(after)` page by page on the note id, so no step holds more than a batch of rows. */
async function eachBatch<T extends { id: string }>(read: (after: string) => Promise<T[]>, take: (row: T) => void): Promise<void> {
  for (let after = "00000000-0000-0000-0000-000000000000"; ;) {
    const rows = await read(after);
    rows.forEach(take);
    if (rows.length < BATCH) return;
    after = rows[rows.length - 1]!.id;
  }
}

/** For each name, the ids of the query's notes a [[link]] of which reaches a note that name names (@onden/markdown
 *  noteLinksTo, the rule the app applies). Every note the actor reads can be a target; only the named ones are kept. */
async function notesLinkingTo(names: string[], ctx: MatchContext): Promise<Map<string, string[]>> {
  const targets = new Map(names.map((name) => [name, [] as LinkTargetNote[]]));
  const scopeParams: unknown[] = [];
  const scope = `${liveNodeSql("n")} AND ${readableScopeSql(ctx.actor, "n", scopeParams)}`;
  type Target = { id: string; title: string; slug: string | null; node_type: string; space_id: string | null; aliases: string[] };
  await eachBatch<Target>(async (after) => (await kysql<Target>`
    SELECT n.id::text, n.title, n.slug, n.node_type, n.space_id::text, ${kysql.raw(nodeAliasesSql("n"))} AS aliases
      FROM content_nodes n
     WHERE n.workspace_id = ${ctx.workspaceId} AND n.id > ${after}::uuid AND ${numberedSql(scope, scopeParams)}
     ORDER BY n.id LIMIT ${BATCH}`.execute(db)).rows,
  (t) => { for (const [name, found] of targets) if (linkNamesNote(name, t)) found.push(t); });

  const linking = new Map(names.map((name) => [name, [] as string[]]));
  type Source = { id: string; space_id: string | null; markdown: string };
  await eachBatch<Source>(async (after) => (await kysql<Source>`
    SELECT n.id::text, n.space_id::text, ${kysql.raw(shownMarkdownSql("n"))} AS markdown
      FROM content_nodes n
     WHERE n.workspace_id = ${ctx.workspaceId} AND ${numberedSql(ctx.rows.where, ctx.rows.params)} AND n.id > ${after}::uuid
       AND ${kysql.raw(shownMarkdownSql("n"))} LIKE '%[[%'
     ORDER BY n.id LIMIT ${BATCH}`.execute(db)).rows,
  (from) => { for (const [name, found] of targets) if (noteLinksTo(from, name, found)) linking.get(name)!.push(from.id); });
  return linking;
}
