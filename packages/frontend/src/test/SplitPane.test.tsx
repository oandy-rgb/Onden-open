// @vitest-environment jsdom
import { TAG_NODE_TYPE } from "@onden/markdown/contract";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, noWorkspaceData, type ContentNode } from "../lib/api";
import { resetAppState, setAppState } from "../lib/appStore";
import { getStoredBody } from "../lib/localDb";
import { notePress } from "../lib/splitView";

// The function page in the pane IS SecondaryLensOutlet: a stub that shows the view and lets a test open a note from it.
vi.mock("../components/SecondaryLensOutlet", () => ({
  default: (props: { mode: string; onOpenNote: (id: string) => void }) => (
    <button type="button" data-testid="outlet" onClick={() => props.onOpenNote("n2")}>{`page:${props.mode}`}</button>
  ),
}));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getPendingWrites: vi.fn(async () => []),
  getStoredBody: vi.fn(async () => null),
}));
vi.mock("../lib/api", async (original) => ({
  ...await original<typeof import("../lib/api")>(),
  api: vi.fn(async (path: string) => {
    if (path === "/api/nodes/cached") throw new TypeError("offline");
    return path.includes("versions") ? [] : { views: [] };
  }),
  apiFetch: vi.fn(async () => Response.json({ attributes: [] })),
}));
vi.mock("../modules", async (original) => ({ ...(await original<object>()), loadRssQuote: async () => ({ appendToNote: vi.fn(), appendQuote: vi.fn() }) }));

import * as versions from "../hooks/usePageVersions";
import SplitControls from "../components/splitView/SplitControls";
import SplitPane from "../components/splitView/SplitPane";
import "../components/OverviewEditorHost";
import "../components/OverviewPreview";
import "../components/tagPage";
import { dataSync, drafts } from "../lib/data";

// jsdom has no layout; CodeMirror's measure pass needs these on Range.
Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const node = (id: string, title: string, markdown = ""): ContentNode =>
  ({ id, title, slug: id, markdown, node_type: "content", source_type: "manual", parent_id: null }) as ContentNode;

const handlers = (open = vi.fn()) => ({
  home: { onOpenToday: vi.fn(), onSetTodayMood: vi.fn() },
  outlet: { refresh: vi.fn(async () => {}), dueSoon: {} as never, openModule: vi.fn() },
  openWikilink: vi.fn(), destination: vi.fn(() => open), onChangeTarget: vi.fn(), onSwap: vi.fn(), onClose: vi.fn(), refresh: vi.fn(async () => {}),
});

beforeEach(() => resetAppState({ data: { ...noWorkspaceData, nodes: [node("n1", "Reading notes", "Some **text**"), node("n2", "Other")] }, online: true }));
afterEach(() => cleanup());

describe("SplitPane", () => {
  it("follows the workspace home without changing the pane’s note", async () => {
    setAppState(s => ({ selectedId: "n1", data: { ...s.data, workspace: { ...s.data.workspace, modules: [] } } }));
    const open = vi.fn();
    const props = handlers(open);
    const { container } = render(<SplitPane target={{ kind: "note", id: "n1", tab: "content" }} {...props} />);
    const chooseHome = (id: string) => act(() => setAppState(s => ({
      data: { ...s.data, workspace: { ...s.data.workspace, home_node_id: id } },
    })));
    chooseHome("n1");
    fireEvent.click(await screen.findByRole("button", { name: /^Other/ }));
    expect(open).toHaveBeenCalledWith("n2");
    chooseHome("n2");
    expect(container.querySelector(".home-start")).toBeNull();
  });

  it("mounts note history only for a note and preserves the function page through a swap", () => {
    const history = vi.spyOn(versions, "usePageVersions");
    try {
      const props = handlers();
      const page = { kind: "page", mode: "tasks" } as const;
      const { rerender } = render(<SplitPane target={page} {...props} />);
      const outlet = screen.getByTestId("outlet");
      rerender(<SplitPane target={page} {...props} swapped />);
      expect(screen.getByTestId("outlet")).toBe(outlet);
      expect(history).not.toHaveBeenCalled();
      rerender(<SplitPane target={{ kind: "note", id: "n1", tab: "content" }} {...props} />);
      expect(history).toHaveBeenCalledWith(expect.objectContaining({ id: "n1" }));
    } finally {
      history.mockRestore();
    }
  });

  it("a function page is the same outlet the left uses, named in the header", () => {
    const h = handlers();
    render(<SplitPane target={{ kind: "page", mode: "tasks" }} {...h} />);
    expect(screen.getByTestId("outlet").textContent).toBe("page:tasks");
    expect(screen.getByRole("complementary", { name: /Schedule/ })).toBeInTheDocument();
  });

  it("a function page sends the note to the destination picked at click time", () => {
    const open = vi.fn();
    const h = handlers(open);
    render(<SplitPane target={{ kind: "page", mode: "tasks" }} {...h} />);
    fireEvent.click(screen.getByTestId("outlet"));
    expect(h.destination).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith("n2");
  });

  it("shows a tag page even when the tag also has a readable node", async () => {
    const tag = { id: "n1", name: "Science", color: "", schema_id: null, schema_extends: [], effective_modules: [] };
    resetAppState({ data: { ...noWorkspaceData, nodes: [{ ...node("n1", "Science"), node_type: TAG_NODE_TYPE }], tags: [tag] }, online: true });
    render(<SplitPane target={{ kind: "note", id: "n1", tab: "content" }} {...handlers()} />);
    expect(await screen.findByRole("heading", { name: /Science/ })).toHaveTextContent("#Science");
    expect(screen.getByRole("button", { name: "Tag actions" })).toBeVisible();
    expect(screen.queryByDisplayValue("Science")).toBeNull();
  });

  const childTag = () => {
    const parent = { id: "parent", name: "Science", color: "", schema_id: null };
    const child = { ...parent, id: "child", name: "Biology", parent_id: parent.id };
    resetAppState({ data: { ...noWorkspaceData, tags: [parent, child] }, online: true });
    return { kind: "note", id: child.id, tab: "content" } as const;
  };

  it("opens the shared tags list from a right child tag without navigating either side", async () => {
    const h = handlers();
    const openTagsOverview = vi.fn();
    render(<SplitPane target={childTag()} {...h} openTagsOverview={openTagsOverview} />);
    fireEvent.click(await screen.findByRole("button", { name: "All tags" }));
    expect(openTagsOverview).toHaveBeenCalledOnce();
    expect(h.onChangeTarget).not.toHaveBeenCalled();
    expect(h.destination).not.toHaveBeenCalled();
  });

  it("uses the source pane for the tag choice when there is no room for a sidebar", async () => {
    const open = vi.fn();
    const h = handlers(open);
    render(<SplitPane swapped target={childTag()} {...h} />);
    fireEvent.click(await screen.findByRole("button", { name: "All tags" }));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "All tags" }), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "All tags" })).toBeNull();
    expect(h.onChangeTarget).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "All tags" }));
    fireEvent.click(screen.getByRole("button", { name: "Open #Science" }));
    expect(h.destination).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith("parent");
    expect(screen.queryByRole("dialog", { name: "All tags" })).toBeNull();
  });

  it("opens the named board from a note's relationships in the same pane", async () => {
    const h = handlers();
    resetAppState({ data: {
      ...noWorkspaceData, nodes: [node("n1", "Reading notes"), node("n2", "Other")],
      canvas_memberships: [{ node_id: "n1", canvas_id: "n2", canvas_title: "Other" }],
    }, online: true });
    render(<SplitPane swapped target={{ kind: "note", id: "n1", tab: "content" }} {...h} />);
    fireEvent.click(await screen.findByRole("button", { name: "Other" }));
    expect(h.onChangeTarget).toHaveBeenCalledWith({ kind: "note", id: "n2", tab: "canvas" });
    expect(h.destination).not.toHaveBeenCalled();
  });

  it("joins the right note without changing the left draft", async () => {
    drafts.reset(node("n2", "Other"));
    render(<SplitPane target={{ kind: "note", id: "n1", tab: "content" }} {...handlers()} />);
    expect(await screen.findByDisplayValue("Reading notes")).toBeInTheDocument();
    expect(drafts.read("n1")?.markdown).toBe("Some **text**");
    expect(drafts.read("n2")?.title).toBe("Other");
    drafts.reset(null);
  });

  // Typing on the right saves the right note and the right side shows that save's outcome; the left note's draft and
  // status are its own.
  it("a save typed on the right goes to the right note, and its refusal shows on the right only", async () => {
    setAppState({ selectedId: "n2" });
    drafts.reset(node("n2", "Other"));
    function LeftStatus() { return <output data-testid="left-status">{drafts.useSnapshot("n2")?.status ?? "none"}</output>; }
    render(<><LeftStatus /><SplitPane target={{ kind: "note", id: "n1", tab: "content" }} {...handlers()} /></>);
    expect(await screen.findByDisplayValue("Reading notes")).toBeInTheDocument();
    const send = vi.mocked(api).mockClear().mockRejectedValueOnce(new ApiError(403, "refused"));
    act(() => drafts.type("n1", { markdown: "typed on the right" }));
    await act(() => drafts.save("n1"));
    const saves = send.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method === "PATCH");
    expect(saves.map(([path]) => path)).toEqual(["/api/nodes/n1"]);
    const right = screen.getByRole("complementary");
    expect(await within(right).findByText("Retry saving")).toBeInTheDocument();
    expect(drafts.read("n1")?.markdown).toBe("typed on the right");
    expect(drafts.read("n2")?.markdown).toBe("");
    expect(screen.getByTestId("left-status").textContent).toBe("saved");
    drafts.reset(null);
  });

  it("並排: the note in the left editor shows here as it is typed, with no second box to write in", async () => {
    setAppState({ selectedId: "n1" });
    drafts.reset(node("n1", "Reading notes", "Some **text**"));
    render(<SplitPane target={{ kind: "note", id: "n1", tab: "content" }} {...handlers()} />);
    await screen.findByText("text");
    act(() => drafts.type("n1", { markdown: "Typed **just now**" }));
    expect(await screen.findByText("just now")).toBeInTheDocument();
    expect(screen.queryByText("text")).toBeNull();
    act(() => drafts.type("n1", { markdown: "Some **text**" }));
    drafts.reset(null);
  });

  it("⇄ swaps and ✕ closes the page it names", () => {
    const h = handlers();
    render(<SplitControls page={{ kind: "page", mode: "tasks" }} onSwap={h.onSwap} onClose={h.onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Swap sides" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Schedule" }));
    expect(h.onSwap).toHaveBeenCalledTimes(1);
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  it("a note whose body is not in memory (a large, slim workspace) is fetched, not shown empty", () => {
    const hydrate = vi.spyOn(dataSync, "hydrateNode").mockResolvedValue();
    resetAppState({ data: { ...noWorkspaceData, nodes: [{ ...node("n3", "Slim note"), body_len: 120 } as ContentNode] }, online: true });
    render(<SplitPane target={{ kind: "note", id: "n3", tab: "content" }} {...handlers()} />);
    expect(hydrate).toHaveBeenCalledWith("n3");
    hydrate.mockRestore();
  });

  it("opens a downloaded body on the second side without waiting for reconnect", async () => {
    vi.mocked(getStoredBody).mockResolvedValueOnce("Downloaded text");
    const slim = { ...node("cached", "Train notes"), body_len: 15 };
    resetAppState({ data: { ...noWorkspaceData, bodies: "none", nodes: [slim] }, online: false });
    render(<SplitPane target={{ kind: "note", id: slim.id, tab: "content" }} {...handlers()} />);
    expect(await screen.findByDisplayValue("Train notes")).toBeVisible();
    expect(drafts.read(slim.id)?.markdown).toBe("Downloaded text");
    drafts.reset(null);
  });

  it("without a downloaded body, shows the offline status and retries on reconnect", async () => {
    const hydrate = vi.spyOn(dataSync, "hydrateNode").mockResolvedValue();
    try {
      resetAppState({ data: { ...noWorkspaceData, nodes: [{ ...node("n3", "Slim note"), body_len: 120 }] }, online: false });
      render(<SplitPane target={{ kind: "note", id: "n3", tab: "content" }} {...handlers()} />);
      expect(await screen.findByText(/not been downloaded/)).toBeVisible();
      expect(hydrate).toHaveBeenCalledExactlyOnceWith("n3");
      act(() => { setAppState({ online: true }); });
      expect(hydrate).toHaveBeenCalledTimes(2);
      expect(hydrate).toHaveBeenLastCalledWith("n3");
    } finally { hydrate.mockRestore(); }
  });

  it("a note that is gone says so instead of showing nothing", () => {
    render(<SplitPane target={{ kind: "note", id: "missing", tab: "content" }} {...handlers()} />);
    expect(screen.getByText("This note is no longer available.")).toBeInTheDocument();
  });

  it("mounts the pane's board without a handoff", () => {
    render(<SplitPane board={<section>Board tools</section>} target={{ kind: "note", id: "n1", tab: "canvas" }} {...handlers()} />);
    expect(screen.getByText("Board tools")).toBeInTheDocument();
  });

  it("the header is draggable (to the left it reads there)", () => {
    render(<SplitPane target={{ kind: "page", mode: "graph" }} {...handlers()} />);
    expect(screen.getByTitle("Graph")).toHaveAttribute("draggable", "true");
    notePress({ ctrlKey: false, metaKey: false }, 0);
  });
});
