// An address naming a note this workspace does not have: the list takes the pane's place with one line above it.
// Only the server's word says "deleted"; offline, no access and "not here yet" never do.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useUrlSync } from "../hooks/useUrlLocation";
import { useSplitView } from "../hooks/useSplitView";
import { applyUrlRight, getSplit, setRight } from "../lib/splitViewStore";
import MissingNoteNotice from "../components/MissingNoteNotice";
import { dismissMissingNote } from "../lib/data";
import { ApiError, api, noWorkspaceData, type ContentNode } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState, setAppState, setSelectedId, useSelectedId } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";

vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getPendingWrites: vi.fn(async () => []),
  searchNodes: vi.fn(async () => []),
}));
vi.mock("../lib/api", async (orig) => ({ ...await orig() as Record<string, unknown>, api: vi.fn() }));

const DELETED = "This note has been deleted.";
const UNKNOWN = "It no longer exists, or you can't see it.";
const workspace = { ...noWorkspaceData.workspace, id: "ws" };
const node = (id: string): ContentNode =>
  ({ id, title: id, node_type: "content", parent_id: null, hidden: false, markdown: "", source_type: "manual", slug: id, sort_order: 1 }) as ContentNode;

type Server = "trashed" | "hidden" | "offline" | "has";
function serve(server: Server) {
  vi.mocked(api).mockImplementation(async (path: string) => {
    if (server === "offline") throw new TypeError("Failed to fetch");
    if (path === "/api/nodes/gone") {
      if (server === "has") return node("gone") as never;
      throw new ApiError(404, "{}");
    }
    if (path === "/api/history/deleted/gone") {
      if (server === "trashed") return { id: "gone", title: "gone", markdown: "", deleted_at: "" } as never;
      throw new ApiError(404, "{}");
    }
    return {} as never;
  });
}

const flush = () => new Promise((r) => setTimeout(r, 30));
const urlNode = () => new URLSearchParams(window.location.search).get("node");

const selectTab = vi.fn();
/** The workspace's side of it: the address, and the hook that owns both panes. */
function Shell({ lens = "editor" }: { lens?: "editor" | "canvas" }) {
  const nodeId = useSelectedId();
  useUrlSync("notes", nodeId, lens, () => {}, (id) => setSelectedId(id), () => {});
  useSplitView({
    mode: "notes", selectedId: nodeId, notesView: lens, viewTab: null,
    setMode: () => {}, openModuleScreen: () => {}, openNote: () => {}, selectTab,
  });
  return <MissingNoteNotice />;
}

const boot = (over: Parameters<typeof resetAppState>[0] = {}) => resetAppState({
  online: true, bootstrapped: true, selectedId: "gone",
  data: { ...noWorkspaceData, workspace, nodes: [node("a")], tags: [] }, ...over,
});

beforeEach(async () => {
  vi.mocked(api).mockReset();
  dismissMissingNote();
  localStorage.clear();
  bindAccountStorage("missing-note-test", "");
  setLocalePref("en");
  await flush();
  window.history.replaceState(null, "", "/?view=notes&node=gone");
});

describe("an address naming a note that is not here", () => {
  it("in the trash: the list takes its place, says it was deleted and can bring it back; the address is replaced", async () => {
    serve("trashed");
    boot();
    const depth = window.history.length;
    render(<Shell />);
    expect(await screen.findByText(DELETED)).toBeTruthy();
    expect(getAppState().selectedId).toBeNull();
    await waitFor(() => expect(urlNode()).toBeNull());
    expect(window.history.length).toBe(depth);
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(DELETED)).toBeNull();
  });

  it.each([["no permission or deleted for good", "hidden"], ["offline", "offline"]] as const)("%s: claims no deletion and offers no restore", async (_name, server) => {
    serve(server);
    boot({ online: server !== "offline" });
    render(<Shell />);
    expect(await screen.findByText(UNKNOWN)).toBeTruthy();
    expect(screen.queryByText(DELETED)).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(getAppState().selectedId).toBeNull();
  });

  it("the server has it (not received here yet): the address stays and nothing is said", async () => {
    serve("has");
    boot();
    render(<Shell />);
    await act(flush);
    expect(getAppState().selectedId).toBe("gone");
    expect(urlNode()).toBe("gone");
    expect(screen.queryByText(DELETED)).toBeNull();
    expect(screen.queryByText(UNKNOWN)).toBeNull();
  });

  it("on its board tab too: the board is left for the list", async () => {
    serve("trashed");
    boot();
    render(<Shell lens="canvas" />);
    expect(await screen.findByText(DELETED)).toBeTruthy();
    expect(selectTab).toHaveBeenCalledWith("content");
    expect(getAppState().selectedId).toBeNull();
  });

  it("is not asked about before the workspace is loaded and checked", async () => {
    serve("hidden");
    boot({ bootstrapped: false });
    render(<Shell />);
    await act(flush);
    expect(getAppState().selectedId).toBe("gone");
    act(() => setAppState({ bootstrapped: true, membershipGated: true }));
    await act(flush);
    expect(getAppState().selectedId).toBe("gone");
    expect(api).not.toHaveBeenCalledWith("/api/nodes/gone", expect.anything());
  });

  it("deleted on another device while open: the same, and opening a note ends the line", async () => {
    serve("trashed");
    // Not yet known to be gone: the row is still here when the pane is drawn.
    boot({ data: { ...noWorkspaceData, workspace, nodes: [node("a"), { ...node("gone"), body_len: 9 }], tags: [] }, online: false });
    render(<Shell />);
    act(() => setAppState({ online: true, data: { ...noWorkspaceData, workspace, nodes: [node("a")], tags: [] } }));
    expect(await screen.findByText(DELETED)).toBeTruthy();
    act(() => setSelectedId("a"));
    expect(screen.queryByText(DELETED)).toBeNull();
  });
});

describe("the second pane's address names a note that is not here", () => {
  it("closes only that side and says why above the list", async () => {
    serve("trashed");
    boot({ selectedId: "a" });
    applyUrlRight("note:gone:content", true);
    render(<Shell />);
    expect(await screen.findByText(DELETED)).toBeTruthy();
    expect(getSplit().right).toBeNull();
    expect(getAppState().selectedId).toBe("a");
    act(() => setRight(null));
  });
});
