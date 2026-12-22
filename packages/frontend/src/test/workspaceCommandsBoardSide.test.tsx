// The palette's board commands (tidy, arrange as tree) belong to the board of the side in use: the left side's
// open board, or the right side's own. With the right side in use they are never offered for the left board, so
// they cannot rearrange a board other than the one in use.
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../hooks/useKeyboardShortcuts", () => ({ useKeyboardShortcuts: () => {} }));
vi.mock("../hooks/useNoteExport", () => ({
  useNoteExport: () => ({ exportNote: vi.fn(), copyMarkdown: vi.fn(), busy: false }),
}));

const { useWorkspaceCommands } = await import("../hooks/useWorkspaceCommands");
const { resetAppState, setAppState } = await import("../lib/appStore");
const { noWorkspaceData } = await import("../lib/api");
type Canvas = NonNullable<ReturnType<typeof import("../lib/appStore").getActiveCanvas>>;

const leftBoard = { id: "left-board", title: "Left", data: { nodes: [], sections: [] } } as unknown as Canvas;

function render(rightActive: boolean, openBoardId: string | null = null) {
  const noop = vi.fn();
  return renderHook(() => useWorkspaceCommands({
    rightActive,
    ui: { mode: "notes", setMode: noop, showTags: noop, notesView: "editor", setNotesView: noop },
    focus: { selectedNode: null, openNote: noop, openBoardId, goBack: noop, canGoBack: false, goForward: noop, canGoForward: false },
    createDialog: { createOpen: false, setCreateOpen: noop },
    creation: { create: noop, openDailyNote: vi.fn(async () => null), exportMarkdown: noop },
    board: { tidyActiveCanvas: vi.fn(async () => {}), autoArrangeCanvasAsTree: vi.fn(async () => {}), canvasSearch: "", setCanvasSearch: noop },
    modules: { openModule: noop, runNoteCommand: noop, openDialogEntry: noop },
    panes: { setFocusMode: noop, toggleSidebar: noop, toggleInspector: noop, toggleFocus: noop },
    createNodeRaw: vi.fn(async () => null),
    canvasAvailable: true, refresh: vi.fn(async () => {}), openSettings: noop, openNoteColor: noop,
  } as unknown as Parameters<typeof useWorkspaceCommands>[0]));
}

afterEach(() => { cleanup(); resetAppState(); });

it("offers the board commands for the left board while the left side is in use", () => {
  resetAppState({ data: noWorkspaceData });
  setAppState({ activeCanvas: leftBoard });
  expect(render(false).result.current.palette.options.activeCanvasId).toBe("left-board");
});

it("does not offer them for the left board while the right side is in use", () => {
  resetAppState({ data: noWorkspaceData });
  setAppState({ activeCanvas: leftBoard });
  expect(render(true).result.current.palette.options.activeCanvasId).toBeNull();
});

it("offers them for the right side's own board, not the left one, while the right side is in use", () => {
  resetAppState({ data: noWorkspaceData });
  setAppState({ activeCanvas: leftBoard });
  expect(render(true, "right-board").result.current.palette.options.activeCanvasId).toBe("right-board");
});
