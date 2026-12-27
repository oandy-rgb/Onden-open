import { useSyncExternalStore } from "react";
import { navigate } from "./historyIntent";
import { createAccountPref } from "./accountPrefStore";
import { registerModuleState } from "./moduleState";
import { isNoteGone } from "./appStore";
import { isMobileLayout } from "./mediaQuery";
import { PREFS, usePersistedFlag } from "./prefs";
import { viewOfRetiredToday } from "./retiredViews";
import {
  SPLIT_RATIO_DEFAULT, clampRatio, decodePane, encodePane, samePane,
  type PaneTarget, type Side,
} from "./splitView";

// The state of side by side: the right pane's destination and the split ratio.
// A phone has no side by side (owner, 2026-11-08): `canSplit` is the one answer, and
// every way in (drop, menu, shortcut, URL, saved pref) and the write-back ask it. Per person, per account
// (`splitPane` pref, kept per kind of screen: lib/accountPrefStore `deviceKind`) and in the URL (`right=…`) so a
// reload or a shared link comes back the same. Not data: nothing here writes
// a note. The drag controller at the bottom is the one place a drop is decided.

type Saved = { right: string | null; ratio: number };

/** A right pane named by the address or the saved pane. 「今天」 (a page until 2026-11-18) opens where `view=today` does;
 *  with neither 任務 nor 日記 on that is 筆記, which is no pane: the right side stays closed. */
function decodeRight(text: string | null | undefined): PaneTarget | null {
  if (text !== "page:today") return decodePane(text);
  const view = viewOfRetiredToday();
  return view === "notes" ? null : { kind: "page", mode: view };
}

const splitPanePref = createAccountPref<Saved>({
  serverKey: "splitPane",
  follows: "deviceKind", // a side-by-side pane exists only at desktop width; the phone has its own (empty) value
  copy: PREFS.splitPaneCopy,
  parse: (value) => {
    if (!value || typeof value !== "object") return null;
    const { right, ratio } = value as Record<string, unknown>;
    if (right !== null && typeof right !== "string") return null;
    return { right: right as string | null, ratio: typeof ratio === "number" ? clampRatio(ratio) : SPLIT_RATIO_DEFAULT };
  },
});
export const useKeepSplitPaneSynced = splitPanePref.useKeepInSync;

/** `right` is the second pane (B); the workspace is the first (A). `swappedRight` is set while the two are shown in
 *  reverse screen order: it names the workspace's page, which is then the one on the right. Only the layout changes, so
 *  each pane keeps what it has mounted. `ratio` is A's share of the width in either order. */
type State = { right: PaneTarget | null; ratio: number; swappedRight?: string };
let state: State = { right: null, ratio: SPLIT_RATIO_DEFAULT };

/** Whether this device can show two sides: not in the phone layout (same test as `useIsMobile`). */
export const canSplit = (): boolean => !isMobileLayout();
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  const wasSwapped = Boolean(state.swappedRight);
  state = { ...state, ...next };
  // Closing a swapped second pane leaves the divider where it was on screen: A's share becomes the other side's.
  // Only a pane that really was swapped: Back/forward re-applies a closed right side on every step.
  if (wasSwapped && next.right === null) state = { right: null, ratio: 1 - state.ratio };
  listeners.forEach((fn) => fn());
};
const remember = () => {
  // A phone never writes the account's pane: it must not change what the desktop shows.
  if (!canSplit() || !splitPanePref.bound()) return;
  // The saved pane is what is on the screen's right and the left's share, so a new session comes back in the same order.
  const { swappedRight, right, ratio } = state;
  splitPanePref.store.save(swappedRight ? { right: swappedRight, ratio: 1 - ratio }
    : { right: right ? encodePane(right) : null, ratio });
};

/** 「跟著游標」: the slides tab beside the note's own text shows the page the caret is in. On unless turned off; a habit of
 *  this browser (the pane pref is synced by the server, whose shape for it has no room for more). */
export const useFollowCaret = () => usePersistedFlag(PREFS.splitFollowCaret, true);

export const getSplit = (): State => state;
export const subscribeSplit = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const useSplit = (): State => useSyncExternalStore(subscribeSplit, getSplit, getSplit);

export function setRight(target: PaneTarget | null): void {
  if (target && !canSplit()) return;
  if (samePane(target, state.right)) return;
  restore = "none";
  // With one pane there is no order left to reverse.
  set(target ? { right: target } : { right: null, ...(state.swappedRight && { swappedRight: undefined }) });
  remember();
}
/** Show the two panes in reverse screen order: `left` is the workspace's page. Without it, back in order. */
export function setSwappedRight(left?: PaneTarget): void {
  if (!state.right || !canSplit()) return;
  const swappedRight = left && encodePane(left);
  if (swappedRight === state.swappedRight) return;
  restore = "none";
  set({ swappedRight });
  remember();
}
/** A note shown in the second pane is being deleted: move to its neighbour before the optimistic drop. The returned
 *  undo puts the tab back after a refusal, but only while this exact handoff is still showing. */
export function handOffDeletedPane(id: string, neighbor: () => string | null): (() => void) | undefined {
  const original = state.right;
  if (!canSplit() || original?.kind !== "note" || original.id !== id) return;
  const next = neighbor();
  const target: PaneTarget | null = next ? { kind: "note", id: next, tab: "content" } : null;
  navigate(() => setRight(target), { history: "replace" });
  return () => {
    if (state.right === target && canSplit()) navigate(() => setRight(original), { history: "replace" });
  };
}
export function setRatio(ratio: number): void { restore = "none"; set({ ratio: clampRatio(ratio) }); }
export function commitRatio(): void { remember(); }

/** The URL (`right=`) says what the right pane shows — on load and on
 *  Back/forward. Absent: closed. Not saved: the address bar is only following.
 *  The address names the panes in screen order (base = left, `right=` = right) and the
 *  caller puts the base into the workspace pane, so applying it also ends a swap. */
export function applyUrlRight(value: string | PaneTarget | null, initial = false): void {
  // A phone shows only the left note: `right=` is ignored there, and never written.
  if (!canSplit()) return;
  const named = typeof value === "string" ? decodeRight(value) : value;
  // The same rule as the left side's address (useUrlSync): Back or Forward onto a note that is gone closes the pane.
  // The address the app opened on is left to useSplitView, which says why it closes it.
  const right = !initial && named?.kind === "note" && isNoteGone(named.id) ? null : named;
  if (initial) restore = right ? "ratio" : "both";
  if (!samePane(right, state.right) || state.swappedRight) set({ right, swappedRight: undefined });
}
/** What the account's saved pane may still set: an address that names a pane wins over the saved destination (not the
 *  saved width), and anything done on this page wins over both. */
let restore: "both" | "ratio" | "none" = "both";
/** The account's saved pane, once, when it has loaded. */
export function applySavedSplit(saved: Saved | null): void {
  if (!saved || !canSplit() || restore === "none") return;
  if (restore === "ratio") { set({ ratio: clampRatio(saved.ratio) }); return; }
  set({ right: decodeRight(saved.right), ratio: clampRatio(saved.ratio) });
  // The retired 今天 pane is saved over with where it opened, so that it is not read (and resolved) again at every start.
  if (saved.right === "page:today") remember();
}
export const useSavedSplit = splitPanePref.useValue;

registerModuleState({
  name: "splitView", scope: "ui",
  clear: () => {
    state = { right: null, ratio: SPLIT_RATIO_DEFAULT };
    restore = "both";
    drag = null;
    dropHandler = null;
    listeners.forEach((fn) => fn());
    tell();
  },
});

/** `&right=…` for the URL writer, "" when closed. */
export function rightSearch(right: PaneTarget | null): string {
  return right ? `&right=${encodeURIComponent(encodePane(right))}` : "";
}

// ── Dragging into a side ────────────────────────────────────────────────────
// Sidebar notes and navigation open on the right. A tab opens opposite its
// page. Dragging a page name there swaps both panes. Esc cancels the gesture.

type DropSource = "tab" | "note" | "function" | "left-header" | "right-header" | "menu";
type Drag = { destination: Side; target: PaneTarget; from: Exclude<DropSource, "menu">; side: Side | null };
let drag: Drag | null = null;
let dropHandler: ((target: PaneTarget, side: Side, from: DropSource) => void) | null = null;
const dragListeners = new Set<() => void>();
const tell = () => dragListeners.forEach((fn) => fn());
export const useSplitDrag = (): { destination: Side; target: PaneTarget; side: Side | null; from: Drag["from"] } | null =>
  useSyncExternalStore((fn) => { dragListeners.add(fn); return () => { dragListeners.delete(fn); }; }, () => drag, () => drag);

/** A menu entry (「開在右邊」) asks for the same thing a drop does. */
export function requestSplitOpen(target: PaneTarget, side: Side): void { if (canSplit()) dropHandler?.(target, side, "menu"); }

/** The workspace says what a drop does (it knows the left pane). */
export function onSplitDrop(handler: typeof dropHandler): () => void {
  dropHandler = handler;
  return () => { if (dropHandler === handler) dropHandler = null; };
}

let landingElement: HTMLDivElement | null = null;
export const splitDrag = {
  landing(element: HTMLDivElement | null): void { landingElement = element; },
  begin(target: PaneTarget, from: Drag["from"], destination: Side = from === "right-header" ? "left" : "right"): void {
    if (!canSplit()) return;
    drag = { target, from, destination, side: null };
    tell();
  },
  /** The pointer is at `x`. Only the opposite side accepts a page or tab. */
  move(x: number): void {
    if (!drag) return;
    // Measure again on release: the divider may have moved since dragover.
    const box = landingElement?.getBoundingClientRect();
    const landing = box && x >= box.left && x < box.right ? drag.destination : null;
    if (landing !== drag.side) { drag = { ...drag, side: landing }; tell(); }
  },
  /** Released at `x`: true when it was a drop on a landing (the source then
   *  skips its own drop handling). */
  drop(x: number): boolean {
    if (!drag) return false;
    splitDrag.move(x);
    const done = drag;
    splitDrag.cancel();
    if (!done.side) return false;
    dropHandler?.(done.target, done.side, done.from);
    return true;
  },
  /** Esc, or the source gave up. Returns whether anything was being dragged. */
  cancel(): boolean {
    if (!drag) return false;
    drag = null;
    tell();
    return true;
  },
  active: () => drag !== null,
};

/** While something is dragged: follow the pointer for the sources that drag with HTML5
 *  (view tab, top-bar function, pane header) — they report it through dragover/drop on the
 *  window. The sidebar's pointer drag calls splitDrag itself. Returns the stop function. */
export function followDragPointer(): () => void {
  const over = (event: DragEvent) => { splitDrag.move(event.clientX); if (splitDrag.active()) event.preventDefault(); };
  const drop = (event: DragEvent) => { if (splitDrag.drop(event.clientX)) event.preventDefault(); };
  window.addEventListener("dragover", over);
  window.addEventListener("drop", drop);
  return () => { window.removeEventListener("dragover", over); window.removeEventListener("drop", drop); };
}
