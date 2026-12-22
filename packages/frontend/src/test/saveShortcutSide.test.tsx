// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { ContentNode } from "../lib/api";

// Side by side: ⌘S saves the note of the side in use. The shell hands useWorkspaceCommands the side in use's note
// as `focus.selectedNode` (BuilderWorkspace), so with the right side in use ⌘S saves the right side's note.

const save = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../lib/data", async (original) => {
  const data = await original<typeof import("../lib/data")>();
  return { ...data, drafts: new Proxy(data.drafts, { get: (target, key) => key === "save" ? save : Reflect.get(target, key) }) };
});

// The shortcut table is useKeyboardShortcuts' own (saveShortcutOnce.test); here only what ⌘S is wired to.
const shortcuts = vi.hoisted(() => ({ save: null as null | (() => unknown) }));
vi.mock("../hooks/useKeyboardShortcuts", () => ({
  useKeyboardShortcuts: (p: { saveOverviewDraft: () => unknown }) => { shortcuts.save = p.saveOverviewDraft; },
}));

const { useWorkspaceCommands } = await import("../hooks/useWorkspaceCommands");

const right: ContentNode = { id: "right-note", title: "R", slug: "r", markdown: "r", node_type: "content", source_type: "manual" };
const noop = () => {};
const asyncNoop = async () => {};

function options(rightActive: boolean) {
  return {
    rightActive,
    ui: { mode: "notes", setMode: noop, showTags: noop, notesView: "editor", setNotesView: noop },
    focus: { selectedNode: right, openNote: noop, openBoardId: noop, goBack: noop, canGoBack: false, goForward: noop, canGoForward: false },
    createDialog: { createOpen: false, setCreateOpen: noop },
    creation: { create: noop, openDailyNote: noop, exportMarkdown: noop },
    board: { tidyActiveCanvas: asyncNoop, autoArrangeCanvasAsTree: asyncNoop, canvasSearch: "", setCanvasSearch: noop },
    modules: { openModule: noop, runNoteCommand: noop, openDialogEntry: noop },
    panes: { setFocusMode: noop, toggleSidebar: noop, toggleInspector: noop, toggleFocus: noop },
    createNodeRaw: asyncNoop, canvasAvailable: false, refresh: asyncNoop, openSettings: noop, openNoteColor: noop,
  } as unknown as Parameters<typeof useWorkspaceCommands>[0];
}

afterEach(() => { cleanup(); save.mockClear(); });

describe("⌘S with both sides open", () => {
  it("saves the right side's note when the right side is in use", () => {
    renderHook(() => useWorkspaceCommands(options(true)));
    void shortcuts.save?.();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("right-note");
  });
});
