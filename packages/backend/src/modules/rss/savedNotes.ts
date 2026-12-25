// "Which note is this reader's save of this article?" — the one answer, used by the item list, the single-item read
// and the save itself (owner decision 2026-11-18: a saved RSS article is one note per person).
//
// There is no pointer from the article to its note. A saved note carries the article's identity as attributes
// (K.guid + K.source, stamped by save.ts), so the question is asked of the notes: among the notes of this article that
// the reader can read, which one? Preference: the one in the reader's own personal space, then the oldest
// (created_at, id), so every request gives the same answer. A note the reader cannot read is never an answer: it does
// not make the article look saved and its id is never returned. (rss_staging.saved_node_id is no longer read or
// written; one column per article could only name one person's note.)
//
// New saves take their id from derivedIdName.rssSavedNote(space, subscription, guid) (save.ts), so two devices of one
// person that save the same article offline make the same note id; this lookup is what makes them end as one note
// when one of them used another id (an older client's random one).

import { db } from "../../dbKysely.js";
import type { ActorCtx } from "../../types.js";
import { canReadRetainedNode, readableAmong } from "../../services/readPolicy.js";
import { liveNodeSql } from "../../spine/nodeSql.js";
import { assertAuthority, AuthorityError } from "../../spine/authority.js";
import { ScopeError } from "../../spine/toolScope.js";
import { K } from "./sources.js";

type ArticleKey = { subscription_id: string; guid: string };
/** `live: false` — the reader's save is in the trash and they may read and write it there (saving restores it). */
type SavedNote = { id: string; live: boolean };

const keyOf = (a: ArticleKey): string => `${a.subscription_id}\u0000${a.guid}`;

/** For each article, the reader's saved note (see the file comment). One query for the whole list, then the read
 *  policy decides which of the candidates the reader may see (readableAmong: the same rule as every other read). With
 *  `restorable`, an article with no live note of the reader's gets a trashed save they may restore instead (the undo path
 *  of save.ts; one they can only read is left in the trash, and the save makes their own note); the list never asks for it, so a trashed save reads as unsaved there. */
async function findSavedNotes(
  actor: ActorCtx, workspaceId: string, articles: ArticleKey[], opts: { restorable?: boolean } = {},
): Promise<Map<string, SavedNote>> {
  const found = new Map<string, SavedNote>();
  if (articles.length === 0) return found;
  const wanted = new Set(articles.map(keyOf));
  const rows = await db.selectFrom("node_attributes as g")
    .innerJoin("node_attributes as s", (join) => join.onRef("s.node_id", "=", "g.node_id").on("s.key", "=", K.source))
    .innerJoin("content_nodes as n", (join) => join.onRef("n.id", "=", "g.node_id").onRef("n.workspace_id", "=", "g.workspace_id"))
    .leftJoin("spaces as sp", "sp.id", "n.space_id")
    .select(["n.id as id", "n.created_at as created_at", "n.deleted_at as deleted_at", "g.value as guid", "s.value as src", "sp.kind as space_kind", "sp.owner_actor_id as space_owner"])
    .where("g.workspace_id", "=", workspaceId).where("g.key", "=", K.guid)
    .where("g.value", "in", [...new Set(articles.map((a) => a.guid))])
    .where("s.value", "in", [...new Set(articles.map((a) => a.subscription_id))])
    .$if(!opts.restorable, (query) => query.where("n.deleted_at", "is", null))
    .execute();
  const candidates = rows
    .filter((row) => wanted.has(keyOf({ subscription_id: row.src, guid: row.guid })))
    .sort((a, b) => Number(isOwnPersonal(b, actor)) - Number(isOwnPersonal(a, actor))
      || new Date(a.created_at as unknown as string).getTime() - new Date(b.created_at as unknown as string).getTime()
      || (a.id < b.id ? -1 : 1));
  const readable = await readableAmong(actor, workspaceId, candidates.filter((c) => !c.deleted_at).map((c) => c.id));
  for (const c of candidates) {
    const key = keyOf({ subscription_id: c.src, guid: c.guid });
    if (!c.deleted_at && readable.has(c.id) && found.get(key)?.live !== true) found.set(key, { id: c.id, live: true });
  }
  if (opts.restorable) {
    for (const c of candidates) {
      const key = keyOf({ subscription_id: c.src, guid: c.guid });
      if (!c.deleted_at || found.has(key)) continue;
      if (await mayRestore(actor, c.id)) found.set(key, { id: c.id, live: false });
    }
  }
  return found;
}

/** Restoring writes the note: the same authority undeleteNode asks, so a save is never answered with a refusal. */
async function mayRestore(actor: ActorCtx, nodeId: string): Promise<boolean> {
  if (!(await canReadRetainedNode(actor, nodeId))) return false;
  try {
    await assertAuthority(actor, { kind: "retained_node", nodeId, op: "write_node" });
    return true;
  } catch (error) {
    if (error instanceof AuthorityError || error instanceof ScopeError) return false;
    throw error;
  }
}

/** A candidate in the reader's own personal space comes first. */
const isOwnPersonal = (c: { space_kind: string | null; space_owner: string | null }, actor: ActorCtx): boolean =>
  c.space_kind === "personal" && c.space_owner === actor.id;

/** The reader's saved note of one article, or null (the function the list does in bulk). */
export async function findSavedNote(actor: ActorCtx, workspaceId: string, article: ArticleKey, opts: { restorable?: boolean } = {}): Promise<SavedNote | null> {
  return (await findSavedNotes(actor, workspaceId, [article], opts)).get(keyOf(article)) ?? null;
}

/** `rows` with `saved_node_id` set to the reader's live saved note of each (null when they have none, or no reader). */
export async function withSavedNotes<T extends ArticleKey & { saved_node_id: string | null }>(actor: ActorCtx | null, workspaceId: string, rows: T[]): Promise<T[]> {
  if (!actor) return rows.map((row) => ({ ...row, saved_node_id: null }));
  const saved = await findSavedNotes(actor, workspaceId, rows);
  return rows.map((row) => ({ ...row, saved_node_id: saved.get(keyOf(row))?.id ?? null }));
}

/** SQL predicate: a live note of anyone carries the identity of the staging row aliased `s` (the retention sweep and
 *  unsubscribe count saved articles regardless of whose note it is; no reader's view is involved). A constant, so the
 *  alias is fixed: both callers name the staging table `s`. */
export const SAVED_BY_ANYONE_SQL = `EXISTS (SELECT 1 FROM node_attributes sg
      JOIN node_attributes ss ON ss.node_id = sg.node_id AND ss.key = '${K.source}' AND ss.value = s.subscription_id::text
      JOIN content_nodes sn ON sn.id = sg.node_id AND ${liveNodeSql("sn")}
     WHERE sg.workspace_id = s.workspace_id AND sg.key = '${K.guid}' AND sg.value = s.guid)`;
