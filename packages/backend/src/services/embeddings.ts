import { sql } from "kysely";
import { sha256Hex } from "../utils.js";
import { sqlIdentifier } from "../sqlText.js";
import { log } from "../logger.js";
import { q, requireTransaction } from "../db.js";
import { db } from "../dbKysely.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { ActorCtx } from "../types.js";
import { assertUndoableBy } from "../spine/authority.js";
import { getEmbedder, getPreviousEmbedder, toVectorLiteral, type Embedder } from "./embedder.js";
import { readableNodeIdSet, readableScopeSql } from "./readPolicy.js";
import { NOT_SYSTEM_NODE_SQL } from "../spine/reservedNodes.js";
import { liveNodeSql } from "../spine/nodeSql.js";

// Whether a workspace has semantic search on is the module's question
// (modules/semantic): not imported, nothing is embedded and nothing here runs.

// Semantic-search pipeline over the models' vector tables (services/embedder.ts). embedNode is
// the outbox 'embed' effect handler; semanticSearchNodes is the read path used
// by the audited semanticSearch agent tool.
//
// Which model a workspace searches with is decided here and nowhere else (`vectorModels`). Each model
// has its own table and every query names both the table and the model, so two models' vectors are
// never compared. Changing model: the workspace keeps searching with the previous one while notes are
// embedded with the current one beside it; once nothing would be lost, the previous vectors are dropped, all at
// once for the server (`finishModelSwitch`).

export type VectorModels = {
  /** What search and suggestions compare with; null: no model can run here (text search alone). */
  search: Embedder | null;
  /** The current model once it can run; null while it is not downloaded. */
  target: Embedder | null;
};

/** Rows from the table of `model`. The tables share one shape, so queries are typed as the first. */
const vectorsOf = (model: Embedder) => model.table as "node_embeddings";

async function hasVectors(workspaceId: string, model: Embedder): Promise<boolean> {
  const row = await db.selectFrom(vectorsOf(model)).select("node_id")
    .where("workspace_id", "=", workspaceId).where("model", "=", model.name).limit(1).executeTakeFirst();
  return row !== undefined;
}

export async function vectorModels(workspaceId: string): Promise<VectorModels> {
  const current = getEmbedder();
  const target = (await current.ready()) ? current : null;
  const previous = getPreviousEmbedder();
  const stillPrevious = previous !== null && (await previous.ready()) && (await hasVectors(workspaceId, previous));
  return { search: stillPrevious ? previous : target, target };
}

/** Held by every write of a previous-model vector and by the switch, to the end of their transaction: nothing
 *  appears among the vectors the switch is about to drop between its check and its delete. Always taken after the
 *  workspace's event lock. */
const lockSwitch = () => sql`SELECT pg_advisory_xact_lock(hashtext('semantic_model_switch'))`.execute(db);

/**
 * Change to the current model, for the whole server, if nothing is lost by it: every workspace that still has vectors
 * of the previous model is asked, in the transaction that drops them, whether it is `unfinished`. All or nothing.
 * True: this call switched. `workspaceId` and `actor` are whose indexing this runs in.
 */
export async function finishModelSwitch(
  workspaceId: string,
  actor: ActorCtx,
  unfinished: (workspaceId: string, current: Embedder) => Promise<boolean>,
): Promise<boolean> {
  assertUndoableBy(actor); // dropping vectors is not undone: never a temporary session's
  const current = getEmbedder();
  const previous = getPreviousEmbedder();
  if (!previous || !(await current.ready())) return false;
  const switched = await withEventTransaction(workspaceId, async () => {
    await lockSwitch();
    const using = await db.selectFrom(vectorsOf(previous)).select("workspace_id").distinct().where("model", "=", previous.name).execute();
    if (using.length === 0) return false;
    for (const row of using) if (await unfinished(row.workspace_id, current)) return false;
    await db.deleteFrom(vectorsOf(previous)).where("model", "=", previous.name).execute();
    return true;
  });
  if (switched) await previous.unload?.();
  return switched;
}

/**
 * Compute + upsert a node's body embedding, with the model search uses and, while
 * changing model, with the current one too. Called by the outbox reconciler.
 * Skips the (expensive) model call when the body hash + model are unchanged, so
 * a re-enqueue for an unrelated reason doesn't recompute.
 */
export async function embedNode(workspaceId: string, nodeId: string, text: string): Promise<void> {
  const { search, target } = await vectorModels(workspaceId);
  if (search) await embedWith(search, workspaceId, nodeId, text);
  if (target && target !== search) await embedWith(target, workspaceId, nodeId, text);
}

async function embedWith(model: Embedder, workspaceId: string, nodeId: string, text: string): Promise<void> {
  const contentHash = sha256Hex(text);
  const existing = await db.selectFrom(vectorsOf(model)).select(["content_hash", "model"]).where("node_id", "=", nodeId).executeTakeFirst();
  if (existing?.content_hash === contentHash && existing.model === model.name) {
    return; // unchanged body, same model — nothing to recompute
  }

  // The model runs before the event lock is taken; only the write holds it.
  const vector = sql<string>`${toVectorLiteral(await model.embed(text, "passage"))}::vector`;
  await withEventTransaction(workspaceId, async () => {
    if (model === getPreviousEmbedder()) {
      // The switch may have happened while the model ran: a row written now would put the whole workspace back on the
      // previous model.
      await lockSwitch();
      if (!(await hasVectors(workspaceId, model))) return;
    }
    const row = { workspace_id: workspaceId, model: model.name, content_hash: contentHash, embedding: vector };
    await db.insertInto(vectorsOf(model))
      .values({ node_id: nodeId, ...row })
      .onConflict((c) => c.column("node_id").doUpdateSet({ ...row, updated_at: sql<Date>`now()` }))
      .execute();
  });
}

export type SemanticHit = {
  id: string;
  title: string;
  slug: string;
  distance: number; // cosine distance (0 = identical direction)
};

/**
 * Nearest nodes to a free-text query by cosine distance. Read-scoped to the
 * actor's COMBINED read set EVEN ON READ — embeddings are a shared vector store,
 * so a restricted node must not leak its title/slug (a side channel) to anyone
 * who can't read it. The bound is the canonical readableNodeIdSet: role/tag-policy
 * visibility (visibleNodeIdsForActor) ∩ bearer-token tag scope — the same rule
 * /api/bootstrap, sync, export and ask apply. Honouring only the token half was a
 * leak: a low-role HUMAN session (no tokenScope) could semantically pull in
 * restricted nodes (the one place read-scope must be tighter than
 * searchNodes/getNode — architecture-comparison doc 07). A null actor (internal
 * call) defaults to least-privilege (anonymous viewer) — it can never surface a
 * restricted node, only ordinary ones.
 *
 * Read scope is now a PUSHED-DOWN predicate on the joined node, so the cosine
 * ORDER BY + LIMIT rank over the actor's authorized rows directly. This removes
 * the old LIMIT × overscan candidate window (which over-scanned to refill a page
 * after a post-`<=>` .filter() dropped restricted hits, yet could still
 * under-fill when more than `overscan` of the top hits were restricted): the
 * query returns exactly the `limit` nearest READABLE nodes.
 */
export async function semanticSearchNodes(
  workspaceId: string,
  query: string,
  /** `nearOnly`: leave out what is too far to be worth showing a person (the model's own distance). */
  opts: { actor?: ActorCtx | null; limit?: number; nearOnly?: boolean } = {},
): Promise<SemanticHit[]> {
  const limit = opts.limit ?? 10;

  const { search: embedder } = await vectorModels(workspaceId);
  if (!embedder) return []; // no model here: the keyword search is what there is
  // The model may be switched while this runs, taking its vectors with it: then ask again (it only ever goes forward).
  const switched = async () => (await vectorModels(workspaceId)).search !== embedder;
  let qvec: string;
  try {
    qvec = toVectorLiteral(await embedder.embed(query, "query"));
  } catch (err) {
    if (await switched()) return semanticSearchNodes(workspaceId, query, opts);
    // A model that cannot run is the same as none: the callers have their text search.
    log.warn("model", "cannot search by meaning", { err });
    return [];
  }
  const params: unknown[] = [workspaceId, qvec, embedder.name];
  const scopeClause = readableScopeSql(opts.actor ?? null, "n", params);
  params.push(limit);
  const res = await q<SemanticHit>(
    `SELECT n.id, n.title, n.slug, (e.embedding <=> $2::vector) AS distance
       FROM ${sqlIdentifier(embedder.table)} e
       JOIN content_nodes n ON n.id = e.node_id
      WHERE e.workspace_id = $1 AND e.model = $3 AND ${liveNodeSql("n")}
        AND ${scopeClause}
        -- never a system note, as in text search (reservedNodes)
        AND ${NOT_SYSTEM_NODE_SQL("n")}
      ORDER BY e.embedding <=> $2::vector
      LIMIT $${params.length}`,
    params,
  );
  if (await switched()) return semanticSearchNodes(workspaceId, query, opts);
  return opts.nearOnly ? res.rows.filter((hit) => hit.distance <= embedder.maxMeaningDistance) : res.rows;
}

export type LinkSuggestion = { id: string; title: string; slug: string; distance: number };

/**
 * Nearest nodes to THIS node's body embedding that aren't already linked to it —
 * the "you might also connect these" candidates (fills the long-reserved
 * suggested_link slot). Excludes self, soft-deleted, and any node already joined
 * by an active edge in either direction. Read-scoped to the actor's COMBINED read
 * set (readableNodeIdSet), like semanticSearchNodes — a restricted target must
 * not surface its title/slug here, nor (via refreshSuggestedLinks) get a rendered
 * suggested_link edge, to a caller who can't read it. The source is bound by
 * the same set: its neighbours say what it is about. Returns [] when the actor
 * can't read the source, the same answer as for a note not embedded yet.
 */
export async function suggestLinksForNode(
  workspaceId: string,
  nodeId: string,
  opts: { actor?: ActorCtx | null; limit?: number } = {},
): Promise<LinkSuggestion[]> {
  return (await nearestUnlinked(workspaceId, nodeId, opts)) ?? [];
}

/** suggestLinksForNode, with null for a source the actor can't read: nothing was compared. */
async function nearestUnlinked(
  workspaceId: string,
  nodeId: string,
  opts: { actor?: ActorCtx | null; limit?: number },
): Promise<LinkSuggestion[] | null> {
  const limit = opts.limit ?? 5;
  const { search: embedder } = await vectorModels(workspaceId);
  if (!embedder) return [];
  const readable = await readableNodeIdSet(opts.actor ?? null, workspaceId);
  if (!readable.has(nodeId)) return null;

  const res = await q<LinkSuggestion>(
    `WITH src AS (SELECT embedding FROM ${sqlIdentifier(embedder.table)} WHERE node_id = $2 AND model = $5)
     SELECT n.id, n.title, n.slug, (e.embedding <=> src.embedding) AS distance
       FROM ${sqlIdentifier(embedder.table)} e
       JOIN content_nodes n ON n.id = e.node_id
       CROSS JOIN src
      WHERE e.workspace_id = $1
        AND e.model = $5
        AND n.id <> $2
        AND ${liveNodeSql("n")}
        AND n.id = ANY($4::uuid[])
        AND NOT EXISTS (
          SELECT 1 FROM node_edges ed
           WHERE ed.workspace_id = $1 AND ed.status = 'active'
             AND ((ed.source_node_id = $2 AND ed.target_node_id = n.id)
               OR (ed.source_node_id = n.id AND ed.target_node_id = $2))
        )
      ORDER BY e.embedding <=> src.embedding
      LIMIT $3`,
    // The read set is applied BEFORE the LIMIT: filtering afterwards left a
    // restricted reader with fewer (or no) suggestions than exist for them.
    [workspaceId, nodeId, limit, [...readable], embedder.name],
  );
  return res.rows;
}

/** Replace a note's semantic suggestions (derived node_edges rows). Inside the
 *  caller's event transaction: a bare call would rewrite edges with no lock. */
async function writeSuggestedLinks(workspaceId: string, nodeId: string, suggestions: readonly LinkSuggestion[]): Promise<void> {
  requireTransaction("writeSuggestedLinks");
  await q(
    `DELETE FROM node_edges
      WHERE workspace_id = $1 AND source_node_id = $2
        AND edge_type = 'suggested_link' AND origin = 'semantic' AND status = 'suggested'`,
    [workspaceId, nodeId],
  );
  for (const s of suggestions) {
    await q(
      `INSERT INTO node_edges (workspace_id, source_node_id, target_node_id, edge_type, status, origin)
       VALUES ($1, $2, $3, 'suggested_link', 'suggested', 'semantic')
       ON CONFLICT (workspace_id, source_node_id, target_node_id, edge_type, origin)
       DO UPDATE SET status = 'suggested'`,
      [workspaceId, nodeId, s.id],
    );
  }
}

/**
 * Recompute a node's semantic suggestions and persist them as suggested_link
 * edges (status='suggested', origin='semantic') so the canvas/graph renders
 * them. An actor who can't read the node changes nothing. A transactional
 * replace of just THIS node's semantic SUGGESTIONS —
 * confirmed edges (status='active') and other origins are untouched. No
 * domain_event: suggestions are a derived projection of embeddings (like the
 * embeddings themselves); confirming one goes through POST /api/edges, which is
 * the audited write.
 */
export async function refreshSuggestedLinks(
  workspaceId: string,
  nodeId: string,
  opts: { actor?: ActorCtx | null; limit?: number } = {},
): Promise<LinkSuggestion[]> {
  // The embedding lookup runs before the event lock is taken; only the edge
  // rewrite holds it. With no model there is nothing to compare: what is there stays.
  if (!(await vectorModels(workspaceId)).search) return [];
  const suggestions = await nearestUnlinked(workspaceId, nodeId, opts);
  if (!suggestions) return [];
  await withEventTransaction(workspaceId, () => writeSuggestedLinks(workspaceId, nodeId, suggestions));
  return suggestions;
}
