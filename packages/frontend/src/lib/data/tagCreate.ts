// A new tag (tagWriter.create), loaded on its first call (loadedOnFirstUse): making a tag is not on the boot path, and its
// derived id and the answer's reconciliation are not small. lib/offlineWarmup fetches it ahead (loadTagCreate), so a first
// tag made offline still queues.
import type { ContentNode } from "../api";
import { tagFromNode } from "../tagProjection";
import { upsertNode, removeNode } from "../localDb";
import { nameBasedUUID, randomUUID } from "../uuid";
import { t } from "../i18n";
import type { makeWriteLifecycle } from "./writeLifecycle";
import { reportWriteFailure, WriteActionError } from "./writeErrors";
import type { DataCtx } from "./types";
import { DERIVED_ID_NAMESPACE, derivedIdName, normalizeText, slugify } from "@onden/markdown";
import { nodeOf } from "../nodeIndex";
import { TAG_NODE_TYPE } from "@onden/markdown/contract";

type Commit = ReturnType<typeof makeWriteLifecycle>;

/** Create a plain tag (no schema) named `name` — the same tag `#name` in
 *  Quick capture creates, allowed to anyone who can write somewhere (editors too).
 *  The id is minted here and kept by POST /api/tags, so the optimistic tag
 *  stays put. It is the
 *  tag's derived id (its place, its name and who makes it: `derivedIdName.tag`,
 *  the bootstrap's `actor_id`): the same person's other device that makes the
 *  same tag before the two exchange makes the same row, and the merge joins them
 *  (issue #2553). No actor id known (an older local copy): a random id. A row this copy holds with that id already
 *  (a renamed tag): a random id. A row only the server holds with it (a trashed
 *  tag): the server gives the tag a random id and the answer says it, so the
 *  optimistic tag takes that id.
 *  The Idempotency-Key is new for each creation (a queued replay keeps the one it was queued with): a derived id comes back when
 *  the tag is made again after it was deleted, and the server answers a key it has seen {deduped:true} without making anything.
 *  `parentId`: under that tag (the server refuses a note or a function).
 *  `queued`: persisted in the offline queue, not yet accepted by the server.
 *  A refusal (409 name taken, 403 read-only) rolls the tag back and throws.
 *  A name with "/" is refused (reported, thrown) before anything is written:
 *  it is a path, which only a block's `{a/b}` (or the tag page's parent) creates (resolve-path, online,
 *  server-minted ids — nothing this queued, client-id write can reconcile). */
export async function createPlainTag(ctx: DataCtx, commit: Commit, name: string, { parentId = null }: { parentId?: string | null } = {}): Promise<{ id: string; queued: boolean }> {
  if (name.includes("/")) {
    const error = new WriteActionError(t("A tag name can't contain “/”. To make a nested tag, create it first, then pick its parent tag in “Edit structure” on its tag page."));
    reportWriteFailure(error, ctx.addToast);
    throw error;
  }
  const workspaceId = ctx.data.workspace?.id, maker = ctx.data.actor_id;
  const derived = workspaceId && maker ? nameBasedUUID(DERIVED_ID_NAMESPACE, derivedIdName.tag(workspaceId, parentId, normalizeText(name), maker)) : null;
  const id = derived && !nodeOf(ctx.data, derived) ? derived : randomUUID();
  const node: ContentNode = { id, title: name, slug: `tag-${slugify(name)}`, markdown: "", source_type: "manual", node_type: TAG_NODE_TYPE, ...(parentId ? { parent_id: parentId } : {}) };
  ctx.setData((state) => ({ ...state, nodes: [...state.nodes, node], tags: [...(state.tags ?? []), tagFromNode(node)] }));
  const result = await commit<{ id?: string }>(`node:${id}`, { method: "POST", path: "/api/tags", body: JSON.stringify(parentId ? { id, name, parent_id: parentId } : { id, name }), idemKey: randomUUID() }, {
    mirror: async () => {
      const current = nodeOf(ctx.data, id);
      if (current) await upsertNode(current);
      else await removeNode(id);
    },
    rejected: () => ctx.setData((state) => ({ ...state, nodes: state.nodes.filter((row) => row.id !== id), tags: (state.tags ?? []).filter((row) => row.id !== id) })),
  });
  if (result.status !== "accepted") return { id, queued: true };
  const madeAs = typeof result.value?.id === "string" ? result.value.id : id;
  if (madeAs !== id) {
    ctx.setData((state) => ({
      ...state,
      nodes: state.nodes.map((row) => (row.id === id ? { ...row, id: madeAs } : row)),
      tags: (state.tags ?? []).map((row) => (row.id === id ? { ...row, id: madeAs } : row)),
    }));
    // the local copy holds the optimistic row under the id asked for; the refresh below brings the tag under its own
    try { await removeNode(id); } catch { ctx.addToast(t("The local copy could not be updated. Keep your changes and retry."), "error"); }
  }
  // Refresh failure is a read failure after a successful write.
  void ctx.refresh().catch(() => ctx.addToast(t("The change is saved. Refresh to load the latest details."), "info"));
  return { id: madeAs, queued: false };
}
