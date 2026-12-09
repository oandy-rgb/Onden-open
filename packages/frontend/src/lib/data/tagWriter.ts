import type { ContentNode, Tag } from "../api";
import { upsertNode, removeNode } from "../localDb";
import { nameBasedUUID, randomUUID } from "../uuid";
import { t } from "../i18n";
import { addNodeTag, dropNodeTag, patchNode, tagPlace, type TagPlace } from "./storeOps";
import { optimisticFields } from "./optimisticFields";
import { makeWriteLifecycle } from "./writeLifecycle";
import { reportWriteFailure, WriteActionError } from "./writeErrors";
import type { DataCtx } from "./types";
import { DERIVED_ID_NAMESPACE, derivedIdName, normalizeText, slugify } from "@onden/markdown";
import { nodeHasTag } from "../nodeTags";
import { nodeOf } from "../nodeIndex";
import { TAG_NODE_TYPE } from "@onden/markdown/contract";

export function makeTagWriter(ctx: DataCtx) {
  const commit = makeWriteLifecycle(ctx);

  function membership(nodeId: string, tagId: string, apply: boolean) {
    const node = nodeOf(ctx.data, nodeId);
    const after = nodeOf(apply ? addNodeTag(ctx.data, nodeId, tagId) : dropNodeTag(ctx.data, nodeId, tagId), nodeId);
    // One journal per note, one field per tag (storeOps.serverCopyOver keeps it over a server copy until answered).
    const settle = optimisticFields<Record<string, TagPlace>>(`membership:${nodeId}`, { [tagId]: tagPlace(node, tagId) }, { [tagId]: tagPlace(after, tagId) });
    ctx.setData((state) => apply ? addNodeTag(state, nodeId, tagId) : dropNodeTag(state, nodeId, tagId));
    return commit(`node:${nodeId}`, {
      method: apply ? "PUT" : "DELETE", path: `/api/nodes/${nodeId}/tags/${tagId}`, body: apply ? "{}" : null,
    }, {
      mirror: async () => {
        const current = nodeOf(ctx.data, nodeId);
        if (current) await upsertNode(current);
      },
      accepted: () => { settle(true); },
      unconfirmed: () => { settle(true); },
      rejected: () => {
        const { replacement } = settle(false);
        if (!Object.hasOwn(replacement, tagId)) return;
        ctx.setData((state) => ({
        ...state, nodes: state.nodes.map((row) => {
          if (row.id !== nodeId) return row;
          const present = nodeHasTag(row, tagId);
          if (present !== apply) return row;
          const restore = (ids: string[] = [], place: TagPlace) => [...ids.filter((id) => id !== tagId), ...(replacement[tagId] === place ? [tagId] : [])];
          return { ...row, class_tag_ids: restore(row.class_tag_ids, "class"), label_tag_ids: restore(row.label_tag_ids, "label") };
        }),
      }));
      },
    });
  }

  /** Create a plain tag (no schema) named `name` — the same tag `#name` in
   *  Quick capture creates, allowed to anyone who can write somewhere (editors too).
   *  The id is minted here and kept by POST /api/tags, so the optimistic tag
   *  stays put; it doubles as the Idempotency-Key for a queued replay. It is the
   *  tag's derived id (its place, its name and who makes it: `derivedIdName.tag`,
   *  the bootstrap's `actor_id`): the same person's other device that makes the
   *  same tag before the two exchange makes the same row, and the merge joins them
   *  (issue #2553). No actor id known (an older local copy): a random id. A row this copy holds with that id already
   *  (a renamed tag): a random id. A row only the server holds with it (a trashed
   *  tag): the server gives the tag a random id and the answer says it, so the
   *  optimistic tag takes that id.
   *  `parentId`: under that tag (the server refuses a note or a function).
   *  `queued`: persisted in the offline queue, not yet accepted by the server.
   *  A refusal (409 name taken, 403 read-only) rolls the tag back and throws.
   *  A name with "/" is refused (reported, thrown) before anything is written:
   *  it is a path, which only a block's `{a/b}` (or the tag page's parent) creates (resolve-path, online,
   *  server-minted ids — nothing this queued, client-id write can reconcile). */
  async function create(name: string, { parentId = null }: { parentId?: string | null } = {}): Promise<{ id: string; queued: boolean }> {
    if (name.includes("/")) {
      const error = new WriteActionError(t("A tag name can't contain “/”. To make a nested tag, create it first, then pick its parent tag in “Edit structure” on its tag page."));
      reportWriteFailure(error, ctx.addToast);
      throw error;
    }
    const workspaceId = ctx.data.workspace?.id, maker = ctx.data.actor_id;
    const derived = workspaceId && maker ? nameBasedUUID(DERIVED_ID_NAMESPACE, derivedIdName.tag(workspaceId, parentId, normalizeText(name), maker)) : null;
    const id = derived && !nodeOf(ctx.data, derived) ? derived : randomUUID();
    const node: ContentNode = { id, title: name, slug: `tag-${slugify(name)}`, markdown: "", source_type: "manual", node_type: TAG_NODE_TYPE, ...(parentId ? { parent_id: parentId } : {}) };
    const tag: Tag = { id, name, color: "#888888", schema_id: null, ...(parentId ? { parent_id: parentId } : {}) };
    ctx.setData((state) => ({ ...state, nodes: [...state.nodes, node], tags: [...(state.tags ?? []), tag] }));
    const result = await commit<{ id?: string }>(`node:${id}`, { method: "POST", path: "/api/tags", body: JSON.stringify(parentId ? { id, name, parent_id: parentId } : { id, name }), idemKey: id }, {
      mirror: async () => {
        const current = nodeOf(ctx.data, id);
        if (current) await upsertNode(current);
        else await removeNode(id);
      },
      rejected: () => ctx.setData((state) => ({ ...state, nodes: state.nodes.filter((row) => row.id !== id), tags: (state.tags ?? []).filter((row) => row.id !== id) })),
    });
    if (result.status !== "synced") return { id, queued: true };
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

  /** Hide or show a tag (「隱藏標籤」, D104 — only tags can be hidden). The
   *  same node update every edit goes through (PATCH /api/nodes/:id
   *  { hidden }): one event, synced, undoable from history. The tag keeps
   *  working; lists, chips and suggestions leave it out (lib/nodeTags.ts
   *  isTagShown). A refusal puts the flag back and throws. */
  async function setHidden(tagId: string, hidden: boolean): Promise<{ queued: boolean }> {
    // The flag as shown: the tag list's row when the tag is in it (a tag can be there and not in the loaded notes),
    // else the tag's note row. The same reading decides, on a refusal, whether this save is still what is shown.
    const shownHidden = () => {
      const row = ctx.data.tags?.find((tag) => tag.id === tagId);
      return row ? row.hidden === true : nodeOf(ctx.data, tagId)?.hidden ?? false;
    };
    const before = shownHidden();
    const settle = optimisticFields<ContentNode>(`node:${tagId}`, { hidden: before } as ContentNode, { hidden });
    ctx.setData((state) => patchNode(state, tagId, { hidden }));
    const result = await commit(`node:${tagId}`, { method: "PATCH", path: `/api/nodes/${tagId}`, body: JSON.stringify({ hidden }) }, {
      mirror: async () => {
        const current = nodeOf(ctx.data, tagId);
        if (current) await upsertNode(current);
      },
      accepted: () => { settle(true); },
      unconfirmed: () => { settle(true); },
      rejected: () => {
        const { expected, replacement } = settle(false);
        if (Object.hasOwn(replacement, "hidden") && shownHidden() === expected.hidden) ctx.setData((state) => patchNode(state, tagId, { hidden: replacement.hidden }));
      },
    });
    return { queued: result.status === "queued" };
  }

  return {
    create, setHidden,
    apply: (nodeId: string, tagId: string) => membership(nodeId, tagId, true),
    remove: (nodeId: string, tagId: string) => membership(nodeId, tagId, false),
  };
}
