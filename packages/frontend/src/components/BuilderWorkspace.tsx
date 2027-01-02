import { confirmDialog } from "./ConfirmDialog";
import { MissingPartsInPlace } from "./MissingPart";
import { closeNoteInfo, openNoteInfo, useNoteInfoOpen } from "../lib/notePhoneAi";
import { Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { lazyWithReload, markWorkspaceShown } from "../lib/lazyWithReload";
import BoardControllerLoader from "./BoardControllerLoader";
import BoardScreen from "./BoardScreen";
import { useCardAudienceReview } from "../lib/cardAudienceGate";
import { fontsPref } from "../lib/fontPrefs";
// The notes grid, sidebar and editor share these base styles. Load them with
// the workspace; waiting for the lazy preview leaves the initial editor unstyled.
import "./ObsidianImport.css";
import "../styles/sidebar.css";
import { focusSidebarTags, setSelectedId, useSelectedId, useNode, useAccessRevoked, useMembershipGated, addToast } from "../lib/appStore";
import { canvasWriter, dayNoteParentPref, dayNoteParentsBeforePref, nodeActions, registerDeleteQuestion, taskWriter, writeErrors, endPageInBackForwardCache } from "../lib/data";
import { inkAutoShapePref } from "../lib/inkPrefs";
import { useAppData } from "../lib/useAppData";
import { useRegisterTaskRefs } from "../lib/taskRefs.app";
import { classNames } from "../lib/utils";
import { FocusTopMark, isModuleScreen, openQuickCapture, type ModuleTarget } from "../modules";
import { pageLayout } from "../hooks/shellNavigation";
import { usePaneWidthVars } from "../lib/paneWidths";
import { useGraphViewState } from "../hooks/useGraphViewState";
import { boardController } from "../hooks/boardController";
import { useCreateDialog } from "../hooks/useCreateDialog";
import { useCreateTag } from "../hooks/useCreateTag";
import { useDayNoteWrites } from "../hooks/useDayNoteWrites";
import { useFirstRunSeeding } from "../hooks/useFirstRunSeeding";
import { useInboxSidebar } from "../hooks/useInboxSidebar";
import { DecisionsProvider } from "../hooks/DecisionsContext";
import { useLandingNote } from "../hooks/useLandingNote";
import { useLensAvailability } from "../hooks/useLensAvailability";
import { useCanvasImported } from "../hooks/useModuleFilter";
import { useNodeCreation } from "../hooks/useNodeCreation";
import { useNodeLifecycle } from "../hooks/useNodeLifecycle";
import { useNodeSelection } from "../hooks/useNodeSelection";
import { useOverviewMode } from "../hooks/useOverviewMode";
import { FollowWikilink } from "../hooks/followWikilink";
import { useSettingsDialog } from "../hooks/useSettingsDialog";
import { useSidebarDrag } from "../hooks/useSidebarDrag";
import { useStableCallback, useStableHandlers } from "../hooks/useStableCallback";
import { useUiMode } from "../hooks/useUiMode";
import { readLocation, readRightFromUrl, setGraphFocus, useUrlSync } from "../hooks/useUrlLocation";
import { useWorkspaceCommands } from "../hooks/useWorkspaceCommands";
import { useWorkspaceFocus } from "../hooks/useWorkspaceFocus";
import { useWorkspaceLive } from "../hooks/useWorkspaceLive";
import { modulePageFor, useModulePage, useWorkspaceModules } from "../hooks/useWorkspaceModules";
import { useSplitView } from "../hooks/useSplitView";
import { applyUrlRight, useKeepSplitPaneSynced } from "../lib/splitViewStore";
import { observeSize } from "../lib/observeSize";
import { SplitDropHint, SplitControls, SplitPages } from "./splitView";
import { useWorkspacePanes } from "../hooks/useWorkspacePanes";
import AppTopbar from "./AppTopbar";
import GatePenBuffer from "./GatePenBuffer";
import GateTypingBuffer from "./GateTypingBuffer";
import MembershipGate from "./MembershipGate";
import DeviceNotices from "./DeviceNotices";
import MobileNav from "./MobileNav";
import { PaneReading, usePageScrollRestore } from "../hooks/usePageScrollRestore";
import { PaneCommandsActive } from "../lib/paneCommands";
import type { PageColumn } from "../lib/pageColumns";
import { useIsMobile } from "../hooks/useIsMobile";
import SideDrawers from "./SideDrawers";
import { openSpacesAndMembers } from "../lib/settingsRequest";
import type { RawShare } from "../lib/share";
import BootScreen, { BootCover } from "./BootScreen";
// BuilderApp calls this before the workspace mounts (workspace/bootHooks).
export { confirmBuildRuns } from "./workspace";
import { useWorkspaceChunks, useOfflineWarmup, NotesWorkspace, NotesCenter, PaneView, loadWorkspaceContextMenu, WorkspaceInspector, WorkspaceOverlays, WorkspaceSidebar } from "./workspace";
import { useShownBodies } from "../hooks/useShownBodies";

// Here and not in bootApp: the local copy and the write locks it lets go of exist only once the workspace is loaded, the
// server's page and the browser app's alike, and the sign-in page must not load the data layer.
endPageInBackForwardCache();

// A delete that must ask first (lib/data/nodeActions) asks with the app's own dialog.
registerDeleteQuestion((message, confirmLabel) => confirmDialog(message, { confirmLabel, danger: true }));

const BoardCardAudienceConfirm = lazyWithReload(() => import("./BoardCardAudienceConfirm"), { floats: true });
// Only after the server said this account was removed: the server is there, so the screen loads on use.
const AccessRevokedNotice = lazyWithReload(() => import("./AccessRevokedNotice"), { floats: true });
const WorkspaceContextMenu = lazyWithReload(() => loadWorkspaceContextMenu(), { floats: true });

// The signed-in workspace. BuilderApp (the sign-in gate) loads this module
// lazily, so the login page does not download any of it.
export default function BuilderWorkspace({ sharedDraft = null, openCapture = false }: { sharedDraft?: RawShare | null; openCapture?: boolean }) {
  // Surface S2a: seed the top-level location ({view, nodeId}) from the URL once,
  // so a reload / deep link / shared URL lands in the right place. client:only,
  // so reading window.location in the lazy initializer is safe (no SSR).
  // Selection lives in the app store (H4) — seed it here, in the lazy
  // initializer, so the first render's selectors already see the deep link.
  const [initialLocation] = useState(() => {
    const loc = readLocation({ view: "notes", nodeId: null, lens: "editor" });
    setSelectedId(loc.nodeId);
    // Side by side: the address names the right pane too (lib/splitViewStore).
    applyUrlRight(readRightFromUrl(), true);
    return loc;
  });

  const uiMode = useUiMode(initialLocation.view, initialLocation.lens, initialLocation.viewTab ?? null);
  const {
    mode, setMode,
    notesView, setNotesView,
    viewTab, setViewTab,
    mobileView,
    overviewMobileTab, setOverviewMobileTab,
  } = uiMode;

  const selectedId = useSelectedId();
  // Step D fail-closed display gate: while read-membership may be stale (a
  // permission change pending reconciliation, or a reconcile that failed), cover
  // the workspace so possibly-restricted local content isn't shown until the
  // reconcile converges. This is the real fail-closed lever — the `online` flag
  // does not hide local content.
  const membershipGated = useMembershipGated();
  const accessRevoked = useAccessRevoked();
  // The whiteboard (白板) is core code with a library switch: when it is not
  // imported, no board opens and no whiteboard entry shows; boards are kept.
  const canvasImported = useCanvasImported();

  const menus = useNodeSelection();
  const { ctxMenu, setCtxMenu, renamingNodeId, setRenamingNodeId, renameDraft, setRenameDraft } = menus;

  const { createOpen, setCreateOpen, eventsOpen, setEventsOpen, draftTitle, taskTitle, setTaskTitle } = useCreateDialog();

  const {
    data, online, bootstrapped, firstRead, refresh, sync, recheckWorkspace,
    activeCanvas,
    createNode: _createNode,
  } = useAppData();
  // Tasks are link and embed targets (`[[` menu, `![[…]]` rows).
  useRegisterTaskRefs(online);

  // Where the user is: the focused node, its lens, the board kept open around
  // it and the way back. Every "open X" below goes through these operations.
  const focus = useWorkspaceFocus({
    ui: uiMode,
    initialLocation,
    boards: { selectCanvas: canvasWriter.select, createCanvas: canvasWriter.create },
    canvasImported,
    setCanvasNavStack: menus.setCanvasNavStack,
    confirm: confirmDialog,
  });
  const {
    selectedNode, selectedTag,
    openNote, followLink, pushNav,
    openTag, openNewTag,
  } = focus;

  // Surface S2a/A: keep the location in the URL — place switch and link follow =
  // pushState (back/forward), node/lens change = replaceState (no history
  // spam). lens = the per-node Editor/Canvas view (notesView), persisted
  // across reloads. Back/forward onto the link trail's notes steps the trail.
  const modulePage = useModulePage(setMode);
  const { openModule } = modulePage;
  const pageId = mode === "graph" ? selectedId : focus.pageId;
  const splitView = useSplitView({
    mode, setMode, selectedId: pageId, notesView, viewTab, openNote, selectTab: focus.selectTab, openModuleScreen: openModule,
    openTab: (id, tab) => openNote(id, { tab }),
  });
  useKeepSplitPaneSynced();
  const { split } = splitView;
  const [width, setWidth] = useState(0);
  const wantsSplit = !!split.right;
  const measureSplit = useCallback((root: HTMLDivElement | null) => {
    if (!root || !wantsSplit) return;
    let measured = root.getBoundingClientRect().width;
    setWidth(measured);
    // ResizeObserver runs before paint. Don't paint the old divider against a narrower root.
    return observeSize(root, ([entry]) => {
      if (!entry || measured === entry.contentRect.width) return;
      measured = entry.contentRect.width;
      flushSync(() => setWidth(measured));
    });
  }, [wantsSplit]);
  const sideBySide = split.right?.kind === "page" || (!splitView.phone && mode === "notes" && notesView === "editor" && !viewTab && !focus.openBoardId
    && split.right?.kind === "note" && split.right.tab === "content" && split.right.id === selectedId);
  const right = splitView.activeRight;
  const activeNode = useNode(right?.kind === "note" ? right.id : null);
  const panes = useWorkspacePanes(mode, { boardTab: mode === "notes" && (notesView === "canvas" || (notesView === "editor" && !!focus.openBoardId)), sideBySide,
    split: split.right ? { width, ratio: split.ratio, activeRight: right ? activeNode ? "note" : "empty" : undefined } : undefined });
  const { fit } = panes;
  const splitOn = !!fit;
  const splitPage = splitOn && splitView.left ? { target: splitView.left, atLeft: !splitView.swapped } : undefined;
  // A second side too narrow to show takes no navigation: the page in view is the left one.
  const activeRight = splitOn ? right : null;
  const openActiveNote = activeRight ? splitView.openActiveNote : openNote;
  const openActivePage = activeRight ? splitView.openActivePage : setMode;
  const activeMode = activeRight ? activeRight.kind === "page" ? activeRight.mode : "notes" : mode;
  const activeTag = useStableCallback((id: string) => activeRight ? openActiveNote(id) : openTag(id));
  const rightModule = useStableCallback((id: string, target?: ModuleTarget) => {
    splitView.openRight(modulePageFor(id, target));
  });
  // Two sides are for a desktop-width window; a phone shows only the left (the store's canSplit).
  // The phone's Back key and ‹ end at the notes list before leaving the app (hooks/useUrlLocation).
  const phoneLayout = useIsMobile();
  const inbox = useInboxSidebar(refresh);
  const dueSoon = useWorkspaceLive({ sync, loadInboxReview: inbox.loadInboxReview, openNote });

  // A removed/rejected note has no detail pane. Keep the requested tab so a
  // deep-linked note can open when loading finishes; canvas browsing does not
  // require a selected card, but its Info pane still requires a note.
  // The note page (editor lens) reaches Info from its ⋯ menu on a phone.
  // The list level is the notes page with nothing opened (`?view=notes`, no node): a selected note is
  // never "the list", whichever level was last asked for (Back onto a note's address shows the note).
  const displayedMobileTab = selectedNode || selectedTag
    ? (overviewMobileTab === "list" ? "edit" : overviewMobileTab)
    : overviewMobileTab === "edit" && notesView === "canvas" ? "edit" : "list";

  // Back or Forward onto another note shows its content.
  const setNoteFromHistory = useStableCallback((id: string | null) => {
    if (id !== selectedId) setOverviewMobileTab("edit");
    setSelectedId(id);
  });
  // The address names the page (the note whose board is open), not the card picked on it: a card is no page, so picking
  // one or clicking the empty board neither changes the address nor adds a history entry, and a reload returns to the board.
  const addressedId = displayedMobileTab === "list" ? selectedId : pageId;
  useUrlSync(mode, addressedId, notesView, setMode, setNoteFromHistory, setNotesView, viewTab, setViewTab, focus.followBrowserStep, split.right, phoneLayout, splitView.paneStep, splitOn && splitView.swapped);

  // Back and Forward (browser, Alt+←/→, the top bar, the phone's ‹) return the page to where its entry was left.
  // After useUrlSync: its effect writes the entry a new screen belongs to.
  usePageScrollRestore(
    `${mode}|${displayedMobileTab}|${displayedMobileTab === "list" ? "" : selectedId ?? selectedTag?.id ?? ""}`,
    displayedMobileTab === "list" ? null : selectedId,
  );

  // The phone's info sheet belongs to the page it was opened on: going anywhere else closes it.
  const infoOpen = useNoteInfoOpen();
  useEffect(() => { closeNoteInfo(); }, [phoneLayout, mode, pageId, notesView, viewTab, displayedMobileTab]);

  // The sidebar's drag state and group expansion live here, not in the
  // sidebar: it remounts on every mode switch.
  // The shared list follows the same pane as openActiveNote. A keeps its own selection.
  const sidebarId = !activeRight ? selectedId : activeRight.kind === "note" ? activeRight.id : activeRight.nodeId ?? null;
  const sidebarNode = useNode(sidebarId);
  const sidebarDrag = useSidebarDrag({
    nodes: data.nodes,
    online,
    selectedNodeId: sidebarId,
    selectedNodeParentId: sidebarNode?.parent_id,
  });

  const overview = useOverviewMode({
    setMode,
    setNotesView,
    onBeforeNavigate: () => pushNav(),
  });
  const { overviewSelectedNode } = overview;
  const modules = useWorkspaceModules({
    node: activeRight ? activeNode ?? null : selectedId ? overviewSelectedNode ?? null : null,
    openModule: activeRight ? rightModule : openModule,
    openNote: activeRight ? id => { splitView.openRight({ kind: "note", id, tab: "content" }); } : openNote,
    refresh,
  });

  // The selected note's body, when the store holds only its slim row. The editor pane stays on a loading
  // placeholder until it lands (see the nodeNeedsBody guard at the OverviewEditor render).
  useShownBodies([overviewSelectedNode?.id]);

  const createTagFromSidebar = useCreateTag(openNewTag);

  const lenses = useLensAvailability({ isTag: !!selectedTag, canvasImported });

  useFirstRunSeeding({ refresh });

  const { settled: chunksSettled } = useWorkspaceChunks(notesView === "canvas" || !!focus.openBoardId);
  useOfflineWarmup(bootstrapped && chunksSettled && online && !membershipGated);

  // 並排: the note's text open on the left and, rendered, on the right.
  const cardAudienceOpen = useCardAudienceReview() !== null;
  const graphView = useGraphViewState();
  const rightGraph = useGraphViewState();
  const rightBoardId = activeRight?.kind === "note" && activeRight.tab === "canvas" ? activeRight.id : null;
  const commandGraph = activeRight ? rightGraph : graphView;
  const arrange = useRef<((kind: "tidy" | "tree") => void) | null>(null);
  const board = {
    canvasSearch: commandGraph.canvasSearch,
    setCanvasSearch: commandGraph.setCanvasSearch,
    tidyActiveCanvas: () => arrange.current?.("tidy"),
    autoArrangeCanvasAsTree: () => arrange.current?.("tree"),
  };

  // A1: node-creation / quick-create / upload / pointer handlers live in
  // useNodeCreation, with a placement callback bound to the originating board.
  const creationBoard = splitView.boardOnActiveSide(activeCanvas);
  const creation = useStableHandlers(useNodeCreation({
    data,
    createNodeRaw: _createNode,
    refresh,
    draftTitle,
    setCreateOpen,
    activeCanvas: creationBoard,
    // Creation may finish after navigating elsewhere. Capture its starting
    // board here; the writer will append to that board's latest local layout.
    addToActiveCanvas: (nodeId) => creationBoard
      ? boardController.perform((ready) => ready.placeBoardNode(creationBoard.id, nodeId), (error) => writeErrors.report(error, addToast))
      : Promise.resolve(),
    setSelectedId: activeRight ? (id) => { if (id) openActiveNote(id); } : setSelectedId,
    setMode: activeRight ? (page) => { if (page !== "notes") openActivePage(page); } : setMode,
    openNote: openActiveNote,
    openNewTag,
  }));
  const { create, openDailyNote } = creation;

  // A3: the shell-state handlers (canvas card menu, task form, rename form,
  // context menu). Note actions themselves are lib/data's nodeActions.
  const lifecycle = useStableHandlers(useNodeLifecycle({
    selectedNode,
    taskTitle,
    setTaskTitle,
    renamingNodeId,
    renameDraft,
    setRenamingNodeId,
    setCtxMenu,
  }));

  const settings = useSettingsDialog({ sync, refresh });
  const { palette, openPalette, noteActions } = useWorkspaceCommands({
    ui: activeRight ? { ...uiMode, mode: activeMode, setMode: (page) => { if (typeof page === "string") openActivePage(page); },
      notesView: rightBoardId ? "canvas" : "editor", setNotesView: (lens) => { if (activeRight.kind === "note") splitView.openRight({ ...activeRight, tab: lens === "canvas" ? "canvas" : "content" }); } } : uiMode,
    focus: { ...focus, ...(splitOn || splitView.kept ? splitView.history : {}), openNote: openActiveNote,
      ...(activeRight ? { selectedNode: activeNode ?? null, openBoardId: rightBoardId } : {}) },
    rightActive: !!activeRight, createDialog: { createOpen, setCreateOpen }, creation, board,
    modules, panes,
    toggleSplit: splitView.phone ? undefined : () => { void splitView.toggleCurrent(); },
    canvasAvailable: canvasImported && (lenses.hasChildren || lenses.hasBoard),
    refresh,
    openSettings: settings.openSettings,
    // Only from the ⌘K palette's 「設定顏色」: the dialog loads on use.
    openNoteColor: (nodeId: string) => { void import("./NoteColorDialog").then((m) => m.openNoteColorDialog(nodeId)); },
  });

  const dayWrites = useDayNoteWrites({ addTaskRaw: taskWriter.create, openDailyNote });
  dayNoteParentPref.useKeepInSync();
  dayNoteParentsBeforePref.useKeepInSync();
  // The account's font choice (Settings › Appearance › Fonts): kept in sync here; resolving it against
  // this device's fonts loads after the first paint (lib/fontApply). Its file lost: the app's own fonts stay.
  const fontChoices = fontsPref.useValue().value;
  useEffect(() => { void import("../lib/fontApply").then((m) => m.applyFontChoices(fontChoices), () => {}); }, [fontChoices]);
  // 「畫完停住自動修成形狀」 is also changed on the Handwriting settings page.
  inkAutoShapePref.useKeepInSync();
  const { landed } = useLandingNote({ initialLocation, ui: uiMode, openNote, openDailyNote });
  // While the first read's screens are up, nothing has been typed or taken in yet (the overlays that take a shared
  // text mount with the workspace): the one stretch in which a page may reload by itself for a lost file.
  const booting = firstRead === "loading" || (firstRead === "failed" && !accessRevoked && !membershipGated);
  useEffect(() => { if (!booting) markWorkspaceShown(); }, [booting]);

  const handleOpenMembers = useStableCallback(() => openSpacesAndMembers());
  // What the top bar opens (desktop, and the phone's avatar sheet).
  const shellNav = {
    mode: activeMode, setMode: openActivePage,
    onOpenModule: modules.openModule, onOpenFeature: modules.openFeature, onOpenSettings: settings.openSettings,
    onOpenMembers: handleOpenMembers, onSyncNow: sync, onOpenNote: openActiveNote,
  };
  // The side columns' stored widths, published for the grids (a non-notes lens also needs a selection to have an inspector).
  usePaneWidthVars({
    sidebar: panes.sidebarVisible,
    inspector: panes.inspectorVisible && (splitOn || (pageLayout(mode) !== "full" && panes.showsSelection)),
  });
  // Pane chunks have their own Suspense boundaries. They must not delay the
  // selected note: opening its attributes is independent of the board and
  // inspector downloads warmed by useWorkspaceChunks.
  if (firstRead === "loading") return <BootScreen />;
  if (booting) return <BootScreen failed />;

  // The single node inspector (doc 09: one lens-stable pane). Same element used
  // in notes mode (inside the obsidian inner grid) and in every other lens (as a
  // .workspace-grid col-3 sibling) — in split mode it sits outside both pages.
  // Only one inspector ever mounts. A canvas without a selected card has no
  // note to inspect; the editor's first-note fallback must not expose
  // unrelated writable fields.
  const inspectorNode = activeRight ? activeNode ?? null : mode === "notes" && notesView === "canvas" ? selectedNode : overviewSelectedNode;
  const fullPage = pageLayout(mode) === "full";
  const { showsSelection } = panes;
  const inspectorShown = splitOn ? panes.inspectorVisible : !fullPage && panes.inspectorOpen && !!selectedNode && showsSelection;
  const inspectorProps = {
    node: inspectorNode,
    noHeadings: activeRight ? activeRight.kind !== "note" || activeRight.tab === "canvas" : !(mode === "notes" && notesView === "editor"),
    nav: activeRight ? { followLink: openActiveNote, showBoardInLens: (id: string) => { splitView.openRight({ kind: "note", id, tab: "canvas" }); } } : focus,
    setMode: openActivePage,
    refresh,
    onOpenFullRelations: (id: string) => {
      if (activeRight) splitView.openRight({ kind: "page", mode: "graph", nodeId: id, focusId: id });
      else { setGraphFocus(id); setMode("graph"); }
    },
  };
  // 「開在旁邊」 is the side the person is not reading.
  const openBeside = phoneLayout ? undefined : (id: string) => {
    if (activeRight) focus.followLink(id);
    else splitView.openRight({ kind: "note", id, tab: "content" });
  };
  const inspectorEl = (
    <WorkspaceInspector
      {...inspectorProps}
      collapsed={panes.inspectorCollapsed}
      onScreen={!phoneLayout && inspectorShown && !panes.inspectorCollapsed}
      onOpenBeside={openBeside}
    />
  );
  // A phone draws the same panel as a column from the right edge, over the note.
  const infoDrawer = phoneLayout && infoOpen && (
    <WorkspaceInspector {...inspectorProps} node={inspectorNode ?? focus.pageNode} noHeadings={false} collapsed={false} drawer={closeNoteInfo} />
  );
  const sidebarEl = (
    <WorkspaceSidebar
      activeId={sidebarId}
      drag={sidebarDrag}
      rename={{ renamingNodeId, setRenamingNodeId, renameDraft, setRenameDraft }}
      lifecycle={lifecycle}
      creation={creation}
      nav={{ openNote: openActiveNote, openTag: activeTag }}
      onCreateTag={createTagFromSidebar}
    />
  );

  const centerOverview = {
    ...overview,
    openWikilink: (...[label, targetId, from]: Parameters<typeof overview.openWikilink>) => {
      const open = splitView.linkDestination("left", overview.openHere);
      return overview.openWikilink(label, targetId, from, { openNote: open });
    },
  };

  const boardEl = (
    <BoardScreen
      arrange={arrange}
      mobileView={mobileView}
      onScreen={mobileView === "graph" && displayedMobileTab === "edit"}
      onClickWikilink={(label, fromId) => void centerOverview.openWikilink(label, null, { id: fromId })}
    />
  );

  // Each column's switch sits at its own side of the top bar (decisions-ui.md):
  // the info panel's is the right end, a toggle for the pane beside the note,
  // absent on a full page. Phone: the one way to Info from the note page (what
  // the Info tab does) stays in the note header and opens the same column.
  const phoneInfoButton = phoneLayout ? { pressed: infoOpen, onToggle: infoOpen ? closeNoteInfo : openNoteInfo } : undefined;
  const noteActionsWired = {
    ...noteActions, inspectorToggle: phoneInfoButton,
    functions: {
      run: modules.runNoteCommand,
      nav: { openNote: inspectorProps.nav.followLink, setMode: openActivePage, openCanvas: inspectorProps.nav.showBoardInLens },
    },
  };
  // The top bar's two cells: the columns of the page in use when it has its own (lib/pageColumns), else the
  // shell's notes list and info panel.
  const pageCell = (column?: PageColumn) => column && { label: column.label, pressed: column.open, onToggle: column.toggle };
  const inspectorToggle = phoneLayout ? undefined : panes.page ? pageCell(panes.page.right)
    : !panes.canShowInfo ? undefined : { pressed: panes.inspectorVisible, onToggle: panes.toggleInspector };
  const sidebarToggle = phoneLayout ? undefined : panes.page ? pageCell(panes.page.left)
    : fullPage || !panes.canShowList ? undefined : { pressed: panes.sidebarVisible, onToggle: panes.toggleSidebar };
  const openTagsOverview = !splitOn ? uiMode.showTags : panes.page || !sidebarToggle ? undefined : () => {
    if (!panes.sidebarVisible) panes.toggleSidebar();
    focusSidebarTags();
  };

  // Ctrl/⌘ + click on a link opens it on the other side; a plain click opens it where it was clicked.
  const centerFocus = {
    ...focus,
    openNote: (id: string) => splitView.linkDestination("left", focus.openNote)(id),
    followLink: (id: string) => splitView.linkDestination("left", focus.followLink)(id),
  };
  // The right side: the same components as the left (components/splitView/SplitPane).
  const rightPane = fit && split.right && (
    <Suspense fallback={<aside className="split-pane" />}>
      <SplitPages openWikilink={overview.openWikilink} openTagsOverview={openTagsOverview} fit={fit} view={splitView} inspector={inspectorEl} inspectorId={inspectorNode?.id}
        board={canvasImported ? {
          arrange, graphView: rightGraph, createNodeRaw: _createNode, assignToGroup: nodeActions.assignToGroup,
          renderMenu: props => <Suspense fallback={null}><WorkspaceContextMenu {...props} rename={menus} creation={creation} /></Suspense>,
        } : undefined}
        target={split.right}
        home={{ onOpenToday: () => void openDailyNote(), onSetTodayMood: dayWrites.setTodayMood }}
        outlet={{ refresh, dueSoon, openModule: rightModule }}
        noteActions={noteActionsWired}
        refresh={refresh}
      />
    </Suspense>
  );
  return (
    <MissingPartsInPlace><DecisionsProvider inbox={inbox.sidebarInbox}>
    <FollowWikilink value={overview.openWikilink}>
    <main className={classNames("app-shell", isModuleScreen(mode) && modulePage.moduleImmersive && "rss-reading", !landed && "app-shell--landing")}>
      {/* Until the launch has moved to where it lands, the screen stays the boot splash: nothing is drawn that
          the landing would cover a moment later (the membership gate, when up, is drawn over it). */}
      {!landed && <BootCover />}
      {accessRevoked ? <Suspense fallback={null}><AccessRevokedNotice why={accessRevoked} /></Suspense> : membershipGated && <MembershipGate onRetry={recheckWorkspace} />}
      {!accessRevoked && <GateTypingBuffer active={membershipGated} />}
      <DeviceNotices />
      <FocusTopMark />
      <div
        // Step D: while the membership gate is up, both panes under the scrim are inert + hidden from
        // assistive tech — keyboard focus and screen readers can't reach possibly-restricted content
        // (the opaque scrim only hides it visually).
        inert={membershipGated || accessRevoked !== null || undefined}
        aria-hidden={membershipGated || accessRevoked !== null || undefined}
        onPointerDownCapture={splitView.capture} onFocusCapture={splitView.capture}
        ref={measureSplit} data-swapped={splitOn && splitView.swapped || undefined} className={classNames("split-root", splitOn && "split-root--on")} style={fit ? {
        "--split-offset": `${width - fit.left - fit.inspector}px`,
        "--split-left": `${fit.left}px`, "--split-divider": `${fit.divider}px`,
        "--onden-sidebar-width": `${fit.sidebar}px`, "--onden-inspector-width": `${fit.inspector}px`,
      } as CSSProperties : undefined}>
      <div className="split-left" data-pane-id="A" data-pane-note={splitView.left?.kind === "note" ? splitView.left.id : undefined} data-split-side="left" data-active-pane={splitOn ? splitView.active : undefined}>
      <section className={classNames(
        "workspace-grid",
        !splitOn && inspectorShown && "inspector-open",
        inspectorShown && panes.inspectorCollapsed && "inspector-collapsed",
        // A module screen is a full page; `module-screen-<id>` lets its own
        // CSS adjust the page (the site studio's phone height).
        fullPage && "full-page",
        panes.sidebarCollapsed && "sidebar-collapsed",
        isModuleScreen(mode) && `module-screen-${mode}`,
      )}>
        {!phoneLayout && <AppTopbar
          {...shellNav}
          onOpenPalette={openPalette}
          splitControls={splitOn && <Suspense fallback={null}><SplitControls page={splitView.activePage} onSwap={splitView.swap} onClose={splitView.closeActive} /></Suspense>}
          sidebarToggle={sidebarToggle}
          inspectorToggle={inspectorToggle}
        />}
        {mode === "notes" ? (
          <NotesWorkspace
            splitPage={splitPage}
            sidebar={sidebarEl}
            inspector={splitOn || phoneLayout ? null : inspectorEl}
            mobileTab={displayedMobileTab}
            ui={uiMode}
            nav={focus}
            panes={panes}
            welcomeActions={{ refresh, create, openDailyNote }}
            noteActions={noteActionsWired}
            nodeVersions={overview.nodeVersions}
            onAssignGroup={nodeActions.assignToGroup}
            center={
              <PaneCommandsActive.Provider value={!activeRight}><PaneReading.Provider key={splitView.placeKey} value={splitView.placeA}><NotesCenter
                notesView={notesView}
                viewTab={viewTab}
                board={boardEl}
                focus={centerFocus}
                overview={centerOverview}
                noteActions={noteActionsWired}
                openDailyNote={openDailyNote}
                create={create}
                setTodayMood={dayWrites.setTodayMood}
                openModule={openModule}
                canvasImported={canvasImported}
                refresh={refresh}
                openTagsOverview={openTagsOverview}
              /></PaneReading.Provider></PaneCommandsActive.Provider>
            }
          />
        ) : (
          // doc 01 P1 — every other lens gets the same left sidebar (col-1) so a
          // node can be navigated/focused in place without ejecting to notes.
          <PaneCommandsActive.Provider value={!activeRight}>
          <PaneReading.Provider value={splitView.placeA}>
            {/* Module screens (site studio, reader, review) and History are
                full-width pages — no note-list sidebar beside them. */}
            {!fullPage && sidebarEl}
            {splitView.left?.kind === "page" && <PaneView
              key={splitView.placeKey}
              page={splitView.left}
              phone={phoneLayout}
              atLeft={splitPage?.atLeft}
              refresh={refresh}
              onOpenNote={(id) => splitView.linkDestination("left", openNote)(id)}
              onOpenNoteFromAgenda={(id) => splitView.linkDestination("left", followLink)(id)}
              dueSoon={dueSoon}
              openModule={openModule}
              moduleTarget={modulePage.moduleTarget}
              onImmersiveChange={modulePage.setModuleImmersive}
            />}
          </PaneReading.Provider>
          </PaneCommandsActive.Provider>
        )}

        {/* doc 09 — the ONE inspector follows the focused node across every lens.
            In notes mode it renders inside the obsidian inner grid (above); in
            every other lens it renders here as the workspace-grid col-3 sibling.
            Mutually exclusive by mode, so the same element never double-mounts. */}
        {!splitOn && mode !== "notes" && !fullPage && showsSelection && inspectorEl}
        {infoDrawer}
        <SideDrawers
          eventsOpen={eventsOpen}
          onCloseEvents={() => setEventsOpen(false)}
          mobileView={mobileView}
          events={data.events}
        />
      </section>
      </div>
      {rightPane}
      <SplitDropHint />
      </div>

      <BoardControllerLoader ui={uiMode} focus={focus} menus={menus} createNodeRaw={_createNode} assignToGroup={nodeActions.assignToGroup} refresh={refresh} graphView={graphView} />
      {cardAudienceOpen && <Suspense fallback={null}><BoardCardAudienceConfirm /></Suspense>}

      {ctxMenu && (
        <Suspense fallback={null}>
          <WorkspaceContextMenu
            menu={ctxMenu}
            onClose={() => setCtxMenu(null)}
            openNote={openActiveNote}
            rename={menus}
            creation={creation}
          />
        </Suspense>
      )}

      <MobileNav
        mode={mode}
        setMode={setMode}
        onCapture={openQuickCapture}
        onOpenFeature={modules.openFeature}
        onOpenModule={openModule}
        account={shellNav}
      />

      <WorkspaceOverlays
        palette={palette}
        settings={settings}
        sharedDraft={sharedDraft}
        openCapture={openCapture}
        create={create}
        onOpenTag={activeTag}
        onOpenNote={openActiveNote}
        refresh={refresh}
      />
      {!accessRevoked && <GatePenBuffer active={membershipGated} />}
    </main>
    </FollowWikilink>
    </DecisionsProvider></MissingPartsInPlace>
  );
}
