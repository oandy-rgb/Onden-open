import type { ContentNode } from "@onden/contract";
import { upsertNode } from "../localDb";
import { addNodeTag, dropNodeTag, patchNode, tagPlace, type TagPlace } from "./storeOps";
import { optimisticFields } from "./optimisticFields";
import { makeWriteLifecycle } from "./writeLifecycle";
import type { DataCtx } from "./types";
import { nodeHasTag } from "../nodeTags";
import { nodeOf } from "../nodeIndex";
import { loadedOnFirstUse } from "./loadedOnFirstUse";

/** The code of tagWriter.create (lib/offlineWarmup fetches it ahead, so a first tag made offline still queues). */
export const loadTagCreate = () => import("./tagCreate");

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

  /** Create a plain tag named `name` (`parentId`: under that tag). tagCreate.ts says how; its code loads on the first call. */
  const create = loadedOnFirstUse<{ create: (name: string, options?: { parentId?: string | null }) => Promise<{ id: string; queued: boolean }> }>(
    () => loadTagCreate().then((m) => ({ create: (name, options) => m.createPlainTag(ctx, commit, name, options) })), ["create"],
  ).create;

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
