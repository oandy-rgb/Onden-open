// Saved views on a tag (collection views): list, create, patch and delete.
// A view is part of the global tag definition — writes need the
// principal admin and re-check, under the event lock, that the current actor
// still sees the live tag (a hidden tag answers like a missing one). A view is
// a function reference of the tag (services/functionRefs.ts, B2): storage is
// shared with a note's views; this file keeps the tag's rules and events.
// Routes (routes/tags.ts) only parse the request and shape the response.

import { byPinThenName } from "@onden/markdown/contract";
import { randomUUID } from "node:crypto";
import { FILTER_OP_NAMES, VIEW_NAME_MAX } from "@onden/markdown";
import { z } from "zod";
import { q } from "../db.js";
import type { ActorCtx } from "../types.js";
import { mutate, type Authority } from "../spine/mutate.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { canSeeTag } from "./readPolicy.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { libraryModuleIds, ModuleNotImportedError, workspaceHasModule } from "./workspaceModules.js";
import {
  insertNewView, patchView, removeView, touchViewHolder, viewNameTaken, viewRecordById, viewRecordsOfMany, type ViewRecord,
} from "./functionRefs.js";
import { isNoteOnlyViewLayout, isStoredViewLayout } from "./viewLayouts.js";
import { CodedStatusError } from "../statusError.js";
import { extendsIdsOf } from "./tagExtendsList.js";
import { liveTagNodeSql } from "../spine/nodeSql.js";

// An older client or a stored event may still say "list": it is taken as "table"
// (migration 111 converted the stored views), itself now a retired layout.
// The registered layouts are read when a view is parsed, not when this file loads.
const layoutSchema = z.string()
  .refine((layout) => layout === "list" || isStoredViewLayout(layout), { message: "unknown view layout" })
  .transform((layout) => layout === "list" ? "table" : layout);

const filterOpSchema = z.enum(FILTER_OP_NAMES);
// The query settings of a retired layout: nothing runs them now, they are kept as stored.
const filterClauseSchema = z.object({
  field: z.string().min(1),
  op: filterOpSchema,
  value: z.string().optional(),
});
const sortClauseSchema = z.object({
  field: z.string().min(1),
  dir: z.enum(["asc", "desc"]).default("asc"),
});

const viewFieldsSchema = z.object({
  name: z.string().min(1).max(VIEW_NAME_MAX),
  layout: layoutSchema,
  filters: z.array(filterClauseSchema),
  sorts: z.array(sortClauseSchema),
  group_by: z.string().nullable().optional(),
  visible_fields: z.array(z.string()),
  layout_config: z.record(z.string(), z.unknown()),
  pin_order: z.number().int(),
});
export const viewCreateSchema = viewFieldsSchema.extend({
  layout: viewFieldsSchema.shape.layout.default("table"),
  filters: viewFieldsSchema.shape.filters.default([]),
  sorts: viewFieldsSchema.shape.sorts.default([]),
  visible_fields: viewFieldsSchema.shape.visible_fields.default([]),
  layout_config: viewFieldsSchema.shape.layout_config.default({}),
  // Left out: a note's new tab gets its place from noteViews.placeForNewTab; a tag's is 0.
  pin_order: viewFieldsSchema.shape.pin_order.optional(),
});
/** The body of POST …/views, a note's and a tag's: the view, and the id the caller may name for it (browser/journal.ts). */
export const viewRequestSchema = viewCreateSchema.extend({ id: z.string().uuid().optional() });
// Defaults belong only to creation. Zod applies defaults even inside partial
// optional fields, which would reset the layout/columns on a filter-only PATCH.
// `layout_config_patch` is the per-key form of `layout_config` (@onden/contract LayoutConfigPatch): the named keys
// change, `null` removes one. The whole-object form stays for older clients; both in one request is ambiguous.
export const viewPatchSchema = viewFieldsSchema.partial().extend({
  layout_config_patch: z.record(z.string(), z.unknown()).optional(),
}).refine((v) => v.layout_config === undefined || v.layout_config_patch === undefined, {
  message: "send layout_config or layout_config_patch, not both",
});

export type ViewCreate = z.infer<typeof viewCreateSchema>;
export type ViewPatch = z.infer<typeof viewPatchSchema>;

/** A view with this name already exists on the tag (409). */
export class TagViewNameConflictError extends Error {
  constructor(readonly viewName: string) {
    super(`view named "${viewName}" already exists for this tag`);
    this.name = "TagViewNameConflictError";
  }
}

/** The tags whose saved views `tagId` inherits (views-as-modules.md rule 5):
 *  its parent tags and legacy tag→tag `extends`, at any depth, nearest first
 *  (breadth-first, the parent before extended tags). A module tag (a
 *  function's, a view module's) passes on no views and is not walked through:
 *  functions are composition, not inheritance. Only tags the actor can see. */
async function viewAncestors(actor: ActorCtx, workspaceId: string, tagId: string): Promise<Array<{ id: string; title: string }>> {
  const rows = (await q<{ id: string; title: string; parent_id: string | null; extends: unknown; module: string | null }>(
    `SELECT id::text AS id, title, parent_id::text AS parent_id, tag_schema->'extends' AS extends, tag_schema->>'module' AS module
       FROM content_nodes WHERE workspace_id = $1 AND ${liveTagNodeSql()}`,
    [workspaceId],
  )).rows;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const result: Array<{ id: string; title: string }> = [];
  const seen = new Set([tagId]);
  const next = (id: string) => {
    const row = byId.get(id);
    return row ? [...(row.parent_id ? [row.parent_id] : []), ...extendsIdsOf(row.extends)] : [];
  };
  for (let level = next(tagId); level.length;) {
    const following: string[] = [];
    for (const id of level) {
      if (seen.has(id)) continue;
      seen.add(id);
      const row = byId.get(id);
      if (!row || row.module) continue;
      if (await canSeeTag(actor, id)) result.push({ id, title: row.title });
      following.push(...next(id));
    }
    level = following;
  }
  return result;
}

export { byPinThenName };

/** The tag's own views by pin_order then name, then the views it inherits
 *  (rule 5), nearest tag first, each marked `inherited_from` (the tag id) and
 *  `inherited_name`: they show the tag's own notes, read only — copying one
 *  makes it the tag's own. Null when the actor can't see the tag. */
export async function listTagViews(actor: ActorCtx, workspaceId: string, tagId: string): Promise<unknown[] | null> {
  if (!(await canSeeTag(actor, tagId))) return null;
  const ancestors = await viewAncestors(actor, workspaceId, tagId);
  // Writes append in creation order; sort here by pin_order then name.
  const views = await viewRecordsOfMany("tag", workspaceId, [tagId, ...ancestors.map((a) => a.id)]);
  const viewsOf = (id: string) => (views.get(id) ?? []).slice().sort(byPinThenName);
  return [
    ...viewsOf(tagId),
    ...ancestors.flatMap((a) => viewsOf(a.id).map((view) => ({ ...view, inherited_from: a.id, inherited_name: a.title }))),
  ];
}

/** Saved views are presentation on a tag the editor can see. Re-check, under
 *  the event lock, that the CURRENT actor can see this live tag: a hidden tag
 *  answers 404 on write exactly as it does on GET /:tagId/views. */
async function visibleTagUnderLock(identity: ActorCtx, workspaceId: string, tagId: string): Promise<boolean> {
  const actor = await resolveCurrentActor(identity, workspaceId);
  if (!(await canSeeTag(actor, tagId))) return false;
  const live = await q(
    `SELECT 1 FROM content_nodes
      WHERE workspace_id = $1 AND id = $2 AND ${liveTagNodeSql()}
      FOR UPDATE`,
    [workspaceId, tagId],
  );
  return live.rows.length > 0;
}

/** The current saved view, read under the lock (for tx_meta restore). */
const lockedView = (workspaceId: string, tagId: string, viewId: string): Promise<ViewRecord | null> => viewRecordById("tag", workspaceId, tagId, viewId);

/** A layout that is a library module (the whiteboard, a note view) needs the module on, else throws
 *  ModuleNotImportedError (409 module_not_imported). */
export async function assertLayoutImported(workspaceId: string, layout: string | undefined): Promise<void> {
  if (!layout || !libraryModuleIds().includes(layout)) return;
  if (!(await workspaceHasModule(workspaceId, layout))) throw new ModuleNotImportedError(layout);
}

/** A tag's views take no layout that belongs to a note's tab row (the slides' 「簡報」 draws one note's own text, a
 *  tag has none): refused 422 `view_layout_not_for_tags` before anything is written — the client hides the choice
 *  (useAddView), but the server does not rely on that. */
export function assertLayoutForTag(layout: string | undefined): void {
  if (isNoteOnlyViewLayout(layout)) throw new CodedStatusError(422, "view_layout_not_for_tags", `the "${layout}" view belongs to a note, not a tag`);
}

/** Append a view; null when the tag is missing or hidden. Throws
 *  TagViewNameConflictError for a name the tag already has, and
 *  ModuleNotImportedError for a layout whose module is not imported. */
export async function createTagView(actor: ActorCtx, workspaceId: string, tagId: string, v: ViewCreate, viewId?: string): Promise<{ id: string } | null> {
  return withEventTransaction(workspaceId, async () => {
    if (!(await visibleTagUnderLock(actor, workspaceId, tagId))) return null;
    return appendTagView(actor, workspaceId, tagId, v, {
      authority: { kind: "principal_admin" }, // a view is part of the global tag definition
      uiContext: "tag.view.create",
      viewId,
    });
  });
}

/** The one writer that adds a saved view to a tag (createTagView, a backup
 *  restore): the module gate, the stored element and the
 *  COLLECTION_VIEW_CREATED event. Runs inside the caller's event transaction
 *  (withEventTransaction); the caller decides who may write (`authority`).
 *  Throws ModuleNotImportedError for a layout whose module is not
 *  imported — nothing is written. A name the tag already has throws
 *  TagViewNameConflictError, or with `skipNameClash` returns null and writes
 *  no view and no event. */
export async function appendTagView(
  actor: ActorCtx,
  workspaceId: string,
  tagId: string,
  v: ViewCreate,
  opts: { authority: Authority; uiContext: string; skipNameClash?: boolean; viewId?: string },
): Promise<{ id: string } | null> {
  assertLayoutForTag(v.layout);
  await assertLayoutImported(workspaceId, v.layout);
  // The tag row is locked (FOR UPDATE), so the name check and the insert below see the same names.
  const tag = (await q(
    `SELECT 1 FROM content_nodes WHERE workspace_id = $1 AND id = $2 AND ${liveTagNodeSql()} FOR UPDATE`,
    [workspaceId, tagId],
  )).rows[0];
  if (opts.skipNameClash && tag && await viewNameTaken(workspaceId, tagId, v.name)) return null;
  return mutate<{ id: string }>({
    actor,
    workspaceId,
    authority: opts.authority,
    timing: "after", // view id is app-generated
    event: {
      type: "COLLECTION_VIEW_CREATED",
      targetType: "collection_view",
      targetId: (r) => r.id,
      payload: { tag_id: tagId, name: v.name, layout: v.layout },
      txMeta: { inverse_op: "collection_view.deleted", ui_context: opts.uiContext },
    },
    apply: async () => {
      if (!tag) throw new Error("tag not found");
      if (await viewNameTaken(workspaceId, tagId, v.name)) throw new TagViewNameConflictError(v.name);
      const viewId = opts.viewId ?? randomUUID();
      await insertNewView({ workspaceId, holderId: tagId, viewId, by: actor, view: { ...v, pin_order: v.pin_order ?? 0 } });
      await touchViewHolder(tagId);
      return { id: viewId };
    },
  });
}

/** Merge the changed keys into a view; false when the tag or view is missing.
 *  Throws TagViewNameConflictError when a rename takes another view's name
 *  (nothing is changed); keeping the view's own name is not a conflict. */
export async function updateTagView(actor: ActorCtx, workspaceId: string, tagId: string, viewId: string, updates: ViewPatch): Promise<boolean> {
  // Only the changed keys (jsonb merge); group_by may be set to null.
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  for (const k of Object.keys(updates) as Array<keyof typeof updates>) patch[k] = updates[k] ?? null;

  return withEventTransaction(workspaceId, async () => {
    if (!(await visibleTagUnderLock(actor, workspaceId, tagId))) return false;
    // Capture prev (the view element) for restore-via-tx_meta, under the lock.
    const prev = await lockedView(workspaceId, tagId, viewId);
    if (!prev) return false;
    assertLayoutForTag(updates.layout);
    await assertLayoutImported(workspaceId, updates.layout);
    await mutate({
      actor,
      workspaceId,
      authority: { kind: "principal_admin" }, // a view is part of the global tag definition
      event: {
        type: "COLLECTION_VIEW_UPDATED",
        targetType: "collection_view",
        targetId: viewId,
        payload: { tag_id: tagId, changed: Object.keys(updates) },
        txMeta: {
          inverse_op: "collection_view.updated",
          prev_field_values: prev,
          ui_context: "tag.view.patch",
        },
      },
      apply: async () => {
        // A rename goes through the same unique-name rule as create (the tag row is locked above).
        if (updates.name !== undefined && await viewNameTaken(workspaceId, tagId, updates.name, viewId)) throw new TagViewNameConflictError(updates.name);
        await patchView(workspaceId, tagId, viewId, patch);
        await touchViewHolder(tagId);
      },
    });
    return true;
  });
}

/** Drop a view; false when the tag or view is missing. */
export async function deleteTagView(actor: ActorCtx, workspaceId: string, tagId: string, viewId: string): Promise<boolean> {
  return withEventTransaction(workspaceId, async () => {
    if (!(await visibleTagUnderLock(actor, workspaceId, tagId))) return false;
    const prev = await lockedView(workspaceId, tagId, viewId);
    if (!prev) return false;
    const prevView = prev as { name?: string };
    await mutate({
      actor,
      workspaceId,
      // a view is part of the global tag definition; its deletion has no inverse (restoreContract.ts)
      authority: { kind: "irreversible", of: { kind: "principal_admin" } },
      event: {
        type: "COLLECTION_VIEW_DELETED",
        targetType: "collection_view",
        targetId: viewId,
        payload: { tag_id: tagId, name: prevView?.name },
        // Restoring a deleted view = re-INSERT from the captured prev fields.
        txMeta: {
          inverse_op: "collection_view.created",
          prev_field_values: prev,
          ui_context: "tag.view.delete",
        },
      },
      apply: async () => {
        await removeView(workspaceId, tagId, viewId);
        await touchViewHolder(tagId);
      },
    });
    return true;
  });
}
