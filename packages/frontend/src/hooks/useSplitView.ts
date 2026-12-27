import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStableCallback } from "./useStableCallback";
import { functionPageTarget, navigate, setGraphFocus, stepPaneEntry, useGraphFocus } from "./useUrlLocation";
import { onPaneDelete } from "../lib/historyIntent";
import { neighborAfterDelete } from "../lib/childOrder";
import { addToast, isNoteGone, setOverviewView, setSelectedId, useAllNodes, useHasNoteOrTag, useNoteGone } from "../lib/appStore";
import { dayNotes, useLeaveMissingNote } from "../lib/data";
import { t } from "../lib/i18n";
import { CONTENT_TAB, activeTabKey } from "../lib/viewTabs";
import { defaultRightNote, isModClick, notePress, samePane, type PaneTarget, type Side } from "../lib/splitView";
import {
  applySavedSplit, canSplit, handOffDeletedPane, onSplitDrop, setRight, setSwappedRight, useSavedSplit, useSplit,
} from "../lib/splitViewStore";
import { isModuleScreen, viewShownAs } from "../modules";
import type { AppMode } from "./useUiMode";
import { useIsMobile } from "./useIsMobile";
import { nodeIndexOf } from "../lib/nodeIndex";
import { useModuleAddress, setModuleAddress } from "../lib/moduleAddress";

import type { ReadingPlace } from "./usePageScrollRestore";
type Visit = { location: PaneTarget; place: ReadingPlace };
type Trail = { location: PaneTarget | null; place: ReadingPlace; back: Visit[]; forward: Visit[] };
const start = (location: PaneTarget | null): Trail => ({ location, place: {}, back: [], forward: [] });
function visit(trail: Trail, location: PaneTarget | null): Trail {
  const previous = trail.location;
  if (previous === location || samePane(previous, location)) return trail;
  if (!previous || !location) return start(location);
  if (previous.kind === "note" && location.kind === "note" && previous.id === location.id) return { ...trail, location };
  return { ...start(location), back: [...trail.back.slice(-49), { location: previous, place: trail.place }] };
}

type Args = {
  mode: AppMode;
  setMode: (mode: AppMode) => void;
  selectedId: string | null;
  notesView: string;
  viewTab: string | null;
  openNote: (id: string, opts?: { content?: boolean }) => void;
  selectTab: (key: string) => void;
  openModuleScreen: (view: string) => void;
  openTab?: (id: string, tab: string) => void;
};

/** Side by side, for the workspace: what the left pane shows, and the
 *  operations that open, swap and close pages. Every entry — a drop,
 *  a tab's menu, the shortcut, a Ctrl-click — ends in these, so the rules
 *  (two sides, no pair that would overwrite or repeat) live once. */
export function useSplitView({ mode, setMode, selectedId, notesView, viewTab, openNote, selectTab, openModuleScreen, openTab }: Args) {
  const stored = useSplit();
  const phone = useIsMobile();
  // A window narrowed to a phone mid-session keeps the stored pane (it is back when widened) but shows none.
  const split = useMemo(() => (phone && stored.right ? { ...stored, right: null } : stored), [stored, phone]);
  const nodes = useAllNodes();
  const saved = useSavedSplit();

  // What the left pane shows. A note's tab is its view key (content, canvas, a saved view).
  const focusId = useGraphFocus();
  const moduleAddress = useModuleAddress();
  const left: PaneTarget | null = mode === "notes"
    ? (selectedId ? { kind: "note", id: selectedId, tab: activeTabKey({ lens: notesView, viewTab }) } : null)
    : functionPageTarget(mode, selectedId, focusId, moduleAddress);
  const leftRef = useRef(left); leftRef.current = left;

  // The URL may already name the pane (App seeds it before this runs); the account's saved pane, once its preference
  // has loaded, then only supplies the width (splitViewStore).
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !saved.settled || phone) return;
    restored.current = true;
    applySavedSplit(saved.value);
  }, [saved.settled, saved.value, phone]);

  useEffect(() => {
    const press = (event: PointerEvent) => notePress(event, performance.now());
    window.addEventListener("pointerdown", press, true);
    return () => window.removeEventListener("pointerdown", press, true);
  }, []);

  const openLeft = useCallback((target: PaneTarget) => {
    if (target.kind === "page") {
      if (target.mode === "graph") setSelectedId(target.nodeId ?? null);
      setGraphFocus(target.focusId ?? null);
      setModuleAddress(target.moduleAddress ?? null);
      if (isModuleScreen(target.mode)) openModuleScreen(target.mode); else setMode(target.mode);
      return;
    }
    if (openTab) { openTab(target.id, target.tab); return; }
    openNote(target.id);
    selectTab(target.tab);
  }, [openModuleScreen, setMode, openNote, selectTab, openTab]);

  const openRight = useCallback((target: PaneTarget): boolean => {
    if (!canSplit()) return false;
    setRight(target);
    return true;
  }, []);

  /** Open `target` on `side`: the right side is the pane, the left is where a click goes. */
  const openOn = useCallback((target: PaneTarget, side: Side) => {
    if (side === "left") { openLeft(target); return; }
    openRight(target);
  }, [openLeft, openRight]);

  // The existing left/right trails belong to the two mounted hosts A/B. Only
  // screen coordinates, explicit destinations and the address use visual order.
  // The order is the store's, so applying an address (which names the panes in
  // screen order) ends a swap too.
  const swapped = !!stored.swappedRight && !!split.right;
  // The saved order names the workspace's page, so it follows the workspace while swapped. Every render: `left` is
  // rebuilt each time and the store ignores one it already has.
  useEffect(() => { if (swapped && leftRef.current) setSwappedRight(leftRef.current); });
  const closeRight = useStableCallback(() => { setRight(null); });

  // Observe the committed pages, including moves from local links. The shell only
  // chooses a destination (openActiveNote(id)); explicit drops still name a side.
  // `moved` counts the pages that moved from B into the workspace (closeActive). Such a page stays a page of its own
  // afterwards: its trail and reading place keep working without a second pane.
  const [pair, setPair] = useState(() => ({ left: start(left), right: start(split.right), active: "left" as Side, moved: 0 }));
  const kept = !phone && pair.moved > 0;
  const together = pair.moved > 0 || (!!split.right && !!pair.right.location);
  const l = together ? visit(pair.left, left) : pair.left;
  const r = visit(pair.right, split.right);
  if (l !== pair.left || r !== pair.right) setPair(together ? { ...pair, left: l, right: r }
    : { left: start(left), right: start(split.right), active: "left", moved: 0 });
  const active = pair.active;
  const activate = useStableCallback((side: Side) => {
    if (split.right && side !== active) setPair({ ...pair, active: side });
  });
  const capture = useStableCallback(({ target }: { target: EventTarget }) => {
    if (!(target instanceof Element) || target.closest(".app-topbar,.obsidian-sidebar,.overview-activity,[data-pane-swap],[role=dialog],[role=menu]")) return;
    const side = target.closest("[data-split-side]")?.getAttribute("data-split-side");
    if (side === "left" || side === "right") activate(side);
  });
  const activeRight = active === "right" ? split.right : null;
  const openActiveNote = useStableCallback((id: string) => {
    if (activeRight) openRight({ kind: "note", id, tab: CONTENT_TAB }); else openNote(id);
  });
  const openActivePage = useStableCallback((mode: string) => {
    if (!activeRight) { setMode(mode); return; }
    if (mode !== "notes") {
      const nodeId = activeRight.kind === "note" ? activeRight.id : activeRight.nodeId ?? null;
      openRight(functionPageTarget(viewShownAs(mode), nodeId, null, null));
    } else if (activeRight.kind === "page") {
      const note = pair.right.back.slice().reverse().find((p) => p.location.kind === "note")?.location;
      if (note) openRight(note); else if (selectedId) openActiveNote(selectedId);
    }
  });
  const step = useStableCallback((direction: "back" | "forward") => {
    const trail = pair[active];
    if (trail.place.stepDetail?.(direction)) return true;
    const remaining = trail[direction].slice();
    let destination = remaining.pop();
    while (destination?.location.kind === "note" && isNoteGone(destination.location.id)) destination = remaining.pop();
    if (!destination || !trail.location) {
      // With no second pane left to close, the address has the step.
      if (direction === "forward" || !split.right) return false;
      closeRight();
      return true;
    }
    const opposite = direction === "back" ? "forward" : "back";
    const { location } = destination;
    const current = { location: trail.location, place: trail.place };
    setPair({ ...pair, [active]: { ...destination, [direction]: remaining, [opposite]: [...trail[opposite], current] } });
    if (active === "right") setRight(location); else openLeft(location);
    return true;
  });
  const goBack = useStableCallback(() => { if (!stepPaneEntry("back")) navigate(() => step("back"), { history: "replace" }); });
  const goForward = useStableCallback(() => { if (!stepPaneEntry("forward")) navigate(() => step("forward"), { history: "replace" }); });
  /** ✕: close the page in use; the other one stays as it was, wherever either is shown. */
  const closeActive = useStableCallback(() => {
    const target = split.right;
    if (!target || active === "right") { closeRight(); return; }
    // The page to keep is the second pane's. The workspace takes it over, with its trail and reading place (which
    // the second pane fills in as it unmounts, before the workspace's page mounts from them).
    navigate(() => {
      setPair({ left: { ...pair.right, location: target }, right: start(null), active: "left", moved: pair.moved + 1 });
      if (pair.right.place.mode) setOverviewView(pair.right.place.mode);
      openLeft(target);
      setRight(null);
    }, { history: "replace" });
  });
  const history = { goBack, canGoBack: true, goForward, canGoForward: pair[active].forward.length > 0 };
  const swap = useStableCallback(() => {
    if (!split.right || !leftRef.current) return;
    setSwappedRight(swapped ? undefined : leftRef.current);
  });

  // Resolve the gesture before asynchronous link lookup or creation. The target
  // may finish after another click or after the window narrows to one page.
  function linkDestination(from: Side, here?: (id: string) => void) {
    const across = canSplit() && isModClick(performance.now());
    if (!across && here) return here;
    const toRight = (from === "left") === across;
    return (id: string) => {
      const target = { kind: "note", id, tab: CONTENT_TAB } as const;
      if (!toRight || !openRight(target)) openLeft(target);
    };
  }

  /** Ctrl+\: the current tab on the right, else the default note, or close. */
  const toggleCurrent = useStableCallback(async () => {
    if (!canSplit()) return;
    if (split.right) { closeRight(); return; }
    const now = leftRef.current;
    if (now?.kind === "note" && now.tab !== CONTENT_TAB) {
      // Whiteboard or a saved view: it goes right and the text takes its place on the left
      // (the left changes first, so the pair is never the same view twice).
      selectTab(CONTENT_TAB);
      setRight(now);
      return;
    }
    const leftNoteId = now?.kind === "note" ? now.id : null;
    const target = defaultRightNote(nodes, leftNoteId, null)
      ?? defaultRightNote(nodes, leftNoteId, await dayNotes.openToday({ create: false }).then((r) => r?.node.id ?? null, () => null));
    if (target) openRight(target);
    else addToast(t("Write a note first, then open it beside."), "info");
  });

  useEffect(() => onPaneDelete(handOffDeletedPane), []);

  // The second pane's note was deleted elsewhere (a local delete hands off before the row goes). The last row seen is
  // kept until the pane changes, for its position only: the note can vanish well before the workspace check says it is gone.
  const rightId = split.right?.kind === "note" ? split.right.id : null;
  const gone = useNoteGone(rightId);
  const present = useHasNoteOrTag(rightId);
  const previous = useRef<{ id: string | null; row: (typeof nodes)[number] | undefined; shown: boolean }>({ id: null, row: undefined, shown: false });
  const shownBefore = previous.current.id === rightId && previous.current.shown;
  useEffect(() => {
    const same = previous.current.id === rightId;
    const prior = same ? previous.current.row : undefined;
    const row = rightId ? nodeIndexOf(nodes).get(rightId) : undefined;
    const shown = (same && previous.current.shown) || present;
    previous.current = { id: rightId, row: row ?? prior, shown };
    if (gone && rightId && shown) handOffDeletedPane(rightId, () => prior ? neighborAfterDelete([...nodes, prior], rightId) : null);
  }, [gone, nodes, present, rightId]);

  // A side whose address (or saved pane) names a note this workspace does not have gives its place to the list, which
  // says why (lib/data/missingNote). The left side in any of its tabs; the right one only for a note it never showed.
  const missingRight = gone && !shownBefore ? rightId : null;
  useLeaveMissingNote(missingRight,
    () => navigate(() => setRight(null), { history: "replace" }),
    () => { if (split.right) setRight(split.right); });
  const leftGone = useNoteGone(mode === "notes" ? selectedId : null);
  const missingLeft = leftGone ? selectedId : null;
  useLeaveMissingNote(missingLeft,
    () => navigate(() => {
      // A board (or saved view) of no note is not the list.
      if (notesView !== "editor" || viewTab) selectTab(CONTENT_TAB);
      setSelectedId(null);
    }, { history: "replace" }),
    () => { if (missingLeft) setSelectedId(missingLeft); });

  // A drop decides here, for every source.
  useEffect(() => onSplitDrop((target, side, from) => {
    const host = swapped ? side === "left" ? "right" : "left" : side;
    if (from === "left-header" || from === "right-header") {
      if (samePane(target, host === "left" ? split.right : leftRef.current)) swap();
      return;
    }
    openOn(target, host);
  }), [openOn, swapped, swap, split.right]);

  return {
    /** The workspace page's reading place; null while it is an ordinary single page. A new `placeKey` mounts that page
     *  afresh from the place. */
    placeA: split.right || kept ? pair.left.place : null, placeKey: pair.moved, kept,
    placeB: pair.right.place,
    /** The page ✕ closes. */
    activePage: activeRight ?? left,
    active, activate, activeRight, capture, openActiveNote, openActivePage, history, swapped,
    /** Passed to useUrlSync: follows the pane whenever desktop has a right pane, even before width is measured. */
    paneStep: !phone && (split.right !== null || kept) ? step : undefined,
    /** The board an action in the active pane may write to: the left's open board only while the left is active
     *  (a note made on the right must not become a card on the left's board). */
    boardOnActiveSide: <T,>(leftBoard: T | null): T | null => activeRight ? null : leftBoard,
    split, phone, left, openOn, openRight, closeActive, swap, linkDestination, toggleCurrent, openLeft,
    /** A tab's menu 「在這裡看／開在右邊」 for the note on the left. */
    openTabOnRight: (noteId: string, tab: string) => openRight({ kind: "note", id: noteId, tab }),
  };
}
