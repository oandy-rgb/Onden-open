// URL-backed top-level location for BuilderApp (surface S2a/A).
//
// The app is an Astro `client:only` React island with no router, so the
// location — which place + which focused node + which per-node lens — lived
// only in React state and was lost on reload / unshareable / not back-able.
//
// Kept in the URL's SEARCH params (`?view=&node=&lens=`) via the History API.
// Because the island never server-renders, we read window.location synchronously
// (no hydration mismatch). No URL-hash channels remain (the old TagsMode
// `#tag-view=<id>` handoff is now a lifted BuilderApp prop).
//
//   view  — the place: "notes" (the node home) | tasks | website | timeline
//           | graph | tags (the capability overview). "timeline" is no longer a
//           lens-strip Place (the per-node History lens covers it), but stays a
//           valid view so `?view=timeline` deep links + the mobile nav slot keep
//           resolving to the merged TimelineLens (see BuilderApp secondaryLens).
//   node  — the focused node id
//   lens  — the per-node lens within the node home: editor | canvas | timeline
//           (History) | table (surface A). Persisted so a reload keeps the chosen
//           lens (a hard requirement from the per-node-lens UX research — losing
//           it destroyed trust elsewhere).
//   tab   — in the editor lens, the saved view the page's tab row is on (a view
//           id); absent = 「內容」. The whiteboard tab is lens=canvas.
//
// Navigation semantics — Back is "the page I was on before":
// a page is a place the user feels they went to; each gets one history entry.
//
//   | action                                                        | history |
//   | ------------------------------------------------------------- | ------- |
//   | switch place (view)                                           | push    |
//   | open another note, from any entry (sidebar, list, search,     | push    |
//   |   palette, relations, day notes, tasks, inbox) or a tag page  |         |
//   | follow a link (link trail, openTrailEntry)                    | push    |
//   | open a detail screen from a list (useHistoryEntry: a reader   | push    |
//   |   article, a phone settings level)                            |         |
//   | a new note opened right after creating it                     | push    |
//   | switch tab / lens inside one note (content, whiteboard, view) | replace |
//   | filter, sort, scroll, expand, side panels                     | replace |
//   | previous / next article inside an open detail screen          | replace |
//   | card selection on a whiteboard, selection cleared             | replace |
//   | the address named a card, and its whiteboard has loaded: it   | replace |
//   |   now names the board (what is selected did not change)       |         |
//   | automatic moves (boot canonicalization, landing note, delete  | replace |
//   |   → neighbour, reload) — `navigate(go, { history: "replace" })`|         |
//   | the same address again                                        | nothing |
//
// Back and Forward also return the page to where it was scrolled when that entry was left (owner decision
// 2026-11-18; lib/pageScrollRestore): the position belongs to the entry, whose id is in `state.ondenEntry`
// (a new one for each push, kept by each replace), so the same note visited twice has two positions. A page opened
// any other way, and a reload, starts at the top; a target the opening asks for (a line, a found word, a caret
// handoff) wins over a remembered position. Memory of this session only.
//
// `navigate(go, { history })` is the one place a caller states the intent when the
// default (above) is wrong. Nothing else calls history.pushState / replaceState
// (lib/pageUrl only strips one-shot query parameters, never adds an entry).
//
// The default screen: on a phone, when the app was entered with no in-app page
// behind it (cold start, share, notification) the first entry is the notes list
// (the bottom bar's first slot) and the page entered goes on top of it, so Back
// goes page → list → out of the app. Desktop adds no such entry: the browser's
// own previous page is already behind it. `canGoBackInApp` / `goBackInApp` give
// the phone's ‹ the same answer as the Back key.
//
// The phone's bottom bar is a set of stacks (Android) with 「tap again = its top」 (iOS):
//   • the notes list is a page of its own (`?view=notes` with no `node`), so Back and Forward
//     land on the list or on a note and always agree with what is shown;
//   • each tab remembers where it was left (`lastLocationOf`); tapping it from another tab
//     returns there, tapping it while on it goes to its top (`reopenDestination`);
//   • inside a tab, Back is the previous page. Only a page that a tap on a bottom tab made (marked
//     TAB_STATE) is a new stack: Back from it goes to the default screen, the notes list, and from
//     there out of the app, the same rule as the default screen above (the first entry). A note opened
//     from the tasks page, a day or the graph belongs to that page's stack: Back returns to it.
//
import { useEffect, useReducer, useRef, useSyncExternalStore } from "react";
import { provideHistoryEntries } from "./useEscapeKey";
import type { AppMode, CoreMode } from "./useUiMode";
import { isModuleScreen, isReadingSection, viewShownAs } from "../modules";
import type { NodeLens } from "../lib/nodeLens";
import { markHistoryStep } from "../lib/pageScrollRestore";
import { markHistoryArrival, navigate, takeHistoryIntent, type HistoryIntent } from "../lib/historyIntent";
import { getSelectedId, isNoteGone } from "../lib/appStore";
import { viewOfRetiredToday } from "../lib/retiredViews";
import { PREFS, setPref } from "../lib/prefs";
import { activeTabKey, locationOfTab } from "../lib/viewTabs";
import type { PaneTarget } from "../lib/splitView";
import { applyUrlRight, rightSearch } from "../lib/splitViewStore";
import { getModuleAddress, setModuleAddress, useModuleAddress } from "../lib/moduleAddress";

export type AppView = AppMode;

// ── The link trail's history entries ─────────────────────────────────────
// useWorkspaceFocus owns the trail (which notes a link was followed from);
// this file owns the browser history. Each trail step has one history entry,
// marked in its state: `openTrailEntry` adds it just before a link is
// followed (a copy of the current location, which the state → URL sync below
// then rewrites to the note arrived at), so Back from there lands on the note
// the link was followed from.
//
// The mark is a serial that grows with each trail entry, so a popstate can tell
// from the entries alone which way it went (arrived below the entry it left =
// Back, above = Forward) instead of guessing from the note it landed on; an
// unrelated popstate (the settings dialog's own history.back()) leaves the
// serial where it was and is no trail step.
//
// A Back from a bottom tab's page jumps to the default screen over the entries in between (toDefault below),
// so the trail's steps there are no longer behind the page shown: the owner is told ("left") and drops them.
export type TrailPopStep = "back" | "forward" | "left";
/** The depths of the entry left and the entry arrived at: one step can pass several entries. */
export interface TrailPopDepths { from: number; to: number }
const TRAIL_STATE = "ondenTrail";
let trailSerial = 0;
// The serial of the entry the app is on (0 = not a trail entry).
let trailHere = 0;
// A trail entry was just opened by a link follow and the location has not been
// written to it yet: a view change in that same follow rewrites it instead of
// pushing a second entry, so one follow = one history step.
let trailFresh = false;
// The entry ahead of this one belongs to the trail (set after stepping back
// through it), so 「下一頁」 may use the browser's Forward.
let trailAhead = false;
// How deep the entry the app is on is (DEPTH_STATE below), to tell Back from Forward in a popstate.
let hereDepth = 0;
let hereOverlay = false;
let paneAhead = 0;
let rightOnlyPushes = 0;
/** Keep keyboard and browser traversal on the same entries. With no carrier
 * (e.g. a fresh deep link) the caller steps the pane in place. */
export function stepPaneEntry(direction: "back" | "forward", count = 1): boolean {
  if (!urlSyncs || (direction === "back" ? !hereDepth : !paneAhead)) return false;
  window.history.go(direction === "back" ? -Math.min(hereDepth, count) : 1);
  return true;
}
// ...and whether that entry is one a bottom-tab tap made.
let hereTab = false;
// A bottom tab was just tapped: the next push is the start of its stack. Lapses like a navigate intent.
let pendingTab = false;
// Back from a tab's first page was sent to the default screen; its popstate is on the way.
let toDefault = false;
let tabTimer: ReturnType<typeof setTimeout> | undefined;
// Trail entries are made and used only while useUrlSync listens for the popstate.
let urlSyncs = 0;

// ── Every history entry carries how deep it is inside the app ────────────
// 0 = the first entry (the default screen); each push adds one. A reload keeps the
// entry's state, so "was this session already seeded" survives it.
const DEPTH_STATE = "ondenDepth";
// Which entry this is: unique, kept by replaceState, new for every pushState. The depth cannot say it (Back, then a push,
// makes a new entry at the depth of the one it replaced in the forward direction), and what is remembered per entry
// (lib/pageScrollRestore: where it was scrolled) must not pass to another.
const ENTRY_STATE = "ondenEntry";
const sessionTag = Date.now().toString(36); // a reload starts the counter again: the tag keeps the ids apart from the entries it left
let entryCount = 0;
const newEntryId = (): string => `${sessionTag}.${++entryCount}`;
function entryOf(state: unknown): string | null {
  const id = (state as Record<string, unknown> | null)?.[ENTRY_STATE];
  return typeof id === "string" ? id : null;
}
/** The history entry the app is on (null where the state carries none: a test, an address rewritten from outside). */
export const currentEntryId = (): string | null => (typeof window === "undefined" ? null : entryOf(window.history.state));
// Marks every overlay entry (pushOverlayEntry): a detail screen that tapping its own tab again closes.
const OVERLAY_STATE = "ondenOverlay";
// The markers of every overlay that is open on an entry, oldest first.
const OVERLAYS_STATE = "ondenOverlays";
function overlaysOf(state: unknown): string[] {
  const list = (state as Record<string, unknown> | null)?.[OVERLAYS_STATE];
  return Array.isArray(list) ? list.filter((m): m is string => typeof m === "string") : [];
}
// Marks the entry a tap on a bottom tab made (the start of that tab's stack).
const TAB_STATE = "ondenTab";
// The tab ("content", "canvas" or a view id) the entry's note page showed. An address has no way to say 「內容」, so without this
// a reload would show the tab remembered for the note instead of the one this entry was showing. An entry without it (a pasted
// link, a new window) keeps the rule of a link without a tab: the remembered tab.
const SHOWN_TAB_STATE = "ondenShownTab";

function shownTabOf(state: unknown): string | null {
  const tab = (state as Record<string, unknown> | null)?.[SHOWN_TAB_STATE];
  return typeof tab === "string" && tab.length > 0 ? tab : null;
}

function depthOf(state: unknown): number | null {
  const d = (state as Record<string, unknown> | null)?.[DEPTH_STATE];
  return typeof d === "number" ? d : null;
}

// A surface that closed by itself takes its own entry off (leaveOverlayEntry), and history.back() lands a task or more
// later: a page or surface opened meanwhile (a menu item that opens a panel or another page) would be the entry it takes off.
// So the step back waits for the end of the task, and an entry pushed before then takes the closed surface's place instead;
// a history write made while the step back is under way waits for its popstate, which is then nobody's Back (no listener
// hears it: the page shown is the one just written).
// Surfaces that close in the same task (the phone's settings list and its open section, both closed by one tap) are
// collected: the step back takes every entry of theirs on top of the history at once, so none is left behind as a Back
// that does nothing.
const leavingMarkers = new Set<string>();
let leaveScheduled = false;
let stepBackUnderWay = false;
const afterStepBack: (() => void)[] = [];

/** How many entries on top of the history belong to surfaces closing in this task. The shown entry's overlay list names
 *  one marker per entry of the run of overlay entries under it (newest last), so the leaving tail of that list is the
 *  count; it starts only when the shown entry's own marker is leaving. */
function leavingEntriesShown(): number {
  const state = window.history.state as Record<string, unknown> | null;
  const open = overlaysOf(state);
  const own = open[open.length - 1];
  if (own === undefined || !(own in (state ?? {})) || !leavingMarkers.has(own)) return 0;
  let count = 0;
  for (let i = open.length - 1; i >= 0 && leavingMarkers.has(open[i]!); i--) count++;
  return count;
}

function writeHistory(write: () => void): void {
  if (stepBackUnderWay) afterStepBack.push(write);
  else write();
}

if (typeof window !== "undefined") {
  // Capture: it runs before useUrlSync's listener and the surfaces' (all on window, in the bubble phase).
  window.addEventListener("popstate", (event) => {
    if (!stepBackUnderWay) return;
    stepBackUnderWay = false;
    if (afterStepBack.length === 0) return;
    event.stopImmediatePropagation();
    for (const write of afterStepBack.splice(0)) write();
  }, { capture: true });
}

/** Take the entry of a surface that closed by itself (not through Back) off the history, at the end of this task. Only while
 *  it is on top of the page shown: a move made since is the page now, and Back must not undo it; a surface still open over
 *  it keeps both entries. */
function leaveOverlayEntry(marker: string): void {
  if (!overlayEntryShown(marker)) return;
  leavingMarkers.add(marker);
  if (leaveScheduled) return;
  leaveScheduled = true;
  const href = window.location.href;
  setTimeout(() => {
    leaveScheduled = false;
    const count = leavingEntriesShown(); // 0 when a new entry took their place
    leavingMarkers.clear();
    if (count === 0 || window.location.href !== href) return;
    stepBackUnderWay = true;
    window.history.go(-count);
  }, 0);
}

function syncEntryState(s = window.history.state): void {
  hereDepth = depthOf(s) ?? 0;
  hereTab = TAB_STATE in (s ?? {});
  hereOverlay = overlayEntryShown(OVERLAY_STATE);
  paneAhead = 0;
  rightOnlyPushes = 0;
  trailHere = serialOf(s);
}

/** The only pushState of the app: a new page on top of this one. */
function pushEntry(url: string, extra: Record<string, unknown> | (() => Record<string, unknown>) = {}, rightOnly = false): void {
  writeHistory(() => {
    const state = window.history.state as Record<string, unknown> | null;
    const fields = typeof extra === "function" ? extra() : extra;
    // The entry of a surface that closed by itself in this task is still shown: the new page takes its place.
    const replacing = leavingEntriesShown() > 0;
    if (replacing) leavingMarkers.clear();
    const trail = state?.[TRAIL_STATE];
    const shown = shownTabOf(state);
    hereDepth = (depthOf(state) ?? 0) + (replacing ? 0 : 1);
    hereTab = TAB_STATE in fields;
    hereOverlay = OVERLAY_STATE in fields;
    paneAhead = 0;
    rightOnlyPushes = rightOnly && !replacing ? rightOnlyPushes + 1 : 0;
    const next = {
      ...(typeof trail === "number" ? { [TRAIL_STATE]: trail } : {}),
      // The same address in a new entry (an overlay, a link follow) shows the same tab until the next location write says otherwise.
      ...(shown !== null ? { [SHOWN_TAB_STATE]: shown } : {}),
      ...fields,
      [DEPTH_STATE]: hereDepth,
      [ENTRY_STATE]: newEntryId(),
    };
    if (replacing) window.history.replaceState(next, "", url);
    else window.history.pushState(next, "", url);
  });
}

/** A new page at the same address: what the page shows changes without its address changing (a reader's linked page
 *  over an article), so Back returns to what was there before. */
export function pushPageEntry(extra: Record<string, unknown> = {}): void {
  pushEntry(window.location.href, extra);
}

/** What a page wrote into the entry that is shown (a field of `pushPageEntry`, or `writeEntryField`). It stays with
 *  the entry through Back, Forward and a reload, so the entry itself can say what its page shows. */
export function readEntryField<T>(key: string): T | undefined {
  return (window.history.state as Record<string, T> | null)?.[key];
}

/** Change what the shown entry says, without a new entry. */
export function writeEntryField(key: string, value: unknown): void {
  writeHistory(() => window.history.replaceState({ ...(window.history.state as Record<string, unknown> | null), [key]: value }, "", window.location.href));
}

/** There is an in-app page behind this one (so ‹ / Back stays in the app). */
export function canGoBackInApp(): boolean {
  return (depthOf(window.history.state) ?? 0) > 0;
}

/** The phone's ‹: the previous page when there is one, else `toDefault` (go to the default screen in place). */
export function goBackInApp(toDefault: () => void): void {
  return canGoBackInApp() ? window.history.back() : toDefault();
}

// ── Stating the history intent ────────────────────────────────────────────
// The state → URL sync below decides push or replace from what changed; a caller
// whose move is automatic (or, for a landing, deliberate) says so here. The intent
// is for the next location write only, and lapses on its own if none follows.
export { navigate, type HistoryIntent };

/** Push or replace for one location write (the table at the top of this file). */
export function historyKindFor(c: {
  /** A link follow just opened this write's entry (openTrailEntry). */
  fresh: boolean;
  intent: HistoryIntent | null;
  viewChanged: boolean;
  nodeChanged: boolean;
  /** The note now shown (false = selection cleared). */
  hasNode: boolean;
  /** The address named what is selected, and that is still selected: only the page it lies on became known. */
  pageFound: boolean;
}): HistoryIntent {
  if (c.fresh) return "replace";
  if (c.intent) return c.intent;
  if (c.pageFound && !c.viewChanged) return "replace";
  if (c.viewChanged) return "push";
  if (c.nodeChanged && c.hasNode) return "push";
  return "replace";
}

/** Listen for the browser's Back / Forward (the one popstate listener outside useUrlSync); returns the stop. */
export const onHistoryPop = (listener: () => void): (() => void) => {
  window.addEventListener("popstate", listener);
  return () => window.removeEventListener("popstate", listener);
};

/** Push a history entry for a full-screen overlay (same address, `marker` in its state) so the phone's
 *  Back gesture closes the overlay instead of leaving the page. Pair it with `popOverlayEntry`. */
export function pushOverlayEntry(marker: string): void {
  // An overlay opened over another one (a menu over a sheet) keeps that one: both are still open on its entry.
  // Read when the entry is written (pushEntry may wait), without a surface that just closed.
  pushEntry(window.location.href, () => {
    const open = overlaysOf(window.history.state).filter((m) => m !== marker && !leavingMarkers.has(m));
    return { [marker]: 2, [OVERLAY_STATE]: true, [OVERLAYS_STATE]: [...open, marker] };
  });
}

/** The overlay made with `marker` belongs to the entry that is shown (alone, or under one opened over it). */
export const overlayEntryShown = (marker: string): boolean =>
  marker in (window.history.state ?? {}) || overlaysOf(window.history.state).includes(marker);

/** A page that was reloaded keeps its history entry, whose overlay (a sheet) did not survive: take
 *  the marker off the entry that is shown, so Back from a screen opened later does not mistake it for its own. */
export function dropStaleOverlayMarker(marker: string): void {
  if (!overlayEntryShown(marker)) return;
  const { [marker]: _gone, [OVERLAY_STATE]: _overlay, [OVERLAYS_STATE]: _open, ...rest } = window.history.state as Record<string, unknown>;
  const stillOpen = overlaysOf(window.history.state).filter((m) => m !== marker);
  hereOverlay = stillOpen.length > 0;
  window.history.replaceState(stillOpen.length > 0 ? { ...rest, [OVERLAY_STATE]: true, [OVERLAYS_STATE]: stillOpen } : rest, "", window.location.href);
}

/** Take the overlay's entry back off the history (the overlay closed by itself, not through Back). */
export function popOverlayEntry(): void {
  window.history.back();
}

// Back in a browser with no close request closes surfaces through these entries (hooks/useEscapeKey).
provideHistoryEntries({ push: pushOverlayEntry, shown: overlayEntryShown, leave: leaveOverlayEntry, onPop: onHistoryPop });

/** Open the history entry of a link follow; call before the location changes. Returns the depth of the entry left
 *  (null = no history to use). */
export function openTrailEntry(): number | null {
  if (typeof window === "undefined" || urlSyncs === 0) return null;
  trailSerial = Math.max(trailSerial, trailHere) + 1;
  trailHere = trailSerial;
  // An entry that is closing is replaced, not left behind (pushEntry), so the page left is one below the new one.
  const left = hereDepth - (leavingEntriesShown() > 0 ? 1 : 0);
  pushEntry(window.location.href, { [TRAIL_STATE]: trailHere });
  trailAhead = false;
  trailFresh = true;
  return left;
}

function serialOf(state: unknown): number {
  const mark = (state as Record<string, unknown> | null)?.[TRAIL_STATE];
  return typeof mark === "number" ? mark : 0;
}

/** Which trail step a popstate to `arrived` is, judged by the entries alone. */
function trailDirection(arrived: unknown): "back" | "forward" | null {
  const to = serialOf(arrived);
  if (trailHere > to) return "back";
  if (to > trailHere) return "forward";
  return null;
}

/** Take a trail step through the browser history when its entry is there; the
 *  popstate then reaches `onTrailPop` (useUrlSync). False = no entry: the
 *  caller steps the trail in state alone. */
export function stepTrailInHistory(direction: "back" | "forward"): boolean {
  if (typeof window === "undefined" || urlSyncs === 0) return false;
  if (direction === "back") {
    if (serialOf(window.history.state) === 0) return false;
    window.history.back();
    return true;
  }
  if (!trailAhead) return false;
  window.history.forward();
  return true;
}

// ── The phone's bottom-bar tabs ───────────────────────────────────────────
// A tab (a nav destination) is the page `view` belongs to; the reading hub is one tab over
// its sections. A tab's top is its view with nothing opened inside it (for 筆記: the list).
let stacksOn = false; // a phone is listening (useUrlSync); a desktop has no bottom bar
let applyLocation: ((search: string) => void) | null = null;
const lastLocations = new Map<string, string>();

/** A phone's bottom bar is in use (its tabs are stacks). */
export const phoneStacks = (): boolean => stacksOn;

/** How the app's own first move (the launch setting's note) enters the history: on a phone it goes above the
 *  default screen (the notes list stays the bottom); elsewhere it takes the first entry's place. */
export const landingHistory = (resume: boolean): HistoryIntent => (resume || stacksOn ? "push" : "replace");

/** Whether a tab is at its top: a destination declares it (CorePage.top); the default is "always". */
export type TabTop = (loc: AppLocation, graphFocus: string | null) => boolean;

/** The tab (nav destination id) a view belongs to. */
export function destinationOfView(view: string): string {
  return isReadingSection(view) ? "reading" : view;
}

/** Test seam: forget where the tabs were left. */
export const forgetLastLocations = (): void => lastLocations.clear();

/** A bottom-bar tab was tapped (phone only). `current` = it is the tab on screen: go to its top (close the
 *  detail screen, or what `atTop` says is opened inside it); else return to where it was left. False = nothing to
 *  do here (no remembered place, or already there): the caller opens the tab as it always did, and the page
 *  that makes is still the start of the tab's stack. */
export function reopenDestination(destination: string, current: boolean, atTop?: TabTop): boolean {
  if (!stacksOn || !applyLocation) return false;
  pendingTab = true;
  clearTimeout(tabTimer);
  tabTimer = setTimeout(() => { pendingTab = false; }, 500);
  const here = parseLocation(window.location.search, { view: "notes", nodeId: null, lens: "editor" });
  let target: string | undefined;
  if (current) {
    pendingTab = false;
    if (overlayEntryShown(OVERLAY_STATE)) { window.history.back(); return true; } // the detail screen's own entry
    if (atTop?.(here, getGraphFocus()) ?? true) return true;
    target = locationToSearch({ view: here.view, nodeId: null, lens: "editor" });
  } else {
    target = lastLocations.get(destination);
    if (!target || target === locationToSearch(here, getGraphFocus())) return false;
  }
  const apply = applyLocation;
  navigate(() => apply(target), { history: "push" });
  return true;
}

const CORE_VIEWS: readonly CoreMode[] = ["notes", "tasks", "timeline", "graph"];
// Valid URL lens ids. editor/canvas are live strip tabs (canvas is gated
// per-node, but its lens id is always a valid deep link).
// local-graph left NODE_LENSES — its this-note half lives in the inspector and
// the everything-graph is a Place — and `timeline` is no lens any more (a
// note's history is its time slider), so both deep links are aliased to editor
// in parseLocation below. Validate against the full union.
const LENSES: readonly NodeLens[] = ["editor", "canvas", "local-graph"];

function isView(v: string | null): v is AppView {
  return v != null && ((CORE_VIEWS as readonly string[]).includes(v) || isModuleScreen(v));
}
function isLens(v: string | null): v is NodeLens {
  return v != null && (LENSES as readonly string[]).includes(v);
}

export interface AppLocation {
  view: AppView;
  focusId?: string;
  moduleAddress?: string;
  nodeId: string | null;
  lens: NodeLens;
  /** The open saved-view tab (a view id), in the editor lens; null/absent = 「內容」. */
  viewTab?: string | null;
  /** `lens` and `viewTab` come from the history entry's own record of the tab it showed, not from an address that cannot say 「內容」
   *  (readLocation): the note opens on it, not on the remembered tab. */
  tabShownByEntry?: boolean;
}

/** Parse a `?view=&node=&lens=` search string into a location, falling back per-field. */
export function parseLocation(search: string, fallback: AppLocation): AppLocation {
  const p = new URLSearchParams(search);
  const view = p.get("view");
  const node = p.get("node");
  const lens = p.get("lens");
  const tab = p.get("tab");
  const parsedLens: NodeLens = lens === "local-graph" || lens === "table" || lens === "timeline" ? "editor" : isLens(lens) ? lens : fallback.lens;
  return {
    // "tags" is no view (the sidebar lists tags): an old ?view=tags link
    // falls back like any unknown view.
    // "timeline" is no longer a lens-strip Place but remains a valid view, so
    // `?view=timeline` deep links keep resolving (the merged TimelineLens at
    // all-scope) rather than 404-ing back to the fallback.
    // A page another page hosts while that one is on (?view=daily: the 任務 page's 日記 panel) opens there.
    view: view === "today" ? viewOfRetiredToday() : isView(view) ? viewShownAs(view) as AppView : fallback.view,
    nodeId: node && node.length > 0 ? node : null,
    ...(view === "graph" && p.get("focus") ? { focusId: p.get("focus")! } : {}),
    ...(view && isModuleScreen(view) && p.get("m") ? { moduleAddress: p.get("m")! } : {}),
    // canvas is a live lens again (gated per-node, but always a valid deep
    // link). Only local-graph is aliased to editor — its this-note half moved
    // to the inspector and the everything-graph is a Place. Old links land on
    // the editor of the same node. So do old ?lens=table links: the table
    // lens became the children section of the note's page (its view tabs).
    lens: parsedLens,
    // A saved view's tab is the editor lens showing that view.
    ...(tab && tab.length > 0 && parsedLens === "editor" ? { viewTab: tab } : {}),
  };
}

/** Serialize a location to a canonical `?view=…[&node=…][&lens=…]` search string.
 *  lens is only carried in the node home ("notes") — places have no per-node lens. */
export function locationToSearch(loc: AppLocation, focusId: string | null = loc.focusId ?? null, moduleAddress: string | null = loc.moduleAddress ?? null): string {
  const p = new URLSearchParams();
  p.set("view", loc.view);
  if (loc.nodeId) p.set("node", loc.nodeId);
  if (loc.view === "notes") p.set("lens", loc.lens);
  if (loc.view === "notes" && loc.lens === "editor" && loc.viewTab) p.set("tab", loc.viewTab);
  // The graph page can centre on one note (`focus`, the graph focus below).
  if (loc.view === "graph" && focusId) p.set("focus", focusId);
  // A module page's own place (lib/moduleAddress): the review page's group.
  if (moduleAddress && isModuleScreen(loc.view)) p.set("m", moduleAddress);
  return `?${p.toString()}`;
}

/** The address used by pane history, dragging and the swapped URL.
 * Only a graph owns a selection. Its local centre is independent of that selection. */
export function functionPageTarget(mode: AppView, nodeId: string | null, focusId: string | null, moduleAddress: string | null): PaneTarget {
  return {
    kind: "page", mode,
    ...(mode === "graph" && nodeId && { nodeId }),
    ...(mode === "graph" && focusId && { focusId }),
    ...(isModuleScreen(mode) && moduleAddress && { moduleAddress }),
  };
}

/** Deep places use the same address as the main page. Preferences keep only the short destination. */
export function readRightFromUrl(): PaneTarget | string | null {
  const value = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("right");
  if (!value?.startsWith("view=")) return value;
  const params = new URLSearchParams(value);
  if (!isView(params.get("view")) || params.has("right")) return null;
  const loc = parseLocation(value, { view: "notes", nodeId: null, lens: "editor" });
  if (loc.view === "notes") return loc.nodeId ? { kind: "note", id: loc.nodeId, tab: activeTabKey({ lens: loc.lens, viewTab: loc.viewTab ?? null }) } : null;
  return { kind: "page", mode: loc.view, ...(loc.nodeId && { nodeId: loc.nodeId }),
    ...(loc.focusId && { focusId: loc.focusId }), ...(loc.moduleAddress && { moduleAddress: loc.moduleAddress }) };
}

function paneSearch(right: PaneTarget | null): string {
  if (right?.kind !== "page" || !(right.focusId || right.moduleAddress || right.nodeId) || !isView(right.mode)) return rightSearch(right);
  const inner = locationToSearch({ view: right.mode, nodeId: right.nodeId ?? null, lens: "editor", focusId: right.focusId, moduleAddress: right.moduleAddress });
  return `&right=${encodeURIComponent(inner.slice(1))}`;
}

/** The full address of a note, for a link that leaves the app (an excerpt's source). */
export function noteAddress(id: string): string {
  return `${window.location.origin}/${locationToSearch({ view: "notes", nodeId: id, lens: "editor" })}`;
}

/** Read the current location from `window.location` (client-only). */
export function readLocation(fallback: AppLocation): AppLocation {
  if (typeof window === "undefined") return fallback;
  const loc = parseLocation(window.location.search, fallback);
  const shown = shownTabOf(window.history.state);
  if (shown === null || loc.view !== "notes" || loc.nodeId === null) return loc;
  return { ...loc, ...locationOfTab(shown), tabShownByEntry: true };
}

// ── The graph page's focus ───────────────────────────────────────────────
// The note the graph page (`?view=graph&focus=<noteId>`) is centred on, or null
// for the whole workspace. The main page's focus is written here and read back on Back/forward by
// useUrlSync's one popstate listener: this file is the only owner of the history.

const focusListeners = new Set<() => void>();

/** The focus in a search string: only the graph view carries one. */
function focusFromSearch(search: string): string | null {
  const p = new URLSearchParams(search);
  const id = p.get("focus");
  return p.get("view") === "graph" && id ? id : null;
}

let graphFocus: string | null = typeof window === "undefined" ? null : focusFromSearch(window.location.search);

const getGraphFocus = () => graphFocus;

// The module page's own place (lib/moduleAddress) as the app was opened.
if (typeof window !== "undefined") setModuleAddress(new URLSearchParams(window.location.search).get("m"));

/** Set the focus before switching to the graph view; useUrlSync then writes it into the URL. */
export function setGraphFocus(id: string | null): void {
  if (id === graphFocus) return;
  graphFocus = id;
  for (const l of focusListeners) l();
}

/** Re-centre while already on the graph page: a new history entry, so Back returns to the previous centre. */
export function recenterGraph(id: string): void {
  if (id === getGraphFocus()) return;
  // Only useUrlSync knows whether the graph is the outer page or inside right=.
  navigate(() => setGraphFocus(id), { history: "push" });
}

export function useGraphFocus(): string | null {
  return useSyncExternalStore(
    (l) => { focusListeners.add(l); return () => { focusListeners.delete(l); }; },
    getGraphFocus,
    () => null,
  );
}

/**
 * Two-way sync between the URL and the existing {mode, selectedId, notesView}
 * state. No init here — callers seed their state from readLocation() (see
 * BuilderApp), so first render already matches the URL and we never clobber it.
 */
export function useUrlSync(
  view: AppView,
  nodeId: string | null,
  lens: NodeLens,
  setView: (v: AppView) => void,
  setNodeId: (id: string | null) => void,
  setLens: (l: NodeLens) => void,
  viewTab: string | null = null,
  setViewTab: (tab: string | null) => void = () => {},
  /** Back / forward crossed a trail entry: true when the link trail took the
   *  step (it restores the note itself, so the state is not set from the URL).
   *  "left" = the history jumped to the default screen past the trail's entries; the answer is ignored. */
  onTrailPop: (step: TrailPopStep, destination: AppLocation, depths: TrailPopDepths) => boolean = () => false,
  /** The side-by-side pane (`right=`, lib/splitViewStore): written after the location, read back on Back/forward. */
  right: PaneTarget | null = null,
  /** A phone: with no in-app page behind the first one, put the default screen (the notes list) under it. */
  seedDefaultScreen = false,
  onPanePop?: (direction: "back" | "forward") => boolean,
  swapped = false,
): void {
  // A step inside a detail may leave both outer locations unchanged even
  // though the browser just landed on an older address of the other pane.
  const [paneStep, syncPaneAddress] = useReducer((n: number) => n + 1, 0);
  const lastOrder = useRef(swapped);
  const panePop = useRef(onPanePop);
  panePop.current = onPanePop;
  const lastRight = useRef(right);
  const moduleAddress = useModuleAddress();
  // An inspector may set the next centre before switching to the graph.
  const center = useGraphFocus();
  const focus = view === "graph" ? center : null;
  const trailPop = useRef(onTrailPop);
  trailPop.current = onTrailPop;
  const lastView = useRef<AppView>(view);
  const lastNode = useRef<string | null>(nodeId);
  const lastAddress = useRef(moduleAddress);
  const seedRef = useRef(seedDefaultScreen);
  seedRef.current = seedDefaultScreen;

  // Back/forward (and any external history change) → state.
  useEffect(() => {
    if (typeof window === "undefined") return;
    // Show the location a search string names (the popstate below, and a tab tapped: reopenDestination).
    function showSearch(search: string) {
      const loc = parseLocation(search, { view, nodeId, lens, viewTab });
      // The page's note was deleted (or access to it removed) since: its place is the list, not a pane that loads for good.
      const gone = loc.nodeId !== null && isNoteGone(loc.nodeId);
      const shownNode = gone ? null : loc.nodeId;
      if (gone) {
        // The entry itself shows the list from now on (the state → URL write below does not run when the list is already shown).
        const p = new URLSearchParams(search);
        p.delete("node"); p.delete("tab"); p.set("lens", "editor");
        window.history.replaceState(window.history.state, "", `?${p.toString()}${window.location.hash}`);
      }
      setGraphFocus(focusFromSearch(search));
      setModuleAddress(new URLSearchParams(search).get("m"));
      applyUrlRight(readRightFromUrl());
      markHistoryArrival(shownNode);
      setView(loc.view);
      setNodeId(shownNode);
      setLens(gone ? "editor" : loc.lens);
      setViewTab(gone ? null : loc.viewTab ?? null);
    }
    function onPop() {
      const s = window.history.state;
      const arrivedDepth = depthOf(s) ?? 0;
      const previousOverlay = hereOverlay;
      hereOverlay = overlayEntryShown(OVERLAY_STATE);
      if (panePop.current && arrivedDepth !== hereDepth && !previousOverlay && !hereOverlay) {
        const direction = arrivedDepth < hereDepth ? "back" : "forward";
        if (panePop.current(direction)) {
          const delta = hereDepth - arrivedDepth;
          paneAhead = Math.max(0, paneAhead + delta);
          rightOnlyPushes = delta > 0 ? Math.max(0, rightOnlyPushes - delta) : 0;
          hereDepth = arrivedDepth;
          trailHere = serialOf(s);
          trailFresh = trailAhead = false;
          // The carrier may have been written by the other pane. Never replay it over that pane.
          navigate(() => {}, { history: "replace" });
          syncPaneAddress();
          return;
        }
      }
      const arrived = parseLocation(window.location.search, { view, nodeId, lens, viewTab });
      // Back onto a page whose note is gone: the page before that one, when there is one (a Forward cannot tell where the
      // entries end, and the first entry has nothing behind it: those show the list in its place, in showSearch).
      // Nothing is changed here, so the next popstate is judged against the entry the app is still on.
      if (arrived.nodeId !== null && isNoteGone(arrived.nodeId) && arrivedDepth > 0 && arrivedDepth < hereDepth) {
        window.history.back();
        return;
      }
      if (arrived.nodeId !== null && isNoteGone(arrived.nodeId)) arrived.nodeId = null;
      // Back from a page a bottom tab made lands in the tab before it; the default screen (the first
      // entry, the notes list) is where a phone goes instead, and from there out of the app.
      if (stacksOn && hereTab && arrivedDepth > 0 && arrivedDepth < hereDepth
        && destinationOfView(arrived.view) !== destinationOfView(lastView.current)) {
        toDefault = true;
        window.history.go(-arrivedDepth);
        return;
      }
      const landedOnDefault = toDefault;
      toDefault = false;
      const step = trailDirection(s);
      const depths = { from: hereDepth, to: arrivedDepth };
      syncEntryState(s);
      markHistoryStep("entry");
      trailFresh = false;
      if (landedOnDefault) trailPop.current("left", arrived, depths);
      if (!landedOnDefault && step && trailPop.current(step, arrived, depths)) {
        trailAhead = true; // the entry just left, or the one beyond, is the trail's
        // The trail restores the note and its tab; the side-by-side pane is the entry's own, so it is read from the address
        // here (else the state → URL write below finds the old pane and pushes it as a new page).
        applyUrlRight(readRightFromUrl());
        lastView.current = "notes";
        lastNode.current = arrived.nodeId;
        return;
      }
      trailAhead = false;
      lastView.current = arrived.view;
      lastNode.current = arrived.nodeId;
      showSearch(window.location.search);
    }
    window.addEventListener("popstate", onPop);
    urlSyncs += 1;
    applyLocation = showSearch;
    seedFirstEntry(seedDefaultScreen, view === "notes" && !nodeId && right === null);
    syncEntryState();
    trailSerial = Math.max(trailSerial, trailHere);
    return () => {
      urlSyncs -= 1;
      window.removeEventListener("popstate", onPop);
      if (urlSyncs === 0) { stacksOn = false; applyLocation = null; }
    };
    // setters are stable; view/nodeId/lens only seed the popstate fallback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A window turned into a desktop (or a phone) mid-session changes what the bottom bar's taps do.
  useEffect(() => { stacksOn = seedDefaultScreen; }, [seedDefaultScreen]);

  // State → URL. Whether a location becomes a new history entry or rewrites the
  // current one is historyKindFor's call (the table at the top of this file).
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (view !== "graph") setGraphFocus(null);
    // A module page's address is its own: another page does not get it. One set together with the switch
    // (a target, Back/forward, a pane swap) differs from the last page's and stays.
    if (!isModuleScreen(view) || (view !== lastView.current && getModuleAddress() === lastAddress.current)) setModuleAddress(null);
    lastAddress.current = getModuleAddress();
    const reordered = lastOrder.current !== swapped;
    lastOrder.current = swapped;
    const first = swapped && right ? right : null;
    const second: PaneTarget | null = !first ? right : view === "notes" && nodeId
      ? { kind: "note", id: nodeId, tab: activeTabKey({ lens, viewTab }) }
      : functionPageTarget(view, nodeId, getGraphFocus(), getModuleAddress());
    const base = first?.kind === "note" ? locationToSearch({ view: "notes", nodeId: first.id, ...locationOfTab(first.tab) })
      : first?.kind === "page" ? locationToSearch({ view: first.mode, nodeId: first.nodeId ?? null, lens: "editor", focusId: first.focusId, moduleAddress: first.moduleAddress })
      : locationToSearch({ view, nodeId, lens, viewTab }, focus, isModuleScreen(view) ? getModuleAddress() : null);
    const search = base + paneSearch(second);
    // D5 "where I left off": every location is also the last location. A
    // per-account mirror of the canonical search string — the resume
    // landing parses it with the same parseLocation as a deep link.
    setPref(PREFS.lastLocation, base);
    // After a swap the address belongs to the other host. A later phone
    // layout must not reopen that address under this host's bottom tab.
    const primaryView = first ? first.kind === "note" ? "notes" : first.mode : view;
    lastLocations.set(destinationOfView(primaryView), base);
    const fresh = trailFresh;
    trailFresh = false;
    const intent = takeHistoryIntent();
    const tabTap = pendingTab;
    pendingTab = false;
    const before = lastRight.current;
    lastRight.current = right;
    const viewChanged = view !== lastView.current;
    const nodeChanged = nodeId !== lastNode.current;
    const leftChanged = viewChanged || nodeChanged;
    if (leftChanged) rightOnlyPushes = 0;
    const rightMove = !!panePop.current && !!right && before !== right && !(before?.kind === "note" && right.kind === "note" && before.id === right.id);
    const kind = historyKindFor({
      fresh, intent: reordered ? "replace" : intent,
      viewChanged: viewChanged || rightMove,
      nodeChanged,
      hasNode: nodeId !== null,
      pageFound: nodeChanged && lastNode.current !== null && lastNode.current === getSelectedId(),
    });
    lastNode.current = nodeId;
    // The tab this page shows, kept in the entry itself (SHOWN_TAB_STATE); a page that is no note's has none.
    const shownTab = first ? first.kind === "note" ? first.tab : null : view === "notes" && nodeId !== null ? activeTabKey({ lens, viewTab }) : null;
    const entry = (): Record<string, unknown> => {
      const { [SHOWN_TAB_STATE]: _was, ...rest } = (window.history.state ?? {}) as Record<string, unknown>;
      return shownTab === null ? rest : { ...rest, [SHOWN_TAB_STATE]: shownTab };
    };
    const url = search + window.location.hash;
    const replaceHere = () => window.history.replaceState(entry(), "", url);
    if (search === window.location.search) {
      if (shownTab !== shownTabOf(window.history.state)) writeHistory(replaceHere);
      lastView.current = view;
      return;
    }
    if (kind === "push") {
      pushEntry(url, { ...(tabTap ? { [TAB_STATE]: true } : {}), ...(shownTab !== null ? { [SHOWN_TAB_STATE]: shownTab } : {}) }, !leftChanged && rightMove);
    } else if (before && !right && !leftChanged && rightOnlyPushes > 0 && !stepBackUnderWay) {
      const drop = rightOnlyPushes;
      rightOnlyPushes = 0;
      stepBackUnderWay = true;
      afterStepBack.push(() => { syncEntryState(); replaceHere(); });
      window.history.go(-drop);
    } else {
      writeHistory(replaceHere); // keeps a trail entry's mark
    }
    trailAhead = false;
    lastView.current = view;
  }, [view, nodeId, lens, viewTab, right, moduleAddress, focus, swapped, paneStep]);
}

/** The first entry of this session of the app. A phone with nothing in-app behind the page it was
 *  entered on gets the default screen (the notes list) as that first entry, the page on top of it. */
function seedFirstEntry(seedDefaultScreen: boolean, onDefault: boolean): void {
  if (depthOf(window.history.state) !== null) { // reload / restored: already seeded
    // ...possibly by a build that wrote no entry id.
    if (entryOf(window.history.state) === null) window.history.replaceState({ ...window.history.state, [ENTRY_STATE]: newEntryId() }, "", window.location.href);
    return;
  }
  const here = window.location.href;
  const keep = window.history.state;
  if (!seedDefaultScreen || onDefault) {
    window.history.replaceState({ ...keep, [DEPTH_STATE]: 0, [ENTRY_STATE]: newEntryId() }, "", here);
    return;
  }
  window.history.replaceState({ [DEPTH_STATE]: 0, [ENTRY_STATE]: newEntryId() }, "", locationToSearch({ view: "notes", nodeId: null, lens: "editor" }));
  window.history.pushState({ ...keep, [DEPTH_STATE]: 1, [ENTRY_STATE]: newEntryId() }, "", here); // the sync below then writes it in canonical form
}
