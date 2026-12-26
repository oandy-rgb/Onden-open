// 「＋」 of a note's title strip, with the real shared hook (collections/useAddView): the kinds
// listed are the same for a note and a tag, choosing one writes the view and
// opens its tab, and no second floating panel appears for a kind that needs none.
// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ViewTabs } from "../components/viewTabs";
import { resetAppState, setAppState } from "../lib/appStore";
import { resetOwnerViews } from "../lib/ownerViews";
import { clearPhoneLayout, setPhoneLayout } from "./phoneMedia";

vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), getPendingWrites: vi.fn(async () => []) }));
const loadChoices = vi.hoisted(() => vi.fn());
vi.mock("../components/collections/useAddView", async (load) => {
  loadChoices();
  return load<typeof import("../components/collections/useAddView")>();
});
const writes = vi.hoisted(() => ({ create: vi.fn(async () => "new-id" as string | null), update: vi.fn(async () => ({ status: "ok" })), remove: vi.fn(async () => {}) }));
vi.mock("../lib/data/domainWriters", async (load) => {
  const actual = await load<typeof import("../lib/data/domainWriters")>();
  return { ...actual, viewWriter: { create: writes.create, update: writes.update, remove: writes.remove } };
});
// Vitest shuffles the tests. Snapshot the initial import before any test opens the menu.
const loadedAtBoot = loadChoices.mock.calls.length;
const NODE = "00000000-0000-4000-8000-00000000a001";
const reply = vi.hoisted(() => ({ views: [] as unknown[], stored: null as Promise<void> | null }));
const OTHER = "00000000-0000-4000-8000-00000000a002";
vi.mock("../lib/api", async (original) => {
  const actual = await original<typeof import("../lib/api")>();
  // Whether the note's content is already a page surface (useAddView), answered when the test says.
  const apiFetch: typeof actual.apiFetch = async (path, init) => {
    if (!reply.stored || !path.includes("/attributes?keys=")) return actual.apiFetch(path, init);
    await reply.stored;
    return new Response("[]", { headers: { "content-type": "application/json" } });
  };
  return { ...actual, apiFetch, api: vi.fn(async (path: string) => {
    if (path === `/api/nodes/${NODE}/views`) return { views: reply.views };
    if (path === `/api/nodes/${OTHER}/views`) return { views: [] };
    throw new Error(`unexpected ${path}`);
  }) };
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  resetAppState(); resetOwnerViews(); reply.views = []; reply.stored = null;
  setAppState((s) => ({ data: { ...s.data, workspace: { ...s.data.workspace, modules: null } } }));
  for (const fn of [writes.create, writes.update, writes.remove]) fn.mockClear();
});
afterEach(() => clearPhoneLayout());

const onSelect = vi.fn();
function Note({ canManage = true, id = NODE, tab = "content" }: { canManage?: boolean; id?: string; tab?: string }) {
  return <ViewTabs owner={{ kind: "node", id, name: "Reading list" }} activeKey={tab} earnsWhiteboard={false} canManage={canManage}
    fields={[{ name: "status", type: "select", options: ["a"] }]} onSelect={onSelect} />;
}
/** Holds the answer to the read 「手寫」 waits for; the returned function gives it. */
function slowRead() {
  let answer!: () => void;
  reply.stored = new Promise<void>((resolve) => { answer = resolve; });
  return answer;
}
const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "Add a view" }));

// The panel loads when it is first opened (ViewTabs), so wait for it.
const panel = async () => within(await screen.findByRole("dialog", { name: "Add a view" }));
const view = (id: string, name: string, layout: string, pin_order = 0) =>
  ({ id, node_id: NODE, name, layout, filters: [], sorts: [], group_by: null, visible_fields: ["title"], layout_config: {}, pin_order });

it("keeps both tab rows ready without loading the choices until one ＋ opens", async () => {
  render(<><Note /><Note /></>);
  const buttons = screen.getAllByRole("button", { name: "Add a view" });
  expect(buttons).toHaveLength(2);
  expect(loadedAtBoot).toBe(0);
  fireEvent.click(buttons[1]!);
  await panel();
  expect(loadChoices).toHaveBeenCalledTimes(1);
  expect(buttons[0]).toHaveAttribute("aria-expanded", "false");
  expect(buttons[1]).toHaveAttribute("aria-expanded", "true");
});

describe.each([["wide", false], ["phone", true]])("＋ on a note (%s)", (_name, phone) => {
  beforeEach(() => { onSelect.mockClear(); setPhoneLayout(phone); });

  it("lists the whiteboard first, then every built-in view, then 簡報", async () => {
    render(<Note />);
    openMenu();
    expect((await panel()).getAllByRole("button").map((el) => el.textContent).slice(0, 6)).toEqual(["Canvas", "Table", "Calendar", "Board", "Cards", "Slides"]);
  });

  it("a table is added at once under its own name and its tab opens", async () => {
    render(<Note />);
    openMenu();
    fireEvent.click((await panel()).getByRole("button", { name: "Table" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ name: "Table", layout: "table", visible_fields: ["title", "status", "updated_at"] })));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("new-id"));
  });

  it("a kind the note already has opens the first such tab and adds nothing", async () => {
    reply.views = [view("t1", "Shelf", "table"), view("t2", "Shelf 2", "table", 1)];
    render(<Note />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));
    openMenu();
    fireEvent.click((await panel()).getByRole("button", { name: /^Table/ }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("t1"));
    expect(writes.create).not.toHaveBeenCalled();
  });

  it("the whiteboard is stored as a canvas view and the Canvas tab opens", async () => {
    render(<Note />);
    openMenu();
    fireEvent.click((await panel()).getByRole("button", { name: "Canvas" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "canvas" })));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("canvas"));
  });

  it("Slides is added as a stored view of layout slides", async () => {
    render(<Note />);
    openMenu();
    fireEvent.click((await panel()).getByRole("button", { name: "Slides" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "slides", name: "Slides" })));
  });

  it("still offers Slides when the workspace's stored module list lacks it (always on)", async () => {
    setAppState((s) => ({ data: { ...s.data, workspace: { ...s.data.workspace, modules: ["canvas"] } } }));
    render(<Note />);
    openMenu();
    expect((await panel()).getByRole("button", { name: /Slides/ })).toBeTruthy();
  });

  it("choosing 手寫 over a slow network: ＋ is busy until it is answered", async () => {
    const answer = slowRead();
    render(<Note />);
    openMenu();
    fireEvent.click((await panel()).getByRole("button", { name: "Handwriting" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add a view" })).toBeDisabled());
    answer();
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("new-id"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add a view" })).toBeEnabled());
  });

  it("choosing 手寫 then going to another note: the view is added, the other note's tab stays", async () => {
    const answer = slowRead();
    const { rerender } = render(<Note />);
    openMenu();
    fireEvent.click((await panel()).getByRole("button", { name: "Handwriting" }));
    rerender(<Note id={OTHER} />);
    answer();
    await waitFor(() => expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "handwriting" })));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add a view" })).toBeEnabled());
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("choosing 手寫 then opening another tab of the same note: the view is added, that tab stays", async () => {
    reply.views = [view("t1", "Shelf", "table")];
    const answer = slowRead();
    const { rerender } = render(<Note />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    openMenu();
    fireEvent.click((await panel()).getByRole("button", { name: "Handwriting" }));
    rerender(<Note tab="t1" />);
    answer();
    await waitFor(() => expect(writes.create).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Add a view" })).toBeEnabled());
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("one note's slow read does not keep another note's ＋ busy, and is still busy on coming back", async () => {
    const answer = slowRead();
    const { rerender } = render(<Note />);
    openMenu();
    fireEvent.click((await panel()).getByRole("button", { name: "Handwriting" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add a view" })).toBeDisabled());
    rerender(<Note id={OTHER} />);
    expect(screen.getByRole("button", { name: "Add a view" })).toBeEnabled();
    rerender(<Note />);
    expect(screen.getByRole("button", { name: "Add a view" })).toBeDisabled();
    answer();
    await waitFor(() => expect(screen.getByRole("button", { name: "Add a view" })).toBeEnabled());
  });

  it("someone who may not change the page's views has no ＋", () => {
    render(<Note canManage={false} />);
    expect(screen.queryByRole("button", { name: "Add a view" })).toBeNull();
  });
});
