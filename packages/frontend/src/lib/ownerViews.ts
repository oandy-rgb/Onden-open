import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useNode } from "./appStore";
import { localCopy, reads, type ViewOwner } from "./data";
import { useLiveRefetch } from "./liveInvalidation";
import { registerModuleState } from "./moduleState";

// The saved views of one owner (a tag's, or a note's), read once and shared by
// everything that shows them: the tab row above the page and the pane that
// shows the open tab are different components, and both must see the same
// list after a rename, a reorder or a delete. A change is written through
// lib/data's viewWriter and then re-read here (reloadOwnerViews).
// Every list the server answers is kept with this device's local copy, and the
// first read of an owner on a page shows that kept list at once: the tabs and
// the whiteboard tab do not wait for the network, and an offline start (or a
// network that never answers, cut by the read deadline) still shows them.

/** "canvas", "content", a note view's module id, or a retired layout (@onden/markdown isRetiredViewLayout). */
export type StoredViewLayout = string;

export interface SavedView {
  id: string;
  tag_id: string;
  name: string;
  layout: StoredViewLayout;
  filters: unknown[];
  sorts: unknown[];
  group_by: string | null;
  visible_fields: string[];
  layout_config: Record<string, unknown>;
  /** The place among the tabs (lowest first); the server breaks ties by name. */
  pin_order: number;
  /** A view this tag inherits from a parent tag (rule 5): the id and name of
   *  the tag it belongs to. It shows this tag's notes, read only; 「複製成自己的」
   *  makes an editable copy. */
  inherited_from?: string;
  inherited_name?: string;
}

export type OwnerViewsStatus = "loading" | "ready" | "failed";
/** `contentRemovable` is the server's answer to "may this note's 「內容」 tab be removed" (another tab shows); the page only reads it. */
export type OwnerViewsState = { views: SavedView[]; status: OwnerViewsStatus; contentRemovable: boolean };

const LOADING: OwnerViewsState = { views: [], status: "loading", contentRemovable: false };
const states = new Map<string, OwnerViewsState>();
const listeners = new Set<() => void>();
const inFlight = new Map<string, Promise<void>>();
/** The one read queued behind a running read of the owner: every request made while that read runs waits for it. */
const queued = new Map<string, Promise<void>>();

const keyOf = (owner: ViewOwner) => `${owner.kind}:${owner.id}`;
const emit = () => listeners.forEach((listener) => listener());

function put(key: string, next: OwnerViewsState) {
  states.set(key, next);
  emit();
}

/** Read the owner's views again. One read at a time per owner; a request made
 *  while one is running gets one more read after it (the running read may have
 *  reached the server before the change that asked, e.g. a save that landed
 *  during it), shared by every request made meanwhile, so the answer is at
 *  least as new as the request. The returned promise settles when the read that
 *  answers this request has ended: with nothing running, that read; with one
 *  running, the queued read after it (so an awaiting caller, e.g. a page opening
 *  the view it just made, waits for up to two reads, each ended by the read
 *  deadline at worst). It never rejects. A failed read keeps the views already shown.
 *  Nothing shown yet: the list kept with the local copy is shown while the
 *  server is asked. */
export function reloadOwnerViews(owner: ViewOwner): Promise<void> {
  const key = keyOf(owner);
  const running = inFlight.get(key);
  if (running) {
    const next = queued.get(key);
    if (next) return next;
    const after = running.then(() => {
      queued.delete(key);
      return reloadOwnerViews(owner);
    });
    queued.set(key, after);
    return after;
  }
  let answered = false;
  let keptShown = Promise.resolve();
  if (!states.get(key)?.views.length) {
    keptShown = localCopy.keptList(`views:${key}`).then((kept) => {
      // Kept by this file from a server answer (below), so its rows are SavedView.
      if (answered || states.get(key)?.views.length || !kept?.length) return;
      put(key, { views: kept as SavedView[], status: states.get(key)?.status ?? "ready", contentRemovable: false });
    }, () => { /* no copy on this device: the server's answer is the only one */ });
  }
  const read = (async () => {
    try {
      // A reply without a list must not take the page down.
      const reply = await reads.views.list<SavedView>(owner);
      answered = true;
      // The list layout was removed (migration 111 made stored ones tables);
      // one restored from an older event still shows as a table.
      const views = (Array.isArray(reply?.views) ? reply.views : [])
        .map((view) => (view.layout as string) === "list" ? { ...view, layout: "table" } : view);
      // A read is queued behind this one because something changed after it was asked for: this answer may be
      // older than that change, so a page already showing a list waits for the queued read instead of
      // stepping back to it for a moment.
      if (!(queued.has(key) && states.get(key)?.status === "ready")) {
        put(key, { views, status: "ready", contentRemovable: reply?.content_tab_removable === true });
      }
      // No local copy (memory-only device) or a failed save: the next start asks the server again.
      void localCopy.keepList(`views:${key}`, views).catch(() => {});
    } catch {
      // "failed" with no views means none is kept here either: the kept list is shown first.
      await keptShown;
      put(key, { ...(states.get(key) ?? LOADING), status: "failed" });
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, read);
  return read;
}

/** The views last read for the owner, without subscribing: for a decision made
 *  outside rendering (which board a page opens). Empty until first read. */
export function peekOwnerViews(owner: ViewOwner): readonly SavedView[] {
  return states.get(keyOf(owner))?.views ?? [];
}

/** A note's saved views: as the tab row last read them, else as the note's own row carries them. */
export function storedViewsOf(node: { id: string; collection_views?: unknown }): readonly SavedView[] {
  const read = peekOwnerViews({ kind: "node", id: node.id });
  return read.length > 0 ? read : Array.isArray(node.collection_views) ? node.collection_views as SavedView[] : [];
}

/** Forget everything read (tests, and a switch of account). */
export function resetOwnerViews(): void {
  states.clear();
  inFlight.clear();
  queued.clear();
  emit();
}

/** The owner's views, loaded when first asked for and again when someone
 *  else changes them. `owner` null (nothing to show views of) reads nothing.
 *  Until the list is read, or when it cannot be (offline, a note made on this
 *  device and not sent yet), a note's views are the ones its own row carries
 *  (the views it was made with): a handwritten note made offline has its 「手寫」
 *  tab and its pages, not an empty 「內容」. A read that failed counts as not read
 *  on purpose: the row's own views are what this device last knew. */
export function useOwnerViews(owner: ViewOwner | null): OwnerViewsState & { reload: () => Promise<void> } {
  const ownerKind = owner?.kind;
  const ownerId = owner?.id;
  const key = owner ? keyOf(owner) : null;
  const state = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => (key ? states.get(key) ?? LOADING : LOADING),
  );
  const reload = useCallback(
    () => (ownerKind && ownerId ? reloadOwnerViews({ kind: ownerKind, id: ownerId }) : Promise.resolve()),
    [ownerKind, ownerId],
  );
  useEffect(() => { if (key) void reload(); }, [key, reload]);
  // Someone else's change (another device, a teammate, an agent) re-reads the list.
  useLiveRefetch("changed", () => (key ? reload() : undefined), { collapseEcho: true, onVisible: true });
  const ownRow = useNode(ownerKind === "node" ? ownerId ?? null : null);
  const views = useMemo(
    () => (state.status !== "ready" && state.views.length === 0 && Array.isArray(ownRow?.collection_views) ? ownRow.collection_views as unknown as SavedView[] : state.views),
    [state.status, state.views, ownRow?.collection_views],
  );
  return { ...state, views, reload };
}
registerModuleState({ name: "ownerViews", scope: "account", clear: resetOwnerViews });
