import { bindAccountStorage } from "../lib/accountStorage";
import { PREFS, setPref } from "../lib/prefs";
import { SLOW_UNCONFIRMED_MS, reads } from "../lib/data";
import { noteUnconfirmed, setPending, settleUnconfirmed } from "../lib/data/syncStatus";
import { getAppState, setAppState } from "../lib/appStore";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock("../lib/api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/api")>();
  return { ...mod, api: apiMock };
});
vi.mock("../lib/localDb", () => ({
  storeRejectedWrite: async (request: import("../lib/localDb").RejectedRequest, rejection: string) => ({ ...request, id: 901, attempts: 0, rejection }),
  upsertTask: vi.fn(async () => {}),
  removeTask: vi.fn(async () => {}),
  getPendingWrites: vi.fn(async () => []),
  addPendingWrite: vi.fn(async () => null),
  upsertAttribute: vi.fn(async () => null),
}));


// The registry supplies the "tasks" shell feature the page asks about.
import "../modules";
import TasksMode from "../modules/tasks/TasksMode";
import type { TaskRow } from "../lib/tasks/taskModel";
import { showOnlySpace } from "../lib/tasks";
import { resetSpacesForTest } from "../lib/spaces";
import { clearPhoneLayout, setPhoneLayout } from "./phoneMedia";

// A Saturday; the workspace has no zone set, so the browser's zone stands in
// and a noon instant is the same day everywhere.
const NOW = new Date("2026-10-24T12:00:00");

const note = (id: string, title: string) => ({ id, title, node_type: "content", source_type: "manual", slug: id, markdown: "" }) as ContentNode;
const NODES = [note("n1", "週末計畫"), note("n2", "讀書會")];
const TASKS: TaskRow[] = [
  { id: "a", node_id: null, title: "寄信給教授", status: "todo", when_date: "2026-10-24" },
  { id: "b", node_id: "n1", title: "買電池", status: "todo", when_date: "2026-10-20" },
  { id: "c", node_id: null, title: "洗衣服", status: "todo", when_date: "2026-10-24", evening: true },
  { id: "d", node_id: null, title: "交報告", status: "todo", when_date: "2026-11-02", deadline: "2026-10-26" },
  { id: "e", node_id: "n2", title: "澆花", status: "todo", when_date: "2026-10-26", recur: "1w", recur_mode: "after" },
  { id: "f", node_id: null, title: "整理書桌", status: "todo" },
  { id: "g", node_id: null, title: "學吉他", status: "todo", someday: true },
];

async function setup(tasks: TaskRow[] = TASKS) {
  setAppState({ bootstrapped: true, data: { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "ws" }, nodes: NODES, tasks: tasks as never } });
  const onError = vi.fn();
  const onSelectNode = vi.fn();
  render(<TasksMode online onSelectNode={onSelectNode} onRefresh={() => {}} onError={onError} reminderPermission="unsupported" onEnableReminders={() => {}} />);
  await screen.findByRole("region", { name: "Task calendar" });
  return { onError, onSelectNode };
}

const patches = () => apiMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PATCH")
  .map(([path, init]) => [path, JSON.parse((init as RequestInit).body as string)] as const);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  bindAccountStorage("unit-test-account", "");
  // About today and 「待辦」: one day's grid (a wide screen opens on the week unless this browser chose otherwise).
  setPref(PREFS.tasksCalendarView, "day");
  setPending(0);
  setAppState({ toasts: [] });
  apiMock.mockReset();
  apiMock.mockResolvedValue({});
});
afterEach(() => vi.useRealTimers());

describe("the page is a calendar with 「待辦」", () => {
  it("has no tabs on a wide screen; 待辦 groups what could go on today, any time (a later day's untimed ones too) and someday", async () => {
    await setup();
    // The phone's 一天｜行事曆 tabs are not here; the right panel's are 待辦｜日記.
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["To do5", "Journal"]);
    const todo = screen.getByRole("region", { name: "To do" });
    expect(within(todo).getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual(["Can go on today · 1", "Anytime · 3", "Someday · 1"]);
    expect(within(screen.getByRole("region", { name: "Can go on today · 1" })).getByText("買電池")).toBeInTheDocument(); // 10/20: late
    // 隨時: no day first, then a later day's with no time, its day on the row (業主 2026-12-13「直接放到隨時」).
    const anytime = screen.getByRole("region", { name: "Anytime · 3" });
    expect([...anytime.querySelectorAll(".tk-title")].map((el) => el.textContent)).toEqual(["整理書桌", "澆花", "交報告"]);
    expect(within(screen.getByRole("region", { name: "Someday · 1" })).getByText("學吉他")).toBeInTheDocument();
    // Today's: on the calendar's 「這天要做」, not in 待辦.
    expect(within(todo).queryByText("寄信給教授")).toBeNull();
  });

  it("a task waiting on someone whose day has passed is still in 待辦, not offered for today", async () => {
    await setup([...TASKS, { id: "w", node_id: null, title: "等老師回信", status: "waiting", when_date: "2026-10-20" }]);
    const anytime = screen.getByRole("region", { name: "Anytime · 4" });
    expect(within(anytime).getByRole("button", { name: "See all ›" })).toBeInTheDocument();
    fireEvent.click(within(anytime).getByRole("button", { name: "See all ›" }));
    expect(within(anytime).getByText("等老師回信")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Can go on today · 1" })).queryByText("等老師回信")).toBeNull();
  });

  it("a waiting task ticked under 隨時 stays there, struck through", async () => {
    await setup([...TASKS, { id: "w", node_id: null, title: "等老師回信", status: "waiting", when_date: "2026-10-20" }]);
    fireEvent.click(within(screen.getByRole("region", { name: "Anytime · 4" })).getByRole("button", { name: "See all ›" }));
    await act(async () => { fireEvent.click(within(screen.getByRole("region", { name: "Anytime · 4" })).getByRole("checkbox", { name: /等老師回信/ })); });
    expect(within(screen.getByRole("region", { name: "Anytime · 4" })).getByText("等老師回信")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Can go on today · 1" })).queryByText("等老師回信")).toBeNull();
  });

  it("today's tasks with no time are 「這天要做」 on the grid, listed when it is opened", async () => {
    await setup();
    const grid = screen.getByTestId("day-timeline");
    fireEvent.click(within(grid).getByRole("button", { name: "To do this day 2" }));
    const list = within(grid).getByRole("list", { name: /^To do on / });
    expect(within(list).getByText("寄信給教授")).toBeInTheDocument();
    expect(within(list).getByText("洗衣服")).toBeInTheDocument();
  });

  it("a task due soon that is also any time is listed once, under 「可以排進今天的」", async () => {
    await setup([{ id: "x", node_id: null, title: "交作業", status: "todo", deadline: "2026-10-25" }]);
    expect(screen.getAllByText("交作業")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Can go on today · 1" })).getByText("交作業")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /^Anytime/ })).toBeNull();
  });
});

describe("TaskRow, three sources", () => {
  it("a standalone task, a task in a note and a recurring one all draw the same row", async () => {
    await setup([...TASKS, { id: "s", node_id: null, title: "寄明信片", status: "todo", deadline: "2026-10-25" }, { id: "w", node_id: "n2", title: "倒垃圾", status: "todo", recur: "1w", recur_mode: "after" }]);
    const standalone = screen.getByText("寄明信片", { selector: ".tk-title" }).closest("li")!;
    const inNote = screen.getByText("買電池").closest("li")!;
    for (const row of [standalone, inNote]) {
      expect(within(row).getByRole("checkbox")).toBeInTheDocument();
      expect(row.querySelector(".tk-main")).not.toBeNull();
    }
    expect(within(standalone).queryByText(/週末計畫/)).toBeNull();
    expect(within(inNote).getByText("From 週末計畫")).toBeInTheDocument();
    // a past day reads as late
    expect(within(inNote).getByText("Left over from Tue.")).toBeInTheDocument();
    // deadline: solid within two days
    expect(within(standalone).getByText(/Due/)).toHaveClass("tk-chip--deadline-soon");
    const water = screen.getByText("倒垃圾").closest("li")!;
    expect(within(water).getByText(/\(from completion\)/)).toHaveClass("tk-chip--recur");
  });

  it("the checkbox and the pills are at least 44px in CSS terms", () => {
    const css = readFileSync("src/modules/tasks/tasks.css", "utf8");
    expect(css).toMatch(/\.tk-box\s*\{[^}]*width:\s*44px/);
    expect(css).toMatch(/\.tk-pill\s*\{[^}]*min-height:\s*(44px|var\(--ac-tap\))/);
  });
});

describe("what the page says about its calendar", () => {
  const space = (id: string, name: string, kind: "personal" | "shared") => ({ id, name, kind, is_default: kind === "shared", owner_actor_id: null, capabilities: {}, permission: "write", can_manage: true });
  beforeEach(() => {
    setPhoneLayout(true);
    resetSpacesForTest();
    vi.spyOn(reads.people, "spaces").mockResolvedValue({ spaces: [space("me", "我的抽屜", "personal"), space("all", "大家", "shared")] } as never);
  });
  afterEach(() => { clearPhoneLayout(); vi.restoreAllMocks(); resetSpacesForTest(); act(() => showOnlySpace([], null)); });

  it("on a phone 「只看：…」 is under the page's head on both tabs, never above it", async () => {
    await setup();
    act(() => showOnlySpace(["me", "all"], "me"));
    const none = { items: [] };
    apiMock.mockResolvedValue({ buckets: { created: none, edited: none } }); // 日記 reads what the day changed
    for (const tab of ["Calendar view", "Journal"]) {
      fireEvent.click(await screen.findByRole("tab", { name: tab }));
      const line = await screen.findByRole("button", { name: /Show every space again/ });
      const head = document.querySelector(".phone-page-head")!;
      expect(head.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(line.compareDocumentPosition(document.querySelector(".cal-nav")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: /Show every space again/ }));
    expect(screen.queryByRole("button", { name: /Show every space again/ })).toBeNull();
  });
});

describe("unconfirmed task changes", () => {
  it("shows one quiet line only for a slow save, never for an unrelated write or an offline queue", async () => {
    await setup();
    act(() => setAppState({ bootstrapped: true, online: true }));
    vi.useFakeTimers();
    const pending = (id: string, path = `/api/tasks/${id}`) => noteUnconfirmed({ idemKey: id, path, method: "PATCH", body: "{}" });
    const line = () => screen.queryByText("Waiting for changes to be confirmed…");
    try {
      act(() => { pending("tag", "/api/tags/one"); pending("a"); });
      act(() => { vi.advanceTimersByTime(SLOW_UNCONFIRMED_MS - 1); });
      expect(line()).toBeNull();
      act(() => settleUnconfirmed("a"));
      act(() => { vi.advanceTimersByTime(SLOW_UNCONFIRMED_MS); });
      expect(line()).toBeNull();

      act(() => { pending("b"); pending("c"); });
      act(() => { vi.advanceTimersByTime(SLOW_UNCONFIRMED_MS); });
      expect(line()).toHaveAttribute("role", "status");
      expect(line()?.closest(".tasks-page")).not.toBeNull();
      act(() => setAppState({ online: false }));
      expect(line()).toBeNull();
      act(() => setAppState({ online: true }));
      expect(line()).toBeVisible();
      act(() => settleUnconfirmed("b"));
      expect(line()).toBeVisible();
      act(() => settleUnconfirmed("c"));
      expect(line()).toBeNull();
    } finally {
      act(() => { for (const key of ["tag", "a", "b", "c"]) settleUnconfirmed(key); });
    }
  });
});

describe("completing", () => {
  it("a retained row reflects a reopened task and the next tick completes it", async () => {
    await setup();
    fireEvent.click(screen.getByLabelText("Mark 買電池 done"));
    await waitFor(() => expect(screen.getByLabelText("Reopen 買電池")).toBeChecked());
    await waitFor(() => expect(getAppState().toasts.length).toBe(1));
    act(() => setAppState({ data: { ...getAppState().data, tasks: TASKS as never } }));
    const checkbox = screen.getByLabelText("Mark 買電池 done");
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);
    await waitFor(() => expect(patches()).toEqual([
      ["/api/tasks/b", { status: "done" }], ["/api/tasks/b", { status: "done" }],
    ]));
  });

  it("strikes the row through, says the note line is ticked too, and undo reopens it", async () => {
    await setup();
    fireEvent.click(screen.getByLabelText("Mark 買電池 done"));
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/b", expect.objectContaining({ status: "done" })]));
    // stays on the page, struck through
    const row = screen.getByText("買電池").closest("li")!;
    expect(row).toHaveClass("tk-row--done");
    const toast = getAppState().toasts.at(-1)!;
    expect(toast.message).toBe("Done “買電池”; the line in “週末計畫” is ticked too");
    toast.action!.onClick();
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/b", { status: "todo" }]));
    await waitFor(() => expect(screen.getByText("買電池").closest("li")).not.toHaveClass("tk-row--done"));
  });

  it("a repeating task says when the next one comes", async () => {
    await setup([{ id: "e", node_id: "n2", title: "澆花", status: "todo", when_date: "2026-10-20", recur: "1w", recur_mode: "after" }]);
    fireEvent.click(screen.getByLabelText("Mark 澆花 done"));
    await waitFor(() => expect(getAppState().toasts.length).toBe(1));
    expect(getAppState().toasts[0]!.message).toMatch(/^Done “澆花”\. Next: /);
  });

  it("a refused write keeps the row open and reports once", async () => {
    apiMock.mockRejectedValue(new (await import("../lib/api")).ApiError(403, JSON.stringify({ error: "forbidden", detail: "no" })));
    const { onError } = await setup();
    fireEvent.click(screen.getByLabelText("Mark 整理書桌 done"));
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(getAppState().toasts).toEqual([]);
    expect(screen.getByText("整理書桌", { selector: ".tk-title" }).closest("li")).not.toHaveClass("tk-row--done");
  });
});

describe("settings sheet", () => {
  const open = (title: string) => fireEvent.click(screen.getByLabelText(`Edit ${title}`));
  const more = (item: string) => {
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: item }));
  };

  it("says where the task lives and offers the right footer for each source", async () => {
    await setup();
    open("買電池");
    // Where it was written is the way to its note: no second 「開啟筆記」 button.
    expect(screen.getByRole("button", { name: "From 週末計畫" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open note" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: "Take out of note" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Write details" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Task title" }), { key: "Escape" });
  });

  it("a standalone task can open its own content", async () => {
    const { onSelectNode } = await setup();
    open("整理書桌");
    more("Write details");
    expect(onSelectNode).toHaveBeenCalledWith("f");
  });

  it("a day picked for a task with none writes the three fields; with a later day and no time it stays under 隨時, saying the day", async () => {
    await setup();
    open("整理書桌");
    fireEvent.click(within(screen.getByRole("region", { name: "Time" })).getByRole("button", { name: "Tomorrow" }));
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/f", {
      when_date: "2026-10-25", evening: false, someday: false,
    }]));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Task title" }), { key: "Escape" });
    await waitFor(() => expect(screen.getByText("整理書桌", { selector: ".tk-title" }).closest("li")).toHaveTextContent("Tomorrow"));
  });

  it("someday moves a task to the 某天 group of 待辦", async () => {
    await setup();
    open("整理書桌");
    more("Shelve for now");
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/f", { when_date: null, evening: false, someday: true }]));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Someday · 2" })).getByText("整理書桌", { selector: ".tk-title" })).toBeInTheDocument());
  });

  it("sets deadline, repeat and its counting mode, and reminder", async () => {
    await setup();
    open("整理書桌");
    // Each setting is one row: grey 「Not set」 until it has a value, its choices under it once opened.
    const row = (name: string) => within(screen.getByRole("group", { name }));
    const openRow = (name: string) => fireEvent.click(row(name).getAllByRole("button")[0]!);
    expect(row("Deadline").getByText("Not set")).toBeInTheDocument();
    expect(row("Deadline").queryByRole("button", { name: "Tomorrow" })).toBeNull();
    // No day and no deadline yet: 「that morning」 would not say which morning.
    openRow("Reminder");
    expect(row("Reminder").queryByRole("button", { name: "That morning, 9:00" })).toBeNull();
    openRow("Deadline");
    expect(row("Reminder").queryByRole("button", { name: "Pick a time…" })).toBeNull(); // one row open at a time
    const deadline = row("Deadline");
    fireEvent.click(deadline.getByRole("button", { name: "Tomorrow" }));
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/f", { deadline: "2026-10-25" }]));
    await waitFor(() => expect(row("Deadline").getByText("Tomorrow")).toBeInTheDocument());
    expect(row("Deadline").queryByRole("button", { name: "Today" })).toBeNull(); // a ready-made choice closes its row
    // The repeat rule sits with the times, under the day's hours.
    fireEvent.click(within(screen.getByRole("region", { name: "Time" })).getByRole("button", { name: "Other" }));
    await screen.findByRole("group", { name: "Repeat" });
    openRow("Repeat");
    fireEvent.click(row("Repeat").getByRole("button", { name: "Every week" }));
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/f", { recur: "1w" }]));
    // the counting-mode group only appears once a rule is set
    fireEvent.click(await screen.findByRole("button", { name: "From completion" }));
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/f", { recur_mode: "after" }]));
    openRow("Reminder");
    fireEvent.click(row("Reminder").getByRole("button", { name: "That morning, 9:00" }));
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/f", { remind_at: "2026-10-25T09:00" }]));
  });

  it("renames the task on blur but ignores an empty title", async () => {
    await setup();
    open("整理書桌");
    const title = screen.getByRole("textbox", { name: "Task title" });
    fireEvent.change(title, { target: { value: "" } });
    fireEvent.blur(title);
    expect(title).toHaveValue("整理書桌");
    fireEvent.change(title, { target: { value: "整理房間" } });
    fireEvent.blur(title);
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/f", { title: "整理房間" }]));
  });

  it("the ✕ only closes the sheet: the task is not finished", async () => {
    await setup();
    open("整理書桌");
    const before = patches().length;
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(patches()).toHaveLength(before);
  });

  it("the ✕ keeps a title typed but not yet left: it is saved as the sheet closes", async () => {
    await setup();
    open("整理書桌");
    fireEvent.change(screen.getByRole("textbox", { name: "Task title" }), { target: { value: "整理房間" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/f", { title: "整理房間" }]));
  });

  it("the 「Mark as done」 circle finishes the task and closes the sheet", async () => {
    await setup();
    open("整理書桌");
    fireEvent.click(screen.getByRole("button", { name: "Mark as done" }));
    await waitFor(() => expect(patches()).toContainEqual(["/api/tasks/f", { status: "done" }]));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
