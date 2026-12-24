// Getting a workspace's notes ready for search by meaning, and keeping their
// related-note suggestions current, all through the outbox:
//
//   • `embed_backfill` embeds the notes that are not embedded yet (a few at a
//     time, then files itself again), then refreshes each note's suggestions.
//     It starts when the owner turns the module on, and at every server start for
//     a workspace that has it on with notes still to do (`resumeIndexing`: the
//     ones that turned it on before this existed, and a chain that ran out of
//     retries). The notes still to do are read from node_embeddings, so a restart
//     or a failed batch resumes where it stopped; the module being off ends the
//     chain at its next batch.
//   • `refreshOwnerSuggestions` runs after a single note is embedded (the `embed`
//     effect), so a note edited later gets fresh suggestions with no client call.
//
// Suggestions are stored as shared edges but read only where the reader can read
// both ends (sync/bootstrap.ts), and are computed here as the workspace owner:
// only notes the owner can read are suggested, and a note the owner cannot read
// gets none (readableNodeIdSet, services/readPolicy.ts).
//
// Which model the chain fills is the current one once it can run, else the one search uses
// (services/embeddings.ts vectorModels). A step keeps no memory of what it was doing: each one reads from the
// database what is left, so a model downloaded, a note edited or a restart in the middle changes nothing.
// When no workspace would lose a note by it, the server switches to the current model (`switchWhenReady`).

import { sql } from "kysely";
import { liveNodeSql } from "../../spine/nodeSql.js";
import { db } from "../../dbKysely.js";
import { enqueueEffect, requireString, type OutboxEffect } from "../../services/outbox.js";
import { embedNode, finishModelSwitch, refreshSuggestedLinks, vectorModels, type VectorModels } from "../../services/embeddings.js";
import { getEmbedder, getPreviousEmbedder, type Embedder } from "../../services/embedder.js";
import type { ModelDownload } from "../../services/modelFiles.js";
import { readableNodeIdSet } from "../../services/readPolicy.js";
import { pdfTextOf } from "../../services/pdfText.js";
import { workspaceHasModule } from "../../services/workspaceModules.js";
import { notATaskNodeSql } from "../../services/tasksStore.js";
import { NOT_SYSTEM_NODE_SQL } from "../../spine/reservedNodes.js";
import { resolveCurrentActor } from "../../spine/currentActor.js";
import type { ActorCtx } from "../../types.js";
import { SHOWN_MARKDOWN_OF_N } from "../../services/shownBodySql.js"; // the text a note shows (services/shownBody.ts)

export const SEMANTIC_MODULE = "semantic";

/** Notes embedded, or given suggestions, per outbox attempt. */
const BACKFILL_BATCH = 20;

/** What counts as a note to embed: the same notes a body write files an embed intent for,
 *  less the blank ones (nothing to read) and tags, tasks and system notes. */
const embeddable = () => sql<boolean>`${sql.raw(liveNodeSql("n"))} AND n.node_type = 'content'
  AND ${sql.raw(NOT_SYSTEM_NODE_SQL("n"))} AND ${sql.raw(notATaskNodeSql("n"))}
  AND (n.title <> '' OR ${sql.raw(SHOWN_MARKDOWN_OF_N)} <> '')`;

/** What a note is embedded as: its title and body (`text`), then the text of its PDF pages when it has any. */
export async function withPdfText(workspaceId: string, nodeId: string, text: string): Promise<string> {
  const pdf = await pdfTextOf(workspaceId, nodeId);
  return pdf === "" ? text : `${text}\n\n${pdf}`;
}

const key = (workspaceId: string) => `embed_backfill:${workspaceId}`;

/** `after`: how far the suggestions have got. */
type BackfillPayload = { workspaceId: string; after: string | null };

/** File (or fold into the pending one) the start of indexing a workspace's notes. Inside the caller's transaction or alone. */
export async function requestBackfill(workspaceId: string): Promise<void> {
  const payload: BackfillPayload = { workspaceId, after: null };
  await enqueueEffect({ workspaceId, kind: "embed_backfill", dedupKey: key(workspaceId), payload });
}

/** The model the chain fills. */
const filling = ({ search, target }: VectorModels): Embedder | null => target ?? search;

/** The notes with no embedding from `model` yet, by id: the ones to prepare, and every one the previous model has a
 *  vector of (deleted and retitled-to-blank ones too: what could be found before the switch can be after it). */
function unembedded(workspaceId: string, model: Embedder) {
  const previous = getPreviousEmbedder();
  const wanted = previous && previous !== model
    ? sql<boolean>`((${embeddable()}) OR EXISTS (SELECT 1 FROM ${sql.table(previous.table)} p WHERE p.node_id = n.id AND p.model = ${previous.name}))`
    : embeddable();
  return db.selectFrom("content_nodes as n")
    .leftJoin(`${model.table as "node_embeddings"} as e`, "e.node_id", "n.id")
    .select(["n.id", "n.title", sql<string>`${sql.raw(SHOWN_MARKDOWN_OF_N)}`.as("markdown")]) // the text the note shows (services/shownBody.ts)
    .where("n.workspace_id", "=", workspaceId)
    .where(wanted)
    .where(sql<boolean>`(e.node_id IS NULL OR e.model <> ${model.name})`)
    .orderBy("n.id");
}

const anyLeft = async (workspaceId: string, model: Embedder) => (await unembedded(workspaceId, model).limit(1).execute()).length > 0;

const workspacesWithModule = async () => {
  const all = await db.selectFrom("workspaces").select("id").execute();
  const on = await Promise.all(all.map(async ({ id }) => ((await workspaceHasModule(id, SEMANTIC_MODULE)) ? id : null)));
  return on.filter((id): id is string => id !== null);
};

/** File the indexing for every workspace that has the module on and work left: notes to prepare, or a change of
 *  model to finish. At server start and when a model has been downloaded. Folds into a chain already pending
 *  (one dedup key), so a restart never doubles the work. */
export async function resumeIndexing(): Promise<void> {
  for (const id of await workspacesWithModule()) {
    const models = await vectorModels(id);
    const model = filling(models);
    if (model && (models.search !== model || (await anyLeft(id, model)))) await requestBackfill(id);
  }
}

async function ownerActor(workspaceId: string): Promise<ActorCtx | null> {
  const row = await db.selectFrom("workspaces").select("owner_actor_id").where("id", "=", workspaceId).executeTakeFirst();
  return row?.owner_actor_id ? resolveCurrentActor({ id: row.owner_actor_id }, workspaceId) : null;
}

/** Switch to the current model if no workspace would lose a note by it (one with the module off searches nothing);
 *  then every workspace's suggestions are computed again with it. Called after vectors are written. */
export async function switchWhenReady(workspaceId: string): Promise<boolean> {
  const owner = await ownerActor(workspaceId);
  if (!owner) return false;
  const switched = await finishModelSwitch(workspaceId, owner, async (id, current) => (await workspaceHasModule(id, SEMANTIC_MODULE)) && anyLeft(id, current));
  if (switched) for (const id of await workspacesWithModule()) await requestBackfill(id);
  return switched;
}

/** Replace a note's suggestions with its nearest notes the owner can read; none for a note the owner cannot read. */
export async function refreshOwnerSuggestions(workspaceId: string, nodeId: string): Promise<void> {
  const owner = await ownerActor(workspaceId);
  if (!owner) return;
  if (!(await readableNodeIdSet(owner, workspaceId)).has(nodeId)) return;
  await refreshSuggestedLinks(workspaceId, nodeId, { actor: owner });
}

async function nextToLink(workspaceId: string, after: string | null): Promise<string[]> {
  const { search } = await vectorModels(workspaceId);
  if (!search) return [];
  const rows = await db.selectFrom("content_nodes as n")
    .innerJoin(`${search.table as "node_embeddings"} as e`, "e.node_id", "n.id")
    .select("n.id")
    .where("n.workspace_id", "=", workspaceId)
    .where(embeddable())
    .$if(after !== null, (qb) => qb.where("n.id", ">", after!))
    .orderBy("n.id")
    .limit(BACKFILL_BATCH)
    .execute();
  return rows.map((r) => r.id);
}

export const embedBackfillEffect: OutboxEffect<BackfillPayload> = {
  kind: "embed_backfill",
  timeoutMs: 5 * 60_000, // a batch of model calls
  parse: (p) => ({ workspaceId: requireString(p, "workspaceId"), after: typeof p.after === "string" ? p.after : null }),
  perform: async (p) => {
    // Turned off since the batch was filed: the chain ends here, nothing is lost.
    if (!(await workspaceHasModule(p.workspaceId, SEMANTIC_MODULE))) return;
    const next = (after: string | null) =>
      enqueueEffect({ workspaceId: p.workspaceId, kind: "embed_backfill", dedupKey: key(p.workspaceId), payload: { workspaceId: p.workspaceId, after } });
    const model = filling(await vectorModels(p.workspaceId));
    if (!model) return; // no model here yet: downloading one files the chain again
    // Vectors first; suggestions once every note has one (each note's nearest notes are only complete then).
    const batch = await unembedded(p.workspaceId, model).limit(BACKFILL_BATCH).execute();
    if (batch.length > 0) {
      for (const note of batch) await embedNode(p.workspaceId, note.id, await withPdfText(p.workspaceId, note.id, `${note.title}\n\n${note.markdown}`));
      return void (await next(null));
    }
    if (await switchWhenReady(p.workspaceId)) return; // filed again, to suggest with the new vectors
    const ids = await nextToLink(p.workspaceId, p.after);
    for (const id of ids) await refreshOwnerSuggestions(p.workspaceId, id);
    if (ids.length === BACKFILL_BATCH) return void (await next(ids[ids.length - 1]!));
    // A model downloaded while the suggestions were being written still has its notes to embed.
    const now = filling(await vectorModels(p.workspaceId));
    if (now && (await anyLeft(p.workspaceId, now))) await next(null);
  },
};

export type IndexProgress = {
  /** Notes this reader can read that are ready for search by meaning. */
  ready: number;
  /** Notes this reader can read that can be indexed. */
  total: number;
  /** Indexing is queued or running. */
  working: boolean;
  /** Some model can search by meaning now. */
  searching: boolean;
  /** The current model's download; null when there is none to offer (no runtime here, or the offline stub). */
  model: ModelDownload | null;
};

/** How far indexing has got, among the notes `actor` can read (never a count of notes they cannot). */
export async function indexProgress(workspaceId: string, actor: ActorCtx): Promise<IndexProgress> {
  const readable = [...await readableNodeIdSet(actor, workspaceId)];
  const models = await vectorModels(workspaceId);
  const model = filling(models) ?? getEmbedder();
  const counts = readable.length === 0 ? { total: 0, ready: 0 } : await db.selectFrom("content_nodes as n")
    .leftJoin(`${model.table as "node_embeddings"} as e`, (join) => join.onRef("e.node_id", "=", "n.id").on("e.model", "=", model.name))
    .select([sql<number>`count(*)::int`.as("total"), sql<number>`count(e.node_id)::int`.as("ready")])
    .where("n.workspace_id", "=", workspaceId)
    .where(sql<boolean>`n.id = ANY(${readable}::uuid[])`)
    .where(embeddable())
    .executeTakeFirstOrThrow();
  const queued = await db.selectFrom("outbox").select("id")
    .where("workspace_id", "=", workspaceId)
    .where("effect_kind", "in", ["embed_backfill", "embed"])
    .where("status", "=", "pending") // an attempt in flight is still the pending row (outbox.ts settles it by xmin)
    .limit(1).executeTakeFirst();
  return {
    ready: counts.ready, total: counts.total, working: queued !== undefined && models.search !== null,
    searching: models.search !== null, model: (await getEmbedder().download?.status()) ?? null,
  };
}
