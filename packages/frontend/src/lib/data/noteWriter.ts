import type { ContentNode } from "../api";
import { upsertNode, removeNode, upsertAttribute } from "../localDb";
import { randomUUID } from "../uuid";
import { t } from "../i18n";
import { WriteActionError, isHandledNoteExists, reportWriteFailure, writeFailureMessage } from "./writeErrors";
import { addNode, addNodeTag, dropNode, patchNode, setNodeAttr } from "./storeOps";
import { type WriteRequest, type WriteResult } from "./writeQueue";
import type { KeptWrite } from "./keptWrites";
import { preserveDirectRejection } from "./writeRecovery";
import { optimisticFields, pendingFields } from "./optimisticFields";
import { makeWriteLifecycle } from "./writeLifecycle";
import type { DataCtx } from "./types";
import { clampNoteTitle, NODE_TITLE_MAX, newNoteSiteDefault, noteSizeProblem, slugify } from "@onden/markdown";
import { SERVER_ERROR_MESSAGES } from "../serverErrors";
import { nodeOf } from "../nodeIndex";
import { subtreeIdsOf } from "../treeWalk";
import { isNote } from "@onden/markdown/contract";
import type { SavedTasks } from "@onden/contract";
import { serverTruth } from "./serverTruthLoad";
import { nodeIndexOf } from "../nodeIndex";
import { settleSiteMarks } from "./siteMarks";
import { historyWriterFor } from "./onlineWriters";
import type { EditorBodyChange } from "../editorChangeLog";
import { makeOnlineOperation } from "./onlineWrite";

export type NotePatch = Partial<Pick<ContentNode, "title" | "markdown" | "parent_id" | "hidden" | "slug" | "presentation" | "order_key">>;
type CursorState = { anchor: number; head: number };
type NoteWriteOptions = { cursorState?: CursorState; baseMarkdown?: string; keepalive?: boolean;
  /** The version of the note's text `baseMarkdown` is, when the caller knows it (the editor's base: lib/data/bodyVersions.ts); sent as `based_on_version`. */
  basedOnVersion?: string;
  /** The editor's own edits since the base (lib/editorChangeLog.ts); the server uses them to move block anchors. */
  bodyChange?: EditorBodyChange;
  /** The patch's queue row, written while it waited (keptWrites.ts): it is sent under that row's key. */
  kept?: KeptWrite };
/** A note's first value for one attribute, written with the note itself. */
export type InitialAttribute = { key: string; value: string; value_type?: "text" | "number" | "date" | "bool" | "node_ref"; is_inheritable?: boolean };
/** A tab a note is made with (POST /api/nodes `views`; backend noteViews.ts newNoteViewsSchema): a saved view of the note. */
type InitialView = { layout: string; name: string; pin_order?: number; layout_config?: Record<string, unknown> };
/** `id` lets a caller retry the same creation: it doubles as the Idempotency-Key
 *  so the server never creates a second note (quick capture keeps its ids
 *  across a refused or lost attempt). `tagIds` and `attributes` are applied in
 *  the SAME server request and transaction: the note never exists without them
 *  (a handwriting page without its kind, a collection row without its tag), and a refusal
 *  of any of them refuses the whole creation. */
export type CreateNote = {
  title: string; markdown?: string; node_type?: ContentNode["node_type"]; id?: string; parent_id?: string | null;
  /** Provenance: "ai" for a saved answer. Defaults to "manual". */
  source_type?: "manual" | "ai";
  tagIds?: string[]; attributes?: InitialAttribute[];
  /** The tabs the note is made with, in the same request (a note made from a PDF: its pages first, 「內容」 hidden). */
  views?: InitialView[];
  /** A top-level note's space (default: the creator's personal space). */
  space_id?: string | null;
  /** The caller opens the existing note when its id is already taken (409
   *  `note_exists`): that answer is neither shown nor kept in recovery. */
  existingNoteIsFine?: true;
};
/** `deduped`: the server had already committed this request's Idempotency-Key
 *  (an earlier attempt, or another device creating the same deterministic id)
 *  and answered without a row — `node` is then this device's optimistic copy,
 *  not the server's; re-read it before trusting its fields. */
export type NoteResult = { status: WriteResult<ContentNode>["status"]; node: ContentNode; deduped?: true };

/** Owns the note-write lifecycle: optimistic state, local mirror, durable
 * submission, server reconciliation and rollback. Callers express note intent
 * and show success only after this resolves. Failures are reported here;
 * rejection remains observable to an editor which must retain its dirty draft. */
export function makeNoteWriter(ctx: DataCtx) {
  const submit = makeWriteLifecycle(ctx);
  const history = historyWriterFor(ctx);
  const onlineOperation = makeOnlineOperation(ctx);

  /** The size caps the server holds every note to (@onden/markdown
   *  noteLimits.ts), checked before anything is shown or queued: a queued
   *  write over a cap would be refused on every sync. `replaces`: the body the
   *  write replaces (absent: a new note); one already over may not get longer. */
  function sizeRefusal(note: { title?: string | null; markdown?: string | null }, replaces?: string): WriteActionError | null {
    const problem = noteSizeProblem(note, { markdown: replaces });
    return problem ? new WriteActionError(t(SERVER_ERROR_MESSAGES[problem]!)) : null;
  }

  function assertFits(note: { title?: string | null; markdown?: string | null }) {
    const error = sizeRefusal(note);
    if (!error) return;
    reportWriteFailure(error, ctx.addToast);
    throw error;
  }

  /** The app itself refuses a save of typed text before anything is sent. The server's refusals reach the recovery
   *  panel through writeQueue (preserveDirectRejection); this one never gets there, so it is kept here, the same way,
   *  before the error reaches the editor: opening another note or reloading must not lose the text. */
  async function refuseUnsent(error: WriteActionError, request: WriteRequest): Promise<never> {
    try { await preserveDirectRejection({ ...request, idemKey: randomUUID() }, writeFailureMessage(error), error); }
    catch (storageError) { reportWriteFailure(storageError, ctx.addToast); }
    // The recovery entry is the notice when it holds text; otherwise this is the only one.
    reportWriteFailure(error, ctx.addToast);
    throw error;
  }

  function reconcile(id: string, expected: ContentNode, replacement: Partial<ContentNode>) {
    ctx.setData((state) => {
      const node = nodeIndexOf(state.nodes).get(id);
      if (!node) return state;
      const changes: Partial<ContentNode> = {};
      for (const key of Object.keys(replacement) as (keyof ContentNode)[]) {
        if (node[key] === expected[key]) Object.assign(changes, { [key]: replacement[key] });
      }
      return patchNode(state, id, changes);
    });
  }

  async function commit(id: string, optimistic: ContentNode, request: WriteRequest, rollback: () => void, options: { deleted?: boolean; /** A delete: the resources it takes with it (writeLifecycle). */ takesWith?: string[]; created?: boolean; settle?: ReturnType<typeof optimisticFields<ContentNode>>; changedFields?: string[]; mirrorAttributes?: InitialAttribute[] } = {}): Promise<NoteResult> {
    const { deleted = false, takesWith, created = false, settle, changedFields = [], mirrorAttributes = [] } = options;
    let serverNode: ContentNode | null = null;
    let deduped = false;
    const before = ctx.data;
    const result = await submit<ContentNode & { saved_tasks?: SavedTasks }>(`node:${id}`, request, {
      destructive: deleted,
      takesWith,
      mirror: async () => {
        const current = nodeOf(ctx.data, id);
        if (current && !deleted) {
          await upsertNode(current);
          for (const a of mirrorAttributes) await upsertAttribute(id, a.key, a.value, a.value_type ?? "text", a.is_inheritable ?? false, "ui");
        } else if (deleted || created) await removeNode(id);
      },
      accepted: async (saved) => {
        let tasks: SavedTasks | undefined;
        deduped = saved.status === "accepted" && (saved.value as { deduped?: boolean } | null)?.deduped === true;
        if (saved.status === "accepted" && saved.value?.id === id) {
          // `noop`: the server found nothing to change and wrote nothing (no
          // history point); the row it returns is the note as it is.
          const { saved_tasks, ...row } = saved.value;
          tasks = saved_tasks;
          serverNode = row;
          delete (serverNode as { noop?: true }).noop;
          // A create answers with the note's place on the site as stored: settle the drawing on it (the parent
          // this device drew from may have changed since). Local copy too.
          if (created && serverNode.attrs) settleSiteMarks(ctx, id, serverNode.attrs);
          if (!deleted) {
            const unchanged = { ...serverNode };
            for (const key of changedFields as (keyof ContentNode)[]) {
              // Patch fields are reconciled by the journal below; metadata can
              // still be merged using the existing value guard.
              delete unchanged[key];
            }
            reconcile(id, optimistic, unchanged);
          }
        }
        if (settle) {
          const { expected, replacement } = settle(true, serverNode ?? {});
          reconcile(id, expected as ContentNode, replacement);
        }
        if (tasks) await (await serverTruth()).takeSavedTasks(ctx, id, before, tasks);
      },
      rejected: async () => {
        if (settle) {
          const { expected, replacement } = settle(false);
          reconcile(id, expected as ContentNode, replacement);
        } else rollback();
        // A refused move or delete: what I remember may not be what the server has (it may be gone already).
        if (deleted || changedFields.some((key) => key === "parent_id")) await (await serverTruth()).settleNodeToServer(id, ctx.setData);
      },
      unconfirmed: () => { settle?.(true); },
    });
    return { status: result.status, node: serverNode ?? optimistic, ...(deduped ? { deduped: true as const } : {}) };
  }

  /** `key`: the request's Idempotency-Key. The id, so a caller's retry of the same create is applied once. */
  async function create(input: CreateNote, key: string | null = input.id ?? null): Promise<NoteResult> {
    assertFits(input);
    const node: ContentNode = {
      id: input.id ?? randomUUID(), title: input.title, markdown: input.markdown ?? "",
      slug: slugify(input.title),
      source_type: input.source_type ?? "manual", node_type: input.node_type ?? "content",
      // Newest among its siblings until the server's own time replaces it
      // (lib/childOrder: a row with no key yet sorts last).
      created_at: new Date().toISOString(),
      ...(input.parent_id !== undefined ? { parent_id: input.parent_id } : {}),
      ...(input.space_id ? { space_id: input.space_id } : {}),
      // Drawn at once, as the server will list them (its own ids replace these when the note is read again).
      ...(input.views?.length ? { collection_views: input.views.map((view) => ({ id: randomUUID(), ...view })) } : {}),
    };
    const tagIds = input.tagIds ?? [];
    const attributes = input.attributes ?? [];
    const predictedSiteDefault = (state: typeof ctx.data) =>
      newNoteSiteDefault(node.parent_id ? nodeIndexOf(state.nodes).get(node.parent_id)?.attrs : undefined) ?? {};
    const siteDefaultAttributes = Object.entries(predictedSiteDefault(ctx.data)).map(([key, value]) => ({ key, value }));
    ctx.setData((state) => {
      if (nodeIndexOf(state.nodes).has(node.id)) return state;
      let next = addNode(state, node);
      for (const tagId of tagIds) next = addNodeTag(next, node.id, tagId);
      for (const a of attributes) next = setNodeAttr(next, node.id, a.key, a.value);
      // The server gives a note made under a kept-off note the same default (backend siteDefault.ts); drawn now so
      // an offline note does not look published until it syncs. Not sent: the server decides, from the parent it has.
      for (const [key, value] of Object.entries(predictedSiteDefault(next))) next = setNodeAttr(next, node.id, key, value);
      return next;
    });
    return commit(node.id, node, {
      method: "POST", path: "/api/nodes",
      body: JSON.stringify({
        id: node.id, title: node.title, markdown: node.markdown, source_type: node.source_type, node_type: node.node_type,
        ...(node.markdown ? { return_tasks: true } : {}),
        ...(input.parent_id !== undefined ? { parent_id: input.parent_id } : {}),
        ...(input.space_id ? { space_id: input.space_id } : {}),
        ...(tagIds.length ? { tag_ids: tagIds } : {}),
        ...(attributes.length ? { attributes } : {}),
        ...(input.views?.length ? { views: input.views } : {}),
      }),
      idemKey: key,
      ...(input.existingNoteIsFine ? { existingNoteIsFine: true as const } : {}),
    }, () => ctx.setData((state) => dropNode(state, node.id)), { created: true, mirrorAttributes: [...attributes, ...siteDefaultAttributes] });
  }

  /** Have the one note whose id is derived from what it is about (a calendar event): made, or the one already under
   *  that id, brought back from the trash if it was deleted. False when taking it out of the trash was only queued;
   *  rejects on a refusal, already reported. The request key is new each time, never the id: a used key is answered
   *  for 30 days without running the request, so a note deleted and made again would stay in the trash. */
  async function ensureDerived(input: CreateNote & { id: string }): Promise<boolean> {
    try {
      await create({ ...input, existingNoteIsFine: true }, randomUUID());
      return true;
    } catch (error) {
      if (!isHandledNoteExists({ existingNoteIsFine: true }, error)) throw error;
    }
    await ctx.refresh();
    return nodeOf(ctx.data, input.id) !== undefined || (await history.undelete(input.id)).status === "accepted";
  }

  async function duplicate(source: ContentNode): Promise<NoteResult> {
    if (!isNote(source)) {
      const error = new WriteActionError(t("Only notes can be duplicated."));
      reportWriteFailure(error, ctx.addToast);
      throw error;
    }
    // The server's copy title (services/noteDuplicate.ts): it fits the cap. The
    // ending is in the person's language and is sent along, so both agree.
    const suffix = ` ${t("(Copy)")}`;
    const title = `${clampNoteTitle(source.title, NODE_TITLE_MAX - suffix.length)}${suffix}`;
    const node: ContentNode = {
      id: randomUUID(), title, markdown: source.markdown,
      slug: slugify(title),
      source_type: "manual", node_type: "content", parent_id: source.parent_id ?? null,
    };
    ctx.setData(state => addNode(state, node));
    return commit(node.id, node, {
      method: "POST", path: `/api/nodes/${source.id}/duplicate`,
      body: JSON.stringify(suffix === " (Copy)" ? { id: node.id } : { id: node.id, copy_suffix: suffix }),
    }, () => ctx.setData(state => dropNode(state, node.id)), { created: true });
  }

  function writeRequest(id: string, changes: NotePatch, options: NoteWriteOptions, promote: boolean): WriteRequest {
    return {
      method: promote ? "POST" : "PATCH", path: `/api/nodes/${id}${promote ? "/promote" : ""}`,
      body: promote ? null : JSON.stringify({ ...changes, ...(changes.markdown !== undefined ? { return_tasks: true } : {}), cursor_state: options.cursorState, base_markdown: options.baseMarkdown, ...(options.basedOnVersion && options.baseMarkdown !== undefined ? { based_on_version: options.basedOnVersion } : {}), ...(options.bodyChange ? { body_change: options.bodyChange } : {}) }),
      init: { keepalive: options.keepalive },
    };
  }

  /** The request `patch` would send now, for a row kept before it is made; null when `patch` would refuse it here. */
  function patchRequest(id: string, changes: NotePatch, options: NoteWriteOptions = {}): WriteRequest | null {
    const node = nodeOf(ctx.data, id);
    return node && !sizeRefusal(changes, options.baseMarkdown ?? node.markdown) ? writeRequest(id, changes, options, false) : null;
  }

  async function change(id: string, changes: NotePatch, options: NoteWriteOptions = {}, promote = false): Promise<NoteResult> {
    const request = writeRequest(id, changes, options, promote);
    const { kept } = options;
    // The text is refused before anything is sent: its row would only be refused again on every sync. It goes once the
    // refusal's copy is in recovery, not before.
    const refused = <T>(refusal: Promise<T>) => refusal.finally(() => { void kept?.drop(); });
    const previous = nodeOf(ctx.data, id);
    if (!previous) {
      return refused(refuseUnsent(new WriteActionError(t("This note is no longer available. Keep your draft and reopen the note.")), request));
    }
    const tooBig = sizeRefusal(changes, options.baseMarkdown ?? previous.markdown);
    if (tooBig) return refused(refuseUnsent(tooBig, request));
    if (changes.parent_id === id) {
      // A note under itself is nothing the server keeps (it reads it as "top level"): not drawn, not sent.
      const error = new WriteActionError(t(SERVER_ERROR_MESSAGES.parent_cycle!));
      void kept?.drop();
      reportWriteFailure(error, ctx.addToast);
      throw error;
    }
    const settle = optimisticFields<ContentNode>(`node:${id}`, previous, changes);
    const optimistic = { ...previous, ...changes };
    ctx.setData((state) => patchNode(state, id, changes));
    const before = Object.fromEntries(Object.keys(changes).map((key) => [key, previous[key as keyof ContentNode]]));
    if (kept) {
      // Before this write's own record (same chain): the kept row becomes this request, under the key it is sent with.
      request.idemKey = kept.idemKey;
      void kept.rewrite(request, { asSave: true });
    }
    const write = commit(id, optimistic, request, () => reconcile(id, optimistic, before), { settle, changedFields: Object.keys(changes) });
    kept?.follow(write);
    return write;
  }

  /** Takes back a note that was started and left untouched. The server judges that, under its lock (nodeTrash.ts
   *  trashIfUntouched): this device can be behind what another device or a live-editing room has just stored. Online only and never
   *  queued: sent later, it would be asked of a note that has moved on. False, with nothing shown, when the note stays. */
  async function removeIfUntouched(id: string): Promise<boolean> {
    try {
      return await onlineOperation(`node:${id}`, "", async (submit) => {
        const answer = await submit<{ deleted: boolean }>(`/api/nodes/${id}?untouched=1`, undefined, "DELETE");
        if (!("deleted" in answer) || !answer.deleted) return false;
        ctx.setData((state) => dropNode(state, id));
        await removeNode(id).catch(() => null);
        return true;
      }, undefined, () => true);
    } catch { return false; }
  }

  async function remove(id: string): Promise<NoteResult | null> {
    const previous = nodeOf(ctx.data, id);
    if (!previous) return null;
    const edges = ctx.data.edges.filter((edge) => edge.source_node_id === id || edge.target_node_id === id);
    const tasks = ctx.data.tasks.filter((task) => task.node_id === id || task.id === id);
    // dropNode also drops the node's tag row and pointers: a refused delete restores them too.
    const tags = ctx.data.tags?.filter((tag) => tag.id === id) ?? [];
    const pointers = ctx.data.pointers?.filter((p) => p.parent_id === id || p.target_id === id) ?? [];
    // The server trashes the subtree, so the delete must not overtake a write of anything in it (a note under it, a task
    // written in one), nor a move still on its way, which may be taking a note out from under it.
    const below = subtreeIdsOf(ctx.data.nodes, id);
    const takesWith = [
      ...ctx.data.nodes.filter((node) => below.has(node.id) || pendingFields(`node:${node.id}`).has("parent_id")).map((node) => `node:${node.id}`),
      ...ctx.data.tasks.filter((task) => task.node_id && below.has(task.node_id)).map((task) => `task:${task.id}`),
    ];
    ctx.setData((state) => dropNode(state, id));
    return commit(id, previous, { method: "DELETE", path: `/api/nodes/${id}`, body: null }, () => {
      ctx.setData((state) => ({
        ...state,
        nodes: nodeIndexOf(state.nodes).has(id) ? state.nodes : [...state.nodes, previous],
        edges: [...state.edges, ...edges.filter((edge) => !state.edges.some((current) => current.id === edge.id))],
        tasks: [...state.tasks, ...tasks.filter((task) => !state.tasks.some((current) => current.id === task.id))],
        ...(state.tags && tags.length ? { tags: [...state.tags, ...tags.filter((tag) => !state.tags!.some((current) => current.id === tag.id))] } : {}),
        ...(state.pointers && pointers.length ? { pointers: [...state.pointers, ...pointers.filter((p) => !state.pointers!.some((current) => current.id === p.id))] } : {}),
      }));
    }, { deleted: true, takesWith });
  }

  return {
    create: (input: CreateNote) => create(input),
    ensureDerived, duplicate, remove, removeIfUntouched, patchRequest,
    patch: (id: string, changes: NotePatch, options?: NoteWriteOptions) => change(id, changes, options),
    promote: (id: string) => change(id, { hidden: false }, undefined, true),
  };
}
