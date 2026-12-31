// The table, board, cards and calendar layouts are retired: a page that stored one keeps the record and never draws it,
// and nothing the tab row does (rename, reorder, remove) writes to it or deletes it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ViewTabs } from "../components/viewTabs";
import PaneView from "../components/workspace/PaneView";
import { resetAppState } from "../lib/appStore";
import { resetOwnerViews } from "../lib/ownerViews";

const kept = vi.hoisted(() => ({ list: null as null | (() => Promise<unknown[]>) }));
vi.mock("../lib/localDb", async (original) => {
  const actual = await original<typeof import("../lib/localDb")>();
  return { ...actual, loadKeptList: (key: string) => kept.list ? kept.list() : actual.loadKeptList(key) };
});
const writes = vi.hoisted(() => ({ create: vi.fn(async () => "new-id"), update: vi.fn(async () => ({ status: "ok" })), remove: vi.fn(async () => {}) }));
vi.mock("../lib/data/domainWriters", async (load) => ({
  ...await load<typeof import("../lib/data/domainWriters")>(), viewWriter: writes,
}));

const ID = "00000000-0000-4000-8000-00000000a001";
const reply = vi.hoisted(() => ({ views: [] as unknown[], answer: "ok" as "ok" | "never" | "fail" }));
vi.mock("../lib/api", async (original) => ({
  ...await original<typeof import("../lib/api")>(),
  api: vi.fn(async (path: string) => {
    if (/\/views$/.test(path) && reply.answer === "never") return new Promise(() => {});
    if (/\/views$/.test(path) && reply.answer === "fail") throw new Error("offline");
    if (/\/views$/.test(path)) return { views: reply.views };
    throw new Error(`unexpected ${path}`);
  }),
}));

const stored = (layout: string, pin_order: number) =>
  ({ id: layout, name: `my ${layout}`, layout, filters: [], sorts: [], group_by: null, visible_fields: ["title"], layout_config: {}, pin_order });
const RETIRED = ["table", "kanban", "gallery", "calendar"];
const names = () => screen.getAllByRole("tab").map((tab) => tab.textContent?.trim());

describe("stored views of retired layouts", () => {
  beforeEach(() => {
    resetAppState({ online: true }); resetOwnerViews(); localStorage.clear();
    reply.views = [...RETIRED.map(stored), stored("canvas", 9)];
    reply.answer = "ok"; kept.list = null;
    for (const fn of Object.values(writes)) fn.mockClear();
  });

  it("a tag page shows only its list and its whiteboard, and renaming the whiteboard touches no other record", async () => {
    render(<ViewTabs owner={{ kind: "tag", id: ID, name: "Books" }} activeKey="content" earnsWhiteboard={false} canManage onSelect={() => {}} />);
    await waitFor(() => expect(names()).toEqual(["List", "my canvas"]));
    fireEvent.contextMenu(screen.getByRole("tab", { name: "my canvas" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = screen.getByRole("textbox", { name: "View name" });
    fireEvent.change(input, { target: { value: "Board" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "tag", id: ID }, "canvas", { name: "Board" }));
    expect(writes.update).toHaveBeenCalledTimes(1);
    expect(writes.remove).not.toHaveBeenCalled();
    expect(writes.create).not.toHaveBeenCalled();
  });

  it("a note reorders only the tabs it draws", async () => {
    reply.views = [...RETIRED.map(stored), stored("canvas", 4), stored("slides", 5)];
    render(<ViewTabs owner={{ kind: "node", id: ID, name: "Reading list" }} activeKey="content" earnsWhiteboard={false} canManage onSelect={() => {}} />);
    await waitFor(() => expect(names()).toEqual(["Content", "my canvas", "my slides"]));
    fireEvent.contextMenu(screen.getByRole("tab", { name: "my slides" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move left" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(writes.update.mock.calls.map((call) => (call as unknown[])[1]).sort()).toEqual(["canvas", "slides"]);
    expect(writes.remove).not.toHaveBeenCalled();
  });

  it("an open tab or a link that names one lands on the page's first tab", async () => {
    const onSelect = vi.fn();
    render(<ViewTabs owner={{ kind: "tag", id: ID, name: "Books" }} activeKey="table" earnsWhiteboard={false} canManage onSelect={onSelect} />);
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("content"));
  });

  it("shows the page itself while the view list is still being read", () => {
    reply.answer = "never";
    const owner = { owner: { kind: "node" as const, id: ID, name: "Reading list" }, canManage: true, hasBoard: false, retiredBoard: false };
    render(<PaneView owner={owner} tag={null} activeKey="table" onOpenNote={() => {}} refresh={async () => {}}><p>the text of the note</p></PaneView>);
    expect(screen.getByText("the text of the note")).toBeInTheDocument();
  });

  // What the reader is typing in must not be mounted again when the list arrives and the tab row picks 「內容」.
  it("the page stays the same element from the list still being read to the first tab", () => {
    reply.answer = "never";
    const owner = { owner: { kind: "node" as const, id: ID, name: "Reading list" }, canManage: true, hasBoard: false, retiredBoard: false };
    const view = (activeKey: string) => (
      <PaneView owner={owner} tag={null} activeKey={activeKey} onOpenNote={() => {}} refresh={async () => {}}><textarea aria-label="body" /></PaneView>
    );
    const { rerender } = render(view("table"));
    const before = screen.getByRole("textbox", { name: "body" });
    rerender(view("content"));
    expect(screen.getByRole("textbox", { name: "body" })).toBe(before);
  });

  it.each(["node", "tag"] as const)("a %s whose list cannot be read and is not kept here lands on its first tab", async (kind) => {
    reply.answer = "fail";
    const onSelect = vi.fn();
    render(<ViewTabs owner={{ kind, id: ID, name: "Books" }} activeKey="table" earnsWhiteboard={false} canManage onSelect={onSelect} />);
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("content"));
  });

  it("a failed read waits for the list kept here before leaving the open tab", async () => {
    reply.answer = "fail";
    kept.list = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return [stored("slides", 1)];
    };
    const onSelect = vi.fn();
    render(<ViewTabs owner={{ kind: "node", id: ID, name: "Books" }} activeKey="slides" earnsWhiteboard={false} canManage onSelect={onSelect} />);
    await waitFor(() => expect(names()).toContain("my slides"));
    expect(onSelect).not.toHaveBeenCalled();
  });
});
