// The app-wide external store (H4 structural fix).
//
// Why not React state in BuilderApp: the Bootstrap blob + selection + the
// editor draft all lived in useState hooks composed by BuilderApp, so every
// editor keystroke re-rendered the whole workspace tree. This store moves
// that state OUT of the render path; components subscribe to exactly the
// slice they need via `useAppSelector`, so a draft change re-renders only
// draft subscribers.
//
// Same pattern as lib/i18n.ts (useSyncExternalStore + module-level state) —
// deliberately hand-rolled, no zustand: the project vendors dependencies it
// can own, and selector-grade granularity only needs a cached-snapshot
// selector hook (below).
//
// Mutation flow is unchanged: the lib/data/ factories stay the mutation
// layer — their DataCtx now reads/writes this store instead of a useState
// pair (see useAppData.ts). Components NEVER write state directly; they call
// actions exported here or mutations from lib/data/.

import { backendReachable, connectionForRead } from "./browserNetwork";
import { setWorkspaceDayStartSource, setWorkspaceTimeZoneSource } from "./localDate";
import { workspaceZoneOf } from "./workspaceTime";
import { useCallback, useRef, useSyncExternalStore } from "react";
import { nodeIndexOf } from "./nodeIndex";
import type { AccessRefusal } from "./accessRevoked";
import { registerModuleState } from "./moduleState";
import { nodeNeedsBody, noWorkspaceData, type Bootstrap, type Canvas, type CanvasMeta, type ContentNode, type Tag, type Workspace } from "./api";
import type { LocalCopyState } from "./localCopyState";
import { t } from "./i18n";
import { isSystemNode, tagsById } from "./systemNodes";
import { canvasList } from "./canvasList";
import { hostCan } from "./hostCapabilities";
import { isNote } from "@onden/markdown/contract";

// ── Types ────────────────────────────────────────────────────────────────────

export type ToastAction = { label: string; onClick: () => void };
export type ToastKind = "success" | "error" | "info" | "warning";
// `duration` = ms before auto-dismiss; 0 = sticky (the user must dismiss it).
// ToastStack owns the actual timer so it can pause on hover; the store only
// computes the intended lifetime here, severity-scaled.
/** `inDialog`: the answer to something the person just did inside the open dialog (a file that was downloaded from
 *  Settings), so it shows there instead of waiting for the dialog to close (ToastStack). */
export type Toast = { id: string; message: string; kind: ToastKind; duration: number; action?: ToastAction; inDialog?: boolean; working?: boolean; onDismiss?: () => void };
// "rejected" = saving failed (server rejection or local queue persistence).
// Keep Retry enabled and the draft intact; the error/recovery surface explains
// the cause. "saved" requires server or durable queue acknowledgement.
/** "queued": the save is durable on this device, waiting for the server. */
/** "held": kept on this device for a room that cannot be reached, not yet in this device's note (lib/data/draftRoomHold.ts). */
export type SaveStatus = "saved" | "queued" | "saving" | "unsaved" | "rejected" | "held";
/** What a live-editing room's hold may say of a note. */
export type RoomSaveStatus = Exclude<SaveStatus, "queued" | "rejected">;

/** The sidebar's tabs: 標籤 and 收件匣 (phone only), 筆記. The inbox tab shows the inbox page
 *  (modules/capture InboxScreen, where what waits for a decision is too). */
type OverviewPane = "tags" | "nodes" | "inbox";

export type AppState = {
  /** The Bootstrap blob — server truth mirrored locally (sql.js write-through). */
  data: Bootstrap;
  online: boolean;
  /** The last sync stopped for incompatible versions, rather than a failed connection. */
  heldForUpdate: boolean;
  bootstrapped: boolean;
  /** The local notes list painted before its task rows and edges were read. */
  cachedRelationsPending: boolean;
  /** The local copy's task rows and edges could not be read, even after retries (syncEngine loadLocalRest): the lists are
   *  not waiting any more, and they must not read as empty either. Cleared by a retry or a whole server bootstrap. */
  cachedRelationsUnreadable: boolean;
  /** Step D display gate: true while read-membership may be stale (a permission
   *  change is pending reconciliation, or a reconcile failed). The UI suppresses
   *  possibly-restricted content + shows "updating permissions…" until it clears.
   *  This — NOT the `online` flag — is the real fail-closed lever: `online` drives
   *  the transition refresh and does not hide local content. Set true on a
   *  membership tick / when reconcile starts or fails; false only when a reconcile
   *  converges. */
  membershipGated: boolean;
  /** This device's offline copy (localDb LocalCopyState): "restarting" while its
   *  worker is replaced, "none" when it could not be opened at all. */
  localCopy: LocalCopyState;
  /** Why the server closed the workspace to this account (lib/accessRevoked.ts), null while it is open. The
   *  workspace is replaced by a notice; for a removed account the local mirror is wiped too. */
  accessRevoked: AccessRefusal | null;
  activeCanvas: Canvas | null;
  /** Focused node id (URL-synced). */
  selectedId: string | null;
  /** Editor draft slice — the HOT path. Only draft subscribers re-render per keystroke. */
  overviewDraft: string;
  overviewTitleDraft: string;
  saveStatus: SaveStatus;
  overviewView: "edit" | "preview";
  /** Sidebar state — hot while typing in the search box. */
  overviewSearch: string;
  overviewSearchOpen: boolean;
  overviewSearchFocusPending: boolean;
  /** 「前往標籤」 asked the sidebar's tag list to open and take focus. */
  sidebarTagsFocusPending: boolean;
  overviewPane: OverviewPane;
  toasts: Toast[];
  /** Live editing (modules/collab, an experiment): the server was started with it (bootstrap `features.realtime_collab`) and this
   *  page can reach a room (hostCapabilities `liveEditing`). False until a bootstrap says so: otherwise none of its code loads. */
  liveEditingOffered: boolean;
};

function initialState(): AppState {
  return {
    data: noWorkspaceData,
    online: false,
    heldForUpdate: false,
    bootstrapped: false,
    cachedRelationsPending: false,
    cachedRelationsUnreadable: false,
    membershipGated: false,
    localCopy: "ok",
    accessRevoked: null,
    activeCanvas: null,
    selectedId: null,
    overviewDraft: "",
    overviewTitleDraft: "",
    saveStatus: "saved",
    overviewView: "edit",
    overviewSearch: "",
    overviewSearchOpen: false,
    overviewSearchFocusPending: false,
    sidebarTagsFocusPending: false,
    overviewPane: "nodes",
    toasts: [],
    liveEditingOffered: false,
  };
}

// ── Core ─────────────────────────────────────────────────────────────────────

let state: AppState = initialState();
const listeners = new Set<() => void>();

/** The board open on the whiteboard right now (null when none). A narrow reader so board code does not reach for the whole store. */
export const getActiveCanvas = (): Canvas | null => getAppState().activeCanvas;

/** The modules the workspace has on (null/absent: every module, an older server). A narrow reader for code outside React that only asks which modules are on. */
/** The note selected now, outside React (a hook's later callback comparing it with an earlier one). */
export const getSelectedId = (): string | null => getAppState().selectedId;
export const getWorkspaceModules = (): readonly string[] | null | undefined => getAppState().data.workspace?.modules;

export function getAppState(): AppState {
  return state;
}

/** Merge a partial (or updater-returning-partial) into the state and notify.
 *  Bails without notifying when every named key is referentially unchanged. */
export function setAppState(
  partial: Partial<AppState> | ((s: AppState) => Partial<AppState>),
): void {
  const next = typeof partial === "function" ? partial(state) : partial;
  let changed = false;
  for (const key of Object.keys(next) as Array<keyof AppState>) {
    if (!Object.is(state[key], next[key])) { changed = true; break; }
  }
  if (!changed) return;
  state = { ...state, ...next };
  for (const l of [...listeners]) l();
}

/** `listener` hears each change of which note is selected (not every store change); returns the unsubscribe. */
export function subscribeSelectedId(listener: (selectedId: string | null) => void): () => void {
  let last = state.selectedId;
  return subscribeApp(() => { if (state.selectedId !== last) { last = state.selectedId; listener(last); } });
}

export function subscribeApp(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Test seam — restore pristine state (and notify any stray subscribers). */
export function resetAppState(seed?: Partial<AppState>): void {
  state = { ...initialState(), ...seed };
  for (const l of [...listeners]) l();
}

// Whole state back to the start: a test's next case. Losing the workspace empties only what was made from its content
// (the note being edited, the board open, what was said on screen); whether the page is online, bootstrapped or told it lost
// access is the sync engine's to say.
registerModuleState({ name: "appStore", scope: "page", clear: () => { resetAppState(); } });
registerModuleState({
  name: "appStore.workspaceContent", scope: "workspace",
  clear: () => {
    setAppState({
      activeCanvas: null, selectedId: null, overviewDraft: "", overviewTitleDraft: "", saveStatus: "saved",
      overviewSearch: "", overviewSearchOpen: false, toasts: [],
    });
  },
});

// ── Selector subscription hook ───────────────────────────────────────────────

/** True when a and b are shallow-equal objects/arrays (Object.is per slot). */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  const ka = Object.keys(a) as Array<keyof T>;
  const kb = Object.keys(b) as Array<keyof T>;
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.is(a[k], b[k]));
}

/**
 * Subscribe a component to a slice of the store. Re-renders ONLY when the
 * selected value changes (Object.is by default; pass shallowEqual for
 * selectors that build objects/arrays). The cached snapshot keeps
 * useSyncExternalStore's getSnapshot referentially stable for equal values,
 * which is what makes selector granularity work without zustand.
 */
export function useAppSelector<T>(
  selector: (s: AppState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const isEqualRef = useRef(isEqual);
  isEqualRef.current = isEqual;
  const cacheRef = useRef<{ value: T } | null>(null);
  const getSnapshot = useCallback(() => {
    const next = selectorRef.current(getAppState());
    const cached = cacheRef.current;
    if (cached && isEqualRef.current(cached.value, next)) return cached.value;
    cacheRef.current = { value: next };
    return next;
  }, []);
  return useSyncExternalStore(subscribeApp, getSnapshot, getSnapshot);
}

// ── Stable primitive actions ─────────────────────────────────────────────────
// All referentially stable forever — safe props for React.memo children.

type Updater<T> = T | ((prev: T) => T);
function resolve<T>(updater: Updater<T>, prev: T): T {
  return typeof updater === "function" ? (updater as (p: T) => T)(prev) : updater;
}

export function setData(updater: Updater<Bootstrap>): void {
  setAppState((s) => ({ data: resolve(updater, s.data) }));
}
export function setOnline(online: boolean, reason?: "update"): void {
  setAppState({ online, heldForUpdate: !online && reason === "update" });
}
export function useLiveEditingOffered(): boolean {
  return useAppSelector((s) => s.liveEditingOffered);
}
export function setBootstrapped(bootstrapped: boolean): void {
  setAppState({ bootstrapped });
}
export function setAccessRevoked(accessRevoked: AccessRefusal | null): void {
  setAppState({ accessRevoked });
}

/** Step D fail-closed display gate — see AppState.membershipGated. The one door for the flag: a caller says the
 *  workspace should lock and this decides whether it can. Never in an environment without other members (the local
 *  edition, lib/hostCapabilities.ts): nobody's access could have changed there. Never while the server cannot be
 *  asked (backendReachable): no check can finish to lift it, and the local copy must stay usable; the next sync
 *  after the connection returns checks again. Asked at the moment of locking, so an answer, a retry or a re-run
 *  that arrives after the browser went offline locks nothing. */
export function setMembershipGated(membershipGated: boolean): void {
  setAppState({ membershipGated: membershipGated && hostCan("membershipCheck") && backendReachable() });
}
export function setActiveCanvas(updater: Updater<Canvas | null>): void {
  setAppState((s) => ({ activeCanvas: resolve(updater, s.activeCanvas) }));
}
export function setSelectedId(updater: Updater<string | null>): void {
  setAppState((s) => ({ selectedId: resolve(updater, s.selectedId) }));
}
export function setOverviewView(updater: Updater<"edit" | "preview">): void {
  setAppState((s) => ({ overviewView: resolve(updater, s.overviewView) }));
}
export function setOverviewSearch(overviewSearch: string): void {
  setAppState({ overviewSearch });
}
/** Reveal the note search and request focus once. Keeping it expanded across
 * navigation does not request focus again when the sidebar remounts. */
export function openOverviewSearch(): void {
  setAppState({ overviewPane: "nodes", overviewSearchOpen: true, overviewSearchFocusPending: true });
}
/** Consume only after the sidebar has mounted its input. */
export function consumeOverviewSearchFocus(): boolean {
  if (!getAppState().overviewSearchFocusPending) return false;
  setAppState({ overviewSearchFocusPending: false });
  return true;
}
/** Ask the sidebar's tag list (the desktop's 標籤 section, the phone's 標籤
 *  tab) to open and take focus once. */
export function focusSidebarTags(): void {
  setAppState({ overviewPane: "tags", sidebarTagsFocusPending: true });
}
/** Consume only after the tag list has mounted. */
export function consumeSidebarTagsFocus(): boolean {
  if (!getAppState().sidebarTagsFocusPending) return false;
  setAppState({ sidebarTagsFocusPending: false });
  return true;
}
export function closeOverviewSearch(): void {
  setAppState({ overviewSearch: "", overviewSearchOpen: false, overviewSearchFocusPending: false });
}
export function setOverviewPane(overviewPane: OverviewPane): void {
  setAppState({ overviewPane });
}

// ── Toasts ───────────────────────────────────────────────────────────────────
// Store-resident so addToast is a stable module function (no prop-threading;
// mutations in lib/data/ and components alike just import it).

// Severity-scaled lifetime: info/success are transient (~3s); warnings/errors
// linger so the user actually reads them, scaling with message length. An error
// that needs a decision carries an action and stays until dismissed (0 =
// sticky); a plain error dismisses itself like a warning — unsaved input is
// kept by the recovery panel, not by a toast that never leaves.
function toastDuration(message: string, kind: ToastKind, action?: ToastAction): number {
  const readMs = Math.min(12000, 3000 + message.length * 60);
  if (kind === "error" && action) return 0; // sticky — dismiss via the X button
  if (action) return Math.max(6000, readMs);
  if (kind === "warning" || kind === "error") return readMs;
  return 3000;
}

export function addToast(
  message: string,
  kind: ToastKind = "success",
  action?: ToastAction,
  /** `id`: a notice that replaces the one of the same id. `sticky`: stays until pressed or dismissed.
   *  `onDismiss`: the person closed it with ✕ (not when it expires or is replaced). */
  options?: { inDialog?: boolean; id?: string; sticky?: boolean; onDismiss?: () => void },
): void {
  const id = options?.id ?? Math.random().toString(36).slice(2);
  const duration = options?.sticky ? 0 : toastDuration(message, kind, action);
  // The same message still on screen is one notice, not a stack of repeats.
  if (!action && getAppState().toasts.some((toast) => toast.message === message && toast.kind === kind && !toast.action)) return;
  setAppState((s) => ({ toasts: [...s.toasts.filter((toast) => toast.id !== id), { id, message, kind, duration, action, onDismiss: options?.onDismiss, ...(options?.inDialog ? { inDialog: true } : {}) }] }));
}

/** A press whose answer takes a while (publishing, a large download): one notice that says it is working, then turns
 *  into the answer in place (`done` / `fail`), so the person never faces a silent screen. It shows inside an open dialog
 *  (the answer to what was just pressed there), and a failure keeps its text until read like any error toast. */
export type WorkingNotice = {
  done(message: string, action?: ToastAction): void;
  fail(message: string, action?: ToastAction): void;
  /** The answer is shown some other way (the error was already reported): take the notice away unless it already gave its answer. */
  dismiss(): void;
};

/** How long a "working" notice waits before saying there is no answer yet (a large backup takes about a minute). */
const WORKING_SLOW_MS = 90_000;

export function startWorking(message: string): WorkingNotice {
  const id = Math.random().toString(36).slice(2);
  setAppState((s) => ({ toasts: [...s.toasts, { id, message, kind: "info", duration: 0, inDialog: true, working: true }] }));
  let settled = false;
  // A request with no time limit of its own can wait forever: after a while the notice says there is no answer yet
  // (it keeps waiting; the answer still replaces it).
  const slow = setTimeout(() => {
    if (settled) return;
    setAppState((s) => ({ toasts: s.toasts.map((toast) => toast.id === id ? { ...toast, message: t("Still waiting for the server. You can keep using Onden; this ends with a result on its own.") } : toast) }));
  }, WORKING_SLOW_MS);
  const settle = (text: string, kind: ToastKind, action?: ToastAction) => {
    settled = true;
    clearTimeout(slow);
    setAppState((s) => ({
      toasts: s.toasts.map((toast) => toast.id !== id ? toast
        : { id, message: text, kind, duration: toastDuration(text, kind, action), action, inDialog: true }),
    }));
  };
  // After an answer, dismiss leaves it showing: a `finally` can call it for every way out.
  return { done: (text, action) => settle(text, "success", action), fail: (text, action) => settle(text, "error", action), dismiss: () => { if (!settled) { clearTimeout(slow); dismissToast(id); } } };
}

export function dismissToast(id: string): void {
  setAppState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

// ── Derived selectors ────────────────────────────────────────────────────────
// Moved verbatim from useOverviewMode's useMemos. memoLast keeps reference
// identity across calls with unchanged inputs, so useAppSelector subscribers
// (and React.memo children) don't see spurious new arrays.

function memoLast<Args extends unknown[], R>(fn: (...args: Args) => R): (...args: Args) => R {
  let last: { args: Args; result: R } | null = null;
  return (...args: Args) => {
    if (last && last.args.length === args.length && last.args.every((a, i) => Object.is(a, args[i]))) {
      return last.result;
    }
    last = { args, result: fn(...args) };
    return last.result;
  };
}


const tagsByIdOf = memoLast((tags: Tag[] | undefined) => tagsById(tags));

const overviewNodesOf = memoLast((nodes: ContentNode[], tags: Tag[] | undefined) =>
  nodes.filter((node) =>
    !node.hidden && !isSystemNode(node, tagsByIdOf(tags)),
  ),
);

// Search finds hidden rows too (a hidden tag, or a note hidden before only
// tags could be, D104) — the server search and the palette agree.
const searchableNodesOf = memoLast((nodes: ContentNode[], tags: Tag[] | undefined) =>
  nodes.filter((node) => !isSystemNode(node, tagsByIdOf(tags))),
);

/** One store node by id in O(1), or undefined. The only way to look a node up
 *  by id in all of the workspace's nodes; do not `nodes.find` the store array. */
export function getNode(id: string | null | undefined): ContentNode | undefined {
  return id ? nodeIndexOf(state.data.nodes).get(id) : undefined;
}

const parentIdsOf = memoLast((nodes: ContentNode[]) => new Set(nodes.map((node) => node.parent_id)));

/** Whether any store node sits under `id` (a PDF's pages, a board's cards, a
 *  note under it), in O(1). */
export function hasChildNote(id: string): boolean {
  return parentIdsOf(state.data.nodes).has(id);
}

/** Which of these notes' rows are slim (their body is not in memory: nodeNeedsBody), as one comma-joined string. */
export function useSlimNoteIds(ids: string): string {
  return useAppSelector(() => ids.split(",").filter((id) => nodeNeedsBody(getNode(id))).join(","));
}

/** Whether the app can reach the server right now (the online write paths and 「需要連線」 states read this). */
export function useOnline(): boolean {
  return useAppSelector((s) => s.online);
}

/** Offline, held for an update, or online, as the app's own connection facts and the browser together say (see connectionForRead). */
export function useConnection(): ReturnType<typeof connectionForRead> {
  return useAppSelector(connectionForRead);
}

/** The workspace's first load has come back: before that an empty list means "not read yet", not "nothing there". */
export function useBootstrapped(): boolean {
  return useAppSelector((s) => s.bootstrapped);
}

/** The person this page works as, as the server said with the workspace (bootstrap `actor_id`); null before it arrived. */
export function useMyActorId(): string | null {
  return useAppSelector((s) => s.data.actor_id ?? null);
}

/** Every node row in the workspace, for views that scan them all (e.g. “this
 *  week” summaries). Re-renders on any node change: prefer `useNode(id)` when
 *  you know the id. */
export function useAllNodes(): ContentNode[] {
  return useAppSelector((s) => s.data.nodes);
}

/** The workspace's tag rows. Re-renders when the tag list changes. */
export function useTagRows(): Bootstrap["tags"] {
  return useAppSelector((s) => s.data.tags);
}

/** The shortcuts (note_pointers) this device holds: a note also shown under another parent (lib/notePlaces). */
export function usePointers(): Bootstrap["pointers"] {
  return useAppSelector((s) => s.data.pointers);
}

/** The id of the focused note, or null. */
export function useSelectedId(): string | null {
  return useAppSelector((s) => s.selectedId);
}

/** The id of the board open now, or null with no board open. */
export function useActiveCanvasId(): string | null {
  return useAppSelector((s) => s.activeCanvas?.id ?? null);
}

// A boot also finishes when the server failed and there was no local copy.
// Only a real workspace (including an empty one) can answer that a note is gone.
function workspaceChecked(s: AppState): boolean {
  return s.bootstrapped && !!s.data.workspace.id && !s.membershipGated;
}

/** The workspace is loaded and checked and has neither a note nor a tag with this id: it was deleted, or access to it was
 *  removed, and nothing is on its way. False while that cannot be told yet (a cold boot, a gated membership). */
export function isNoteGone(id: string): boolean {
  return workspaceChecked(state) && !hasNoteOrTag(id);
}

/** The store holds a note or a tag with this id. */
function hasNoteOrTag(id: string): boolean {
  return !!getNode(id) || !!state.data.tags?.some((tag) => tag.id === id);
}

export function useHasNoteOrTag(id: string | null): boolean {
  return useAppSelector(() => id !== null && hasNoteOrTag(id));
}

/** Subscribe to the same answer Back uses, including changes to the tag
 *  catalog or membership check that leave the note rows untouched. */
export function useNoteGone(id: string | null): boolean {
  return useAppSelector(() => id !== null && isNoteGone(id));
}

/** Permission checks hide the rows. A partial list can already contain a local edit
 *  or a sync delta, but it cannot answer that a task is missing yet. */
export function useTaskSnapshot() {
  return useAppSelector((s) => ({
    all: s.membershipGated || s.accessRevoked ? undefined : s.data.tasks,
    loaded: workspaceChecked(s) && !s.accessRevoked && !s.cachedRelationsPending && !s.cachedRelationsUnreadable,
    unreadable: s.cachedRelationsUnreadable,
  }), shallowEqual);
}

/** Only the pane showing the workspace home needs its automatic sections. */
export function useHomeNoteId(paneNode?: ContentNode): string | null {
  return useAppSelector(s => {
    const home = s.data.workspace.home_node_id;
    return home && home === (paneNode ?? selectOverviewSelectedNode(s))?.id ? home : null;
  });
}

/** The task rows of the workspace (standalone tasks and checkbox lines). Re-renders when any task changes. */
export function useTaskRows(): Bootstrap["tasks"] {
  return useAppSelector((s) => s.data.tasks);
}

/** The open editor's unsaved text for `noteId` (null when the editor holds another note): re-renders as it is typed,
 *  for a pane that reads the text beside the editor (`drafts.read` is the read, this is the subscription). */
export function useOverviewDraftOf(noteId: string): string | null {
  return useAppSelector((s) => (s.selectedId === noteId ? s.overviewDraft : null));
}

/** Subscribes to one node: re-renders only when that node's row changes. */
/** The words each module recognises on a line (`workspace.line_words`, the server's; lib/lineWords reads them). */
export function useLineWords(): Workspace["line_words"] {
  return useAppSelector((s) => s.data.workspace?.line_words);
}

/** The notes' rows are up but their local copy's relations (field values among them) are not all in yet, or could not
 *  be read: a value missing from a row says nothing until then. */
export function useRelationsMissing(): boolean {
  return useAppSelector((s) => s.cachedRelationsPending || s.cachedRelationsUnreadable);
}

export function useNode(id: string | null | undefined): ContentNode | undefined {
  return useAppSelector((s) => (id ? nodeIndexOf(s.data.nodes).get(id) : undefined));
}

/** Whether `id` has at least one child note (a folder note): re-renders only when that answer changes. */
export function useHoldsNotes(id: string): boolean {
  return useAppSelector((s) => s.data.nodes.some((n) => n.parent_id === id && isNote(n)));
}

/** The id of the one note whose attribute `key` is `value` (a reserved mark, e.g. the day's class note), or null. */
export function useNoteIdMarked(key: string, value: string | null): string | null {
  return useAppSelector((s) => value === null ? null : s.data.nodes.find((n) => n.attrs?.[key] === value)?.id ?? null);
}

const selectedNodeOf = memoLast((nodes: ContentNode[], selectedId: string | null) =>
  selectedId ? nodeIndexOf(nodes).get(selectedId) ?? null : null,
);

/** The canvas list, derived from the canvas nodes (lib/canvasList, D75). The
 *  same array while no canvas row changed, so a body edit elsewhere does not
 *  re-render its subscribers. */
let lastCanvases: CanvasMeta[] = [];
const canvasesOf = memoLast((nodes: ContentNode[]) => {
  const next = canvasList(nodes);
  if (next.length === lastCanvases.length && next.every((row, i) => row === lastCanvases[i])) return lastCanvases;
  lastCanvases = next;
  return next;
});

/** Visible workspace rows, including tagged notes and existing tag/canvas
 * navigation. A tag adds capabilities; it does not move a note out of this list. */
/** The tag catalog by id (memoized): isSystemNode's lookup. */
function selectTagsById(s: AppState) {
  return tagsByIdOf(s.data.tags);
}

export function selectOverviewNodes(s: AppState): ContentNode[] {
  return overviewNodesOf(s.data.nodes, s.data.tags);
}

// "Today" for dates and the agenda is the workspace's day (lib/localDate).
setWorkspaceTimeZoneSource(() => workspaceZoneOf(getAppState().data));
setWorkspaceDayStartSource(() => getAppState().data.workspace?.day_start_hour ?? 0);

/** Every note search may return: the tree's notes plus hidden ones, never system rows. */
export function selectSearchableNodes(s: AppState): ContentNode[] {
  return searchableNodesOf(s.data.nodes, s.data.tags);
}

/** Every canvas, most recently updated first (one store: the canvas nodes). */
function selectCanvases(s: AppState): CanvasMeta[] {
  return canvasesOf(s.data.nodes);
}

/** The focused node, or null. */
export function selectSelectedNode(s: AppState): ContentNode | null {
  return selectedNodeOf(s.data.nodes, s.selectedId);
}

/** The note the list/editor shows: only the explicitly selected one. With
 * nothing open there is no selection (no first-note fallback — it highlighted
 * and scrolled the list to a note the user never opened). */
function selectOverviewSelectedNode(s: AppState): ContentNode | null {
  return selectSelectedNode(s);
}

// ── Named reads ──────────────────────────────────────────────────────────────
// Every read of the store outside this file and lib/data/ goes through one of these, so only this file knows the
// shape of AppState. Each hook returns a value the store already holds (same reference while unchanged) or a
// primitive, so it compares with Object.is and re-renders only when that one fact changes — exactly what the
// inline `useAppSelector((s) => s.x.y)` it replaced did. The `get…` twins read the same fact once, for an event
// handler or an async step that must see the value as it is now rather than as of the last render.

// Connection and gates
/** Read-membership may be stale (AppState.membershipGated): possibly-restricted content stays hidden. */
export const useMembershipGated = (): boolean => useAppSelector((s) => s.membershipGated);
export const isMembershipGated = (): boolean => state.membershipGated;
export const isOnline = (): boolean => state.online;
export const useAccessRevoked = (): AccessRefusal | null => useAppSelector((s) => s.accessRevoked);
export const useLocalCopy = (): LocalCopyState => useAppSelector((s) => s.localCopy);
export const useToastList = (): Toast[] => useAppSelector((s) => s.toasts);

// The open board
export const useActiveCanvas = (): Canvas | null => useAppSelector((s) => s.activeCanvas);
// The selection and the editor draft
export const useOverviewView = (): "edit" | "preview" => useAppSelector((s) => s.overviewView);
/** The editor draft of `noteId` while that note is the selected one; null otherwise (and while `noteId` is unknown). */
export const useDraftOf = (noteId: string | null | undefined): string | null =>
  useAppSelector((s) => (noteId && s.selectedId === noteId ? s.overviewDraft : null));

// The sidebar
export const useOverviewPane = (): OverviewPane => useAppSelector((s) => s.overviewPane);
export const useSidebarSearchText = (): string => useAppSelector((s) => s.overviewSearch);
export const useOverviewSearchOpen = (): boolean => useAppSelector((s) => s.overviewSearchOpen);
export const useOverviewSearchFocusPending = (): boolean => useAppSelector((s) => s.overviewSearchFocusPending);
export const useSidebarTagsFocusPending = (): boolean => useAppSelector((s) => s.sidebarTagsFocusPending);

// Derived lists (memoized above: the same array while the nodes and tags are the same)
export const useOverviewNodes = (): ContentNode[] => useAppSelector(selectOverviewNodes);
export const useSearchableNodes = (): ContentNode[] => useAppSelector(selectSearchableNodes);
export const useOverviewSelectedNode = (): ContentNode | null => useAppSelector(selectOverviewSelectedNode);
export const useCanvases = (): CanvasMeta[] => useAppSelector(selectCanvases);
export const useTagsById = (): ReturnType<typeof selectTagsById> => useAppSelector(selectTagsById);

/** Calls `onLeft` on every store change after which work started on the open note should be dropped: another note is
 *  selected, the workspace changed, or the note is gone or deleted. Returns the unsubscribe.
 *  A membership check is not leaving: work that hands content out waits for it (madeBetweenChecks).
 *  `paneNoteId`: the note a side-by-side page shows; the selection moving then does not end the work. */
export function watchOpenNote(onLeft: () => void, paneNoteId?: string | null): () => void {
  const startSelectedId = state.selectedId;
  const startWorkspaceId = state.data.workspace.id;
  const watched = paneNoteId === undefined ? startSelectedId : paneNoteId;
  return subscribeApp(() => {
    const live = getNode(watched);
    if ((paneNoteId === undefined && state.selectedId !== startSelectedId) || state.data.workspace.id !== startWorkspaceId || !live || !!live.deleted_at) onLeft();
  });
}

/** What `make` returns, from content no membership check interrupted, so nothing just taken back leaves the app: an
 *  attempt the gate rose during is dropped (its result or its error) and made again from the start once the check is
 *  over, so `make` reads the latest content itself. `null` when `wanted` says no after a check. Act on the result at
 *  once: the gate is down when this returns, not necessarily after another await. */
export async function madeBetweenChecks<T>(make: () => Promise<T>, wanted: () => boolean): Promise<{ made: T } | null> {
  for (;;) {
    // No await when no check is up: the first attempt reads what was there at the click.
    if (state.membershipGated) {
      await new Promise<void>((resolve) => {
        const stop = subscribeApp(() => { if (!state.membershipGated) { stop(); resolve(); } });
      });
    }
    if (!wanted()) return null;
    let checked = false;
    const stop = subscribeApp(() => { if (state.membershipGated) checked = true; });
    try {
      const made = await make();
      if (!checked) return wanted() ? { made } : null;
    } catch (error) {
      if (!checked) throw error;
    } finally { stop(); }
  }
}

// Workspace rows
export const useEdges = (): Bootstrap["edges"] => useAppSelector((s) => s.data.edges);
export const useCanvasMemberships = (): Bootstrap["canvas_memberships"] => useAppSelector((s) => s.data.canvas_memberships);
export const useNodeCount = (): number => useAppSelector((s) => s.data.nodes.length);
/** One task row by id (same reference until that task changes), or null. */
export const useTaskById = (id: string | null | undefined): Bootstrap["tasks"][number] | null =>
  useAppSelector((s) => (id ? s.data.tasks.find((row) => row.id === id) ?? null : null));
/** How many task rows belong to the note (a number, so it re-renders only when the count changes). */
export const useNoteTaskCount = (nodeId: string): number => useAppSelector((s) => s.data.tasks.filter((task) => task.node_id === nodeId).length);
/** One tag row by id, or undefined. */
export const useTagById = (id: string): Tag | undefined => useAppSelector((s) => (s.data.tags ?? []).find((tag) => tag.id === id));
export const getNodes = (): ContentNode[] => state.data.nodes;
export const getEdges = (): Bootstrap["edges"] => state.data.edges;
const NO_TAGS: Tag[] = Object.freeze([]) as unknown as Tag[];
/** The tag rows; the same frozen empty array while the workspace has none, so it is safe as a dependency. */
export const getTags = (): Tag[] => state.data.tags ?? NO_TAGS;
export const getTask = (id: string): Bootstrap["tasks"][number] | undefined => state.data.tasks.find((row) => row.id === id);
export const getBoardMembershipRows = (): Bootstrap["canvas_memberships"] => state.data.canvas_memberships;
export const hasTag = (id: string): boolean => !!state.data.tags?.some((tag) => tag.id === id);

// The workspace itself
export const useWorkspaceId = (): string => useAppSelector((s) => s.data.workspace.id);
export const getOpenWorkspaceId = (): string => state.data.workspace.id;
/** The modules switched on; undefined until the workspace has said (an older cache). */
export const useModulesSwitchedOn = (): Bootstrap["workspace"]["modules"] => useAppSelector((s) => s.data.workspace?.modules);
export const useWorkspaceModulesKnown = (): boolean => useAppSelector((s) => Array.isArray(s.data.workspace?.modules));
export const useModulesToConfirm = (): Bootstrap["workspace"]["modules_to_confirm"] => useAppSelector((s) => s.data.workspace?.modules_to_confirm);
export const getModulesToConfirm = (): Bootstrap["workspace"]["modules_to_confirm"] => state.data.workspace?.modules_to_confirm;
export const useHomeNodeId = (): Bootstrap["workspace"]["home_node_id"] => useAppSelector((s) => s.data.workspace.home_node_id);
export const getHomeNodeId = (): Bootstrap["workspace"]["home_node_id"] => state.data.workspace.home_node_id;
export const useExampleSeedEligible = (): Bootstrap["example_seed_eligible"] => useAppSelector((s) => s.data.example_seed_eligible);
export const useIsOwner = (): boolean => useAppSelector((s) => s.data.actor_is_owner === true);
export const useCanReview = (): boolean => useAppSelector((s) => s.data.can_review === true);
export const getIsOwner = (): boolean => state.data.actor_is_owner === true;

// The workspace clock (lib/workspaceClock changes it; lib/localDate reads it through the sources set above)
/** The zone the owner chose, or null when none was. */
export const useChosenTimeZone = (): string | null => useAppSelector((s) => s.data.workspace.time_zone ?? null);
/** The server's own zone, which stands in when none was chosen. */
export const useServerTimeZone = (): Bootstrap["timezone"] => useAppSelector((s) => s.data.timezone);
/** The zone "today" is computed in: the chosen one, else the server's, else undefined. */
export const useWorkspaceZone = (): string | undefined => useAppSelector((s) => workspaceZoneOf(s.data));
export const useDayStartHour = (): number => useAppSelector((s) => s.data.workspace.day_start_hour ?? 0);

export const getChosenTimeZone = (): string | null => state.data.workspace.time_zone ?? null;
export const getDayStartHour = (): number => state.data.workspace.day_start_hour ?? 0;
export const getServerTimeZone = (): Bootstrap["timezone"] => state.data.timezone;
