import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStableCallback } from "./useStableCallback";
import { navigate, stepPaneEntry } from "./useUrlLocation";
import { onPaneDelete } from "../lib/historyIntent";
import { neighborAfterDelete } from "../lib/childOrder";
import { addToast, isNoteGone, useAllNodes, useNoteGone } from "../lib/appStore";
import { dayNotes } from "../lib/data";
import { t } from "../lib/i18n";
import { CANVAS_TAB, CONTENT_TAB, activeTabKey } from "../lib/viewTabs";
import { defaultRightNote, isModClick, notePress, samePane, type PaneTarget, type Side } from "../lib/splitView";
import {
  applySavedSplit, canSplit, handOffDeletedPane, onSplitDrop, setRight, setSwappedRight, useSavedSplit, useSplit,
} from "../lib/splitViewStore";
import { isModuleScreen, viewShownAs } from "../modules";
import type { AppMode } from "./useUiMode";
import { useIsMobile } from "./useIsMobile";
import { nodeIndexOf } from "../lib/nodeIndex";
import { useModuleAddress, setModuleAddress } from "../lib/moduleAddress";
import { useGraphFocus, setGraphFocus } from "./useUrlLocation";

type Trail = { location: PaneTarget | null; back: PaneTarget[]; forward: PaneTarget[] };
const start = (location: PaneTarget | null): Trail => ({ location, back: [], forward: [] });
function visit(trail: Trail, location: PaneTarget | null): Trail {
  const previous = trail.location;
  if (previous === location || samePane(previous, location)) return trail;
  if (!previous || !location) return start(location);
  if (previous.kind === "note" && location.kind === "note" && previous.id === location.id) return { ...trail, location };
  return { location, back: [...trail.back.slice(-49), previous], forward: [] };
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
 *  operations that open, swap and close the right one. Every entry — a drop,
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
    : { kind: "page", mode, ...(mode === "graph" && focusId && { focusId }), ...(isModuleScreen(mode) && moduleAddress && { moduleAddress }) };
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
  // screen order) ends a swap too. Closing always closes the second pane B,
  // wherever it is shown: the pane whose ✕ was pressed goes, the other keeps its editor.
  const swapped = !!stored.swappedRight && !!split.right;
  // The saved order names the workspace's page, so it follows the workspace while swapped. Every render: `left` is
  // rebuilt each time and the store ignores one it already has.
  useEffect(() => { if (swapped && leftRef.current) setSwappedRight(leftRef.current); });
  const closeRight = useStableCallback(() => { setRight(null); });

  // Observe the committed pages, including moves from local links. The shell only
  // chooses a destination (openActiveNote(id)); explicit drops still name a side.
  const [pair, setPair] = useState(() => ({ left: start(left), right: start(split.right), active: "left" as Side }));
  const together = !!split.right && !!pair.right.location;
  const l = together ? visit(pair.left, left) : pair.left;
  const r = visit(pair.right, split.right);
  if (l !== pair.left || r !== pair.right) setPair(together ? { ...pair, left: l, right: r }
    : { left: start(left), right: start(split.right), active: "left" });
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
    if (mode !== "notes") openRight({ kind: "page", mode: viewShownAs(mode) });
    else if (activeRight.kind === "page") {
      const note = pair.right.back.slice().reverse().find((p) => p.kind === "note");
      if (note) openRight(note); else if (selectedId) openActiveNote(selectedId);
    }
  });
  const step = useStableCallback((direction: "back" | "forward") => {
    const trail = pair[active];
    const remaining = trail[direction].slice();
    let location = remaining.pop();
    while (location?.kind === "note" && isNoteGone(location.id)) location = remaining.pop();
    if (!location) {
      if (direction === "forward") return false;
      closeRight();
      return true;
    }
    const opposite = direction === "back" ? "forward" : "back";
    setPair({ ...pair, [active]: { location, [direction]: remaining, [opposite]: [...trail[opposite], trail.location] } });
    if (active === "right") setRight(location); else openLeft(location);
    return true;
  });
  const stepIn = (d: "back" | "forward") => { if (!stepPaneEntry(d)) navigate(() => step(d), { history: "replace" }); };
  const history = {
    goBack: useStableCallback(() => stepIn("back")), canGoBack: true,
    goForward: useStableCallback(() => stepIn("forward")), canGoForward: pair[active].forward.length > 0,
  };
  const swap = useStableCallback(() => {
    if (!split.right || !leftRef.current) return;
    // Only the workspace can mount a board. Honour the board placeholder's
    // explicit handoff until the second host can render one too.
    const target = split.right;
    if (target.kind === "note" && target.tab === CANVAS_TAB) {
      const previous = leftRef.current;
      setPair({ left: pair.right, right: pair.left, active: active === "left" ? "right" : "left" });
      navigate(() => { openLeft(target); setRight(previous); }, { history: "replace" });
      return;
    }
    setSwappedRight(swapped ? undefined : leftRef.current ?? undefined);
  });

  /** A note or page opened FROM one side lands on the other (Ctrl-click, a
   *  table row, a task's note) — except that the far side is only replaced when
   *  it shows a note; a function page never replaces itself. */
  const openBeside = useCallback((id: string, from: Side) => {
    if (from === "left" && canSplit()) openRight({ kind: "note", id, tab: CONTENT_TAB });
    else openLeft({ kind: "note", id, tab: CONTENT_TAB });
  }, [openRight, openLeft]);

  /** Ctrl+\: the current tab on the right, else the default note, or close. */
  const toggleCurrent = useCallback(async () => {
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
  }, [split.right, nodes, openRight, selectTab, closeRight]);

  useEffect(() => onPaneDelete(handOffDeletedPane), []);

  // The second pane's note was deleted elsewhere (a local delete hands off before the row goes). The last row seen is
  // kept until the pane changes, for its position only: the note can vanish well before the workspace check says it is gone.
  const rightId = split.right?.kind === "note" ? split.right.id : null;
  const gone = useNoteGone(rightId);
  const previous = useRef<{ id: string | null; row: (typeof nodes)[number] | undefined }>({ id: null, row: undefined });
  useEffect(() => {
    const prior = previous.current.id === rightId ? previous.current.row : undefined;
    previous.current = { id: rightId, row: (rightId ? nodeIndexOf(nodes).get(rightId) : undefined) ?? prior };
    if (gone && rightId) handOffDeletedPane(rightId, () => prior ? neighborAfterDelete([...nodes, prior], rightId) : null);
  }, [gone, nodes, rightId]);

  // A drop decides here, for every source.
  useEffect(() => onSplitDrop((target, side, from) => {
    const host = swapped ? side === "left" ? "right" : "left" : side;
    if (from === "right-header") { if (host === "left" && samePane(target, split.right)) swap(); return; }
    openOn(target, host);
  }), [openOn, swapped, swap, split.right]);

  return {
    active, activate, activeRight, capture, openActiveNote, openActivePage, history, swapped,
    /** Passed to useUrlSync: follows the pane whenever desktop has a right pane, even before width is measured. */
    paneStep: !phone && split.right !== null ? step : undefined,
    /** The board an action in the active pane may write to: the left's open board only while the left is active
     *  (a note made on the right must not become a card on the left's board). */
    boardOnActiveSide: <T,>(leftBoard: T | null): T | null => activeRight ? null : leftBoard,
    split, phone, left, openOn, openRight, closeRight, swap, openBeside, toggleCurrent, openLeft,
    /** A tab's menu 「在這裡看／開在右邊」 for the note on the left. */
    openTabOnRight: (noteId: string, tab: string) => openRight({ kind: "note", id: noteId, tab }),
    /** The click being handled held Ctrl/⌘, and the window has two sides. */
    modClick: () => !phone && isModClick(performance.now()),
  };
}
