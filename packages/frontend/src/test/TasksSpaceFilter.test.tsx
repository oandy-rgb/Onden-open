// The task page lists every visible task; with two or more spaces a filter
// narrows it to one space (a task is in its own space, else its note's).
// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("../lib/localDb", () => ({
  storeRejectedWrite: async () => ({}), upsertTask: vi.fn(async () => {}), removeTask: vi.fn(async () => {}),
  getPendingWrites: vi.fn(async () => []), addPendingWrite: vi.fn(async () => null), upsertAttribute: vi.fn(async () => null),
}));

import "../modules";
import AppTopbar from "../components/AppTopbar";
import { clearPhoneLayout, setPhoneLayout } from "./phoneMedia";
import TasksMode from "../modules/tasks/TasksMode";
import { bindAccountStorage } from "../lib/accountStorage";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { setAppState } from "../lib/appStore";
import { reads } from "../lib/data";
import { refreshSpaces, resetSpacesForTest, type Space } from "../lib/spaces";
import type { TaskRow } from "../lib/tasks/taskModel";

const space = (id: string, name: string, over: Partial<Space> = {}): Space => ({
  id, name, kind: "shared", is_default: false, owner_actor_id: null, capabilities: {}, permission: "edit", can_manage: false, ...over,
});
const PERSONAL = space("sp-me", "personal", { kind: "personal" });
const SHARED = space("sp-shared", "Club");
const note = (id: string, title: string, space_id: string) =>
  ({ id, title, slug: id, markdown: "", source_type: "manual", node_type: "content", space_id }) as ContentNode;
const TASKS: TaskRow[] = [
  { id: "a", node_id: "mine", title: "我的事", status: "todo" },
  { id: "b", node_id: "club", title: "社團的事", status: "todo" },
  { id: "c", node_id: null, title: "自己空間的事", status: "todo", space_id: "sp-shared" } as TaskRow,
];

function setup() {
  setAppState({ data: { ...noWorkspaceData, nodes: [note("mine", "Mine", "sp-me"), note("club", "Roadmap", "sp-shared")], tasks: TASKS as never } });
  render(<TasksMode online onSelectNode={() => {}} onRefresh={() => {}} onError={() => {}} reminderPermission="unsupported" onEnableReminders={() => {}} />);
  // The tasks with no day are in the calendar's 「待辦」 (a lazy chunk).
  return screen.findByRole("region", { name: /^Anytime/ });
}
async function loadSpaces(spaces: Space[]) {
  vi.spyOn(reads.people, "spaces").mockResolvedValue({ spaces } as never);
  await refreshSpaces();
}

beforeEach(() => { bindAccountStorage("tasks-space-filter", ""); resetSpacesForTest(); });
afterEach(() => { vi.restoreAllMocks(); resetSpacesForTest(); clearPhoneLayout(); });

describe("task page space filter", () => {
  it("is not shown with one space, and lists everything", async () => {
    await loadSpaces([PERSONAL]);
    await setup();
    expect(screen.queryByRole("button", { name: /All spaces/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Spaces" })).toBeNull();
    expect(screen.getAllByText(/的事/)).toHaveLength(3);
  });

  it("lists every task by default; a space unticked in the left column leaves its tasks out, and stays so", async () => {
    await loadSpaces([PERSONAL, SHARED]);
    await setup();
    const group = await screen.findByRole("region", { name: "Spaces" });
    expect(within(group).getAllByRole("checkbox").map((box) => [box.textContent, box.getAttribute("aria-checked")])).toEqual([["Only me", "true"], ["Club", "true"]]);
    expect(screen.getAllByText(/的事/)).toHaveLength(3);
    fireEvent.click(within(group).getByRole("checkbox", { name: "Only me" }));
    await waitFor(() => expect(screen.getAllByText(/的事/)).toHaveLength(2));
    expect(screen.queryByText("我的事")).toBeNull();
    fireEvent.click(within(group).getByRole("checkbox", { name: "Only me" }));
    await waitFor(() => expect(screen.getAllByText(/的事/)).toHaveLength(3));
  });
});

describe("task page space filter on a phone", () => {
  function setupPhone() {
    setPhoneLayout(true);
    setAppState({ data: { ...noWorkspaceData, nodes: [note("mine", "Mine", "sp-me"), note("club", "Roadmap", "sp-shared")], tasks: TASKS as never } });
    return render(<>
      <AppTopbar mode="tasks" setMode={() => {}} onOpenModule={() => {}} onOpenFeature={() => {}} onOpenPalette={() => {}} onOpenMembers={() => {}} onOpenSettings={() => {}} />
      <TasksMode online onSelectNode={() => {}} onRefresh={() => {}} onError={() => {}} reminderPermission="unsupported" onEnableReminders={() => {}} />
    </>);
  }

  const filterSheet = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Filter" }));
    return within(await screen.findByRole("dialog", { name: "Filter" }));
  };

  it("takes no row and no top-bar button: the spaces are in the calendar's filter", async () => {
    await loadSpaces([PERSONAL, SHARED]);
    const { container } = setupPhone();
    const sheet = await filterSheet();
    expect(sheet.getByRole("region", { name: "Spaces" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Filter by space" })).toBeNull();
    expect(container.querySelector(".tasks-mode-header")).toBeNull();
    expect(container.querySelector(".space-filter-note")).toBeNull();
  });

  it("offers no spaces with one space", async () => {
    await loadSpaces([PERSONAL]);
    setupPhone();
    expect((await filterSheet()).queryByRole("region", { name: "Spaces" })).toBeNull();
  });

  it("narrows, says so in a note, and the note clears it", async () => {
    await loadSpaces([PERSONAL, SHARED]);
    const { container } = setupPhone();
    const sheet = await filterSheet();
    fireEvent.click(sheet.getByRole("checkbox", { name: "Only me" }));
    fireEvent.click(sheet.getByRole("button", { name: "Close" }));
    const note = await waitFor(() => { const el = container.querySelector(".space-filter-note"); expect(el).not.toBeNull(); return el!; });
    expect(note).toHaveTextContent("Only: Club");
    const filterButton = screen.getByRole("button", { name: "Filter (filtered)" });
    expect(filterButton).toHaveAttribute("data-action", "filter");
    expect(filterButton.querySelector(".phone-page-head__dot")).not.toBeNull();
    fireEvent.click(note.querySelector("button")!);
    await waitFor(() => expect(container.querySelector(".space-filter-note")).toBeNull());
    expect(screen.getByRole("button", { name: "Filter" }).querySelector(".phone-page-head__dot")).toBeNull();
  });
});
