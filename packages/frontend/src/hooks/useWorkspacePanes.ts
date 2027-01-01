import { useEffect, useState } from "react";
import { useSelectedId } from "../lib/appStore";
import { onNoteAiAsked } from "../lib/notePhoneAi";
import { PREFS, usePersistedChoice, usePersistedFlag } from "../lib/prefs";
import { useShownPageColumns } from "../lib/pageColumns";
import { fitSplit, onPaneCollapseRequest, PANE_LIMITS, usePaneWidthState, type PaneSide } from "../lib/paneWidths";
import { pageLayout } from "./shellNavigation";
import { useStableCallback } from "./useStableCallback";
import { isMobileLayout } from "./useIsMobile";
import type { AppMode } from "./useUiMode";

/** Below this width (a tablet held upright) the sidebar plus an open inspector
 *  leave the editor about 400px — too narrow to write or draw in. */
const THREE_PANE_MIN_WIDTH = 1000;
const openInspectorByDefault = () =>
  isMobileLayout() || typeof window === "undefined" || window.innerWidth >= THREE_PANE_MIN_WIDTH;

/**
 * The supporting panes around the open view: the notes list (sidebar), the
 * inspector (open, collapsed) and focus mode (both sides at once), all
 * persisted per device. On a note's whiteboard tab (`boardTab`) and in 並排 (`sideBySide`:
 * a function or the same note's text on the right) the inspector starts folded and only that
 * place's own choice opens it again; the stored choice
 * is not touched, so the content tab comes back as the person left it. The top bar's two-cell switch drives sidebar and
 * inspector separately; focus mode stays on its chord and the palette. While the page in use has columns of
 * its own (lib/pageColumns), the two toggles work on those and neither stored choice is touched.
 */
export function useWorkspacePanes(mode: AppMode, { boardTab = false, sideBySide = false, split }: { boardTab?: boolean; sideBySide?: boolean; split?: { width: number; ratio: number; activeRight?: "note" | "empty" } } = {}) {
  const selectedId = useSelectedId();
  const page = useShownPageColumns();
  const [storedCollapsed, setInspectorCollapsed] = usePersistedFlag(PREFS.inspectorCollapsed, false);
  // S1: presence is USER-controlled (persisted), not mode-gated — the supporting
  // pane no longer vanishes when you're in notes/overview. Default OPEN: the
  // supporting pane is visible until the user hides it — except where it would
  // squeeze the editor (an upright tablet); there it starts closed, one tap
  // opens it, and the choice is remembered like any other.
  const [storedOpen, setStoredOpen] = usePersistedFlag(PREFS.inspectorOpen, openInspectorByDefault());
  // The whiteboard tab's or 並排's own choice (not stored); leaving forgets it.
  const fullPage = pageLayout(mode) === "full";
  const ownPlace = boardTab || sideBySide || (!!split && fullPage);
  const [ownOpen, setOwnOpen] = useState<boolean | null>(null);
  useEffect(() => { if (!ownPlace) setOwnOpen(null); }, [ownPlace]);
  const setInspectorOpen = useStableCallback((open: boolean) => (ownPlace ? setOwnOpen(open) : setStoredOpen(open)));
  // The top bar's info button closes and opens it at every width; a wide
  // window only starts it open.
  const wantsInfo = ownPlace ? ownOpen ?? false : storedOpen;
  const inspectorCollapsed = storedCollapsed;
  // Focus / distraction-free writing mode — hides the left rail + inspector +
  // chrome and narrows the prose column to a serif "clean page". Persisted,
  // default OFF (the 3-pane layout is the norm).
  const [focusMode, setFocusMode] = usePersistedFlag(PREFS.focusMode, false);
  const [storedClosed, setStoredClosed] = usePersistedFlag(PREFS.sidebarCollapsed, false);
  const [splitClosed, setSplitClosed] = useState(true);
  const splitting = !!split;
  // Leaving side by side forgets this visit's list choice; adjusted while rendering so the closed list never paints open.
  const [wasSplitting, setWasSplitting] = useState(splitting);
  if (wasSplitting !== splitting) {
    setWasSplitting(splitting);
    if (!splitting) setSplitClosed(true);
  }
  const listClosed = splitting ? splitClosed : storedClosed;
  const setSidebarCollapsed = splitting ? setSplitClosed : setStoredClosed;

  // Outside the notes home the inspector belongs to what was picked on THIS
  // page (a graph node, a task's note): a note left selected on another page
  // is not shown beside an unrelated view.
  const [selectedInMode, setSelectedInMode] = useState(mode);
  useEffect(() => { setSelectedInMode(mode); }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps -- record the page a selection was made on
  // The shared inspector follows the active note, even when A has no sidebar
  // or selection. An empty B must not borrow a previous selection from A.
  const showsSelection = mode === "notes" || selectedInMode === mode;
  const hasInspectorTarget = split?.activeRight
    ? split.activeRight === "note"
    : !fullPage && showsSelection && !!selectedId;
  const { stored, viewport, desktop, policy } = usePaneWidthState();
  // Budget the requested pair, never the fitted/visible pair: folding one side
  // must not immediately create enough room to bring it back.
  const sidebarWidth = stored.sidebar ?? PANE_LIMITS.sidebar.fallback;
  const inspectorWidth = stored.inspector ?? PANE_LIMITS.inspector.fallback;
  const center = viewport - sidebarWidth - inspectorWidth;
  const single = desktop && (policy === "single" || (policy === "auto" && center < 720));
  const [last, setLast] = usePersistedChoice<PaneSide>(PREFS.lastPane, ["sidebar", "inspector"], "inspector");
  const competing = single && !listClosed && wantsInfo && !inspectorCollapsed && (split ? hasInspectorTarget : showsSelection) && !fullPage;
  const sidebarWanted = !listClosed && !(competing && last === "inspector");
  const inspectorWanted = wantsInfo && !(competing && last === "sidebar");
  const focused = mode === "notes" && focusMode;
  const fit = split && fitSplit(split.width, split.ratio, !fullPage && !focused && sidebarWanted ? sidebarWidth : 0,
    !focused && inspectorWanted && !inspectorCollapsed && hasInspectorTarget ? inspectorWidth : 0);
  const sidebarCollapsed = fit ? !fit.sidebar : !sidebarWanted;
  const inspectorOpen = fit ? !!fit.inspector : inspectorWanted;
  const inspectorVisible = inspectorOpen && !inspectorCollapsed && !focused;
  // A full page has no list beside it; focus mode folds the list only in the notes home.
  const sidebarVisible = !fullPage && !sidebarCollapsed && !focused;

  const closeSide = useStableCallback((side: PaneSide) => {
    // Explicitly closing the only visible side should leave both closed.
    if (side === "sidebar" || competing) setSidebarCollapsed(true);
    if (side === "inspector" || competing) setInspectorOpen(false);
  });
  const toggleInspector = useStableCallback(() => {
    if (page) { page.right?.toggle(); return; }
    if (inspectorVisible) { closeSide("inspector"); return; }
    setLast("inspector");
    if (mode === "notes") setFocusMode(false);
    setInspectorCollapsed(false);
    setInspectorOpen(true);
  });
  const toggleSidebar = useStableCallback(() => {
    if (page) { page.left?.toggle(); return; }
    if (sidebarVisible) { closeSide("sidebar"); return; }
    setLast("sidebar");
    if (mode === "notes") setFocusMode(false);
    setSidebarCollapsed(false);
  });
  const toggleFocus = useStableCallback(() => setFocusMode((v) => !v));
  // A drag past a pane's minimum width folds it (components/ui/PaneResizer).
  useEffect(() => onPaneCollapseRequest(closeSide), [closeSide]);

  /** The phone's Info tab IS the inspector: choosing it opens it, whatever the
   *  persisted desktop state says. */
  const showInspector = useStableCallback(() => { setLast("inspector"); setInspectorOpen(true); setInspectorCollapsed(false); });

  // Another page asked for a note's AI conversation (lib/notePhoneAi): it lives in the info panel here.
  useEffect(() => onNoteAiAsked(() => { setFocusMode(false); showInspector(); }), [showInspector, setFocusMode]);

  return {
    page,
    fit, canShowInfo: fit ? hasInspectorTarget && fit.spare >= (single ? 0 : fit.sidebar) + inspectorWidth : !fullPage,
    canShowList: !fit || fit.spare >= sidebarWidth,
    inspectorOpen, inspectorCollapsed, inspectorVisible, focusMode, showsSelection,
    sidebarCollapsed, sidebarVisible,
    setFocusMode,
    toggleInspector, toggleSidebar, toggleFocus, showInspector,
  };
}
