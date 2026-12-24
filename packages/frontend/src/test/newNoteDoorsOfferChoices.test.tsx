// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
// Two doors that used to make a text note straight away now open the create sheet, so they offer the same choices as every
// other 新增 (筆記：文字 · 手寫 · 白板, 上傳檔案; lib/createKinds): the welcome card's 「建立第一篇筆記」, and Settings › 空間與成員's
// 「在這個空間新增筆記」, whose sheet starts in that space. Neither calls `create` itself. The settings screen and the sheet are
// stand-ins here: what is under test is which door opens what (that the real sheet then makes the note in the space it
// was opened for is createSheet.test).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CreateSheetRequest } from "../components/CreateSheet";

vi.mock("../components/CreateSheet", () => ({
  default: ({ request }: { request: CreateSheetRequest }) => <div data-testid="create-sheet">{`${request.kind}|${request.spaceId ?? ""}`}</div>,
}));
vi.mock("../settings/SettingsModal", () => ({
  default: ({ onNewNoteInSpace }: { onNewNoteInSpace?: (spaceId: string) => void }) => (
    <button type="button" onClick={() => onNewNoteInSpace?.("space-1")}>New note in this space</button>
  ),
}));
vi.mock("../hooks/useWelcomeBanner", () => ({
  useWelcomeBanner: () => ({ visible: true, languageOnly: false, dismiss: () => {}, installStarterPack: async () => {}, buildIntroSite: async () => {} }),
}));

import WorkspaceOverlays from "../components/workspace/WorkspaceOverlays";
import NotesWorkspace from "../components/workspace/NotesWorkspace";
import { noWorkspaceData } from "../lib/api";
import { resetAppState } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";

beforeEach(() => {
  localStorage.clear();
  resetAppState({ data: { ...noWorkspaceData, nodes: [] }, online: true });
  act(() => setLocalePref("en"));
});
afterEach(() => { cleanup(); resetAppState(); act(() => setLocalePref("system")); });

describe("doors that start a note offer the create sheet's choices", () => {
  it("Settings › 在這個空間新增筆記 opens the sheet in that space and makes nothing by itself", async () => {
    const create = vi.fn(async () => null);
    render(
      <WorkspaceOverlays
        palette={{ state: { paletteOpen: false }, options: {} } as never}
        settings={{ open: true, tab: null, closeSettings: () => {}, connected: () => {} } as never}
        sharedDraft={null} openCapture={false} create={create}
        onOpenTag={() => {}} onOpenNote={() => {}} refresh={async () => {}}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "New note in this space" }));
    expect((await screen.findByTestId("create-sheet")).textContent).toBe("note|space-1");
    expect(create).not.toHaveBeenCalled();
  });

  it("the welcome card's 「建立第一篇筆記」 opens the sheet and makes nothing by itself", async () => {
    const create = vi.fn(async () => null);
    const ui = { mode: "notes", setMode: vi.fn(), notesView: "editor", setNotesView: vi.fn(), viewTab: null, setOverviewMobileTab: vi.fn() };
    const nav = { goBack: vi.fn(), canGoBack: false, setLens: vi.fn(), selectTab: vi.fn(), openBoardId: null, selectedNode: null, selectedTag: null };
    render(
      <NotesWorkspace
        sidebar={<div>sidebar</div>} center={<div>center</div>} inspector={<aside>inspector</aside>}
        mobileTab="edit" onCloseInfo={() => {}} ui={ui as never} nav={nav as never}
        panes={{ inspectorOpen: false, focusMode: false, showInspector: vi.fn() }}
        noteActions={{ exportNote: async () => true, copyMarkdown: async () => true, exportBusy: false }}
        nodeVersions={[]}
        welcomeActions={{ refresh: async () => {}, create, openDailyNote: async () => {} }}
      />,
    );
    expect(screen.queryByTestId("create-sheet")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Write your first note" }));
    expect((await screen.findByTestId("create-sheet")).textContent).toBe("note|");
    expect(create).not.toHaveBeenCalled();
  });
});
