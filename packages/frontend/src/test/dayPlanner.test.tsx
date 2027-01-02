// The Tasks page as a calendar (modules/daily/day/DayPane, mounted by modules/tasks/TasksMode; issue #2513):
// a phone's 行事曆｜日記 (天, the narrow week, the month, 待辦 at the bottom), a wide screen's month and 待辦 on
// the left with 一天｜3 天｜週｜月, and 待辦's 可以排進今天的 (late and due-soon tasks, with their own buttons).
// The grid's gestures are dayPlanning.test.tsx and timelineBlockDrag.test.tsx; the Journal page is journalScreen.test.tsx.

// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const sendOrQueue = vi.fn();
vi.mock("../lib/data/writeQueue", async (original) => ({
  ...await original<typeof import("../lib/data/writeQueue")>(),
  submitWrite: async (r: { method: string; path: string; body: string | null }) => {
    const value = await sendOrQueue(r.method, r.path, r.body);
    return value === undefined ? { status: "queued" } : { status: "accepted", where: "server", value };
  },
}));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  upsertNode: async () => {}, removeNode: async () => {}, upsertAttribute: async () => {}, upsertTask: async () => {}, removeTask: async () => {},
  loadBootstrapRelations: async () => ({ edges: [], pointers: [], tasks: [], suggestions: [], graph_positions: [] }),
  loadAttributePage: async () => ({ rows: [], next: null }),
}));
vi.mock("../lib/data", async (original) => {
  const real = await original<typeof import("../lib/data")>();
  const { dayLensOf } = await import("./helpers/dayLens");
  return { ...real, reads: { ...real.reads, workspace: { ...real.reads.workspace, dayLens: async (date: string) => dayLensOf(date) } } };
});

import "../modules";
import TasksMode from "../modules/tasks/TasksMode";
import MobileNav from "../components/MobileNav";
import { viewShownAs } from "../modules";
import type { ContentNode, NodeTask } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState, setAppState, setData } from "../lib/appStore";
import { addDays, todayId } from "../lib/localDate";
import * as paneSize from "../hooks/usePaneSize";
import { PREFS, getPref, setPref } from "../lib/prefs";
import { forgetPickedDay } from "../modules/daily/pickedDay";
import { clearPhoneLayout } from "./phoneMedia";
import { HOUR_PX } from "../modules/daily/day/timeGridLayout";
import { SCHEDULE_ATTR } from "@onden/markdown/note-schedule";
import { useShownPageColumns } from "../lib/pageColumns";
import { PaneCommandsActive } from "../lib/paneCommands";
import { dayIdLabel } from "../lib/timeLabels";
import { weekDays, weekRangeLabel } from "../modules/daily/day/DayStrip";

/** On a phone's 天, press a day of the week row (it has no ‹ ›). */
const pressDay = (day: string) => fireEvent.click(within(screen.getByRole("group", { name: weekRangeLabel(day) })).getByRole("button", { name: new RegExp(` ${dayIdLabel(day, "monthDay")}(?!\\d)`) }));
const neighbour = (day: string) => weekDays(day).find((d) => d !== day)!;

const today = todayId();
/** A day `n` days from today that this month's board shows: near the month's end that is before today, since days on may
 *  lie past the last week it draws. */
const dayInMonth = (n: number): string => addDays(today, Number(today.slice(8)) > 15 ? -n : n);
const note = (id: string, extra: Partial<ContentNode> = {}): ContentNode => ({
  id, title: id, slug: id, markdown: "", source_type: "manual", node_type: "content", ...extra,
});
const taskRow = (id: string, when: string | null, extra: Partial<NodeTask> & { time?: string } = {}): NodeTask => ({ id, node_id: `n-${id}`, title: id, status: "todo", when_date: when, due_date: when, ...extra });
const patches = () => sendOrQueue.mock.calls.filter(([m]) => m === "PATCH").map(([, p, b]) => [p, JSON.parse(b as string)]);
const seed = (tasks: NodeTask[], modules = ["daily", "tasks"]) =>
  setData((s) => ({ ...s, workspace: { ...s.workspace, id: "ws", modules }, nodes: tasks.map((t) => note(`n-${t.id}`, { title: `note of ${t.title}` })), tasks }));
const renderTasks = () => render(<><TopCells /><TasksMode online onSelectNode={vi.fn()} onRefresh={() => {}} onError={vi.fn()} reminderPermission="unsupported" onEnableReminders={() => {}} /></>);
/** What the shell's top bar would draw: a button for each column the page handed it. */
function TopCells() {
  const page = useShownPageColumns();
  return <nav aria-label="Top bar">{[page?.left, page?.right].map((column) => column && <button key={column.label} aria-pressed={column.open} onClick={column.toggle}>{column.label}</button>)}</nav>;
}
const topCells = () => within(screen.getByRole("navigation", { name: "Top bar" }));
// The calendar is a lazy chunk: wait for it.
const planner = () => screen.findByRole("region", { name: "Task calendar" });
/** A phone: held upright (≤600 and portrait) or turned sideways (only the ≤900 layout). */
function setPhone(upright: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query === "(max-width: 900px)" || (upright && query.includes("orientation: portrait")),
    media: query, addEventListener: () => {}, removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}
const dropOn = (target: Element, id: string, clientY = 0) => {
  const event = createEvent.drop(target, { dataTransfer: { getData: () => id, setData: () => {}, types: ["text/x-onden-task"] } });
  Object.defineProperty(event, "clientY", { value: clientY });
  fireEvent(target, event);
};

beforeEach(() => {
  resetAppState({ bootstrapped: true });
  sendOrQueue.mockReset().mockResolvedValue(undefined);
  bindAccountStorage("day-planner-test", "");
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => clearPhoneLayout());

it("a narrow desktop pane opens a linked journal without changing the wide panel preference", async () => {
  seed([]);
  const size = vi.spyOn(paneSize, "usePaneSize").mockReturnValue({ size: "narrow", ref: () => {} });
  try {
    setPref(PREFS.tasksPanelTab, "journal");
    setPref(PREFS.tasksTodoShown, "1");
    renderTasks();
    const pane = await planner();
    expect(within(pane).getByRole("tab", { name: "Journal", selected: true })).toBeTruthy();
    await userEvent.click(within(pane).getByRole("button", { name: "Hide the side panel" }));
    expect(within(pane).queryByRole("complementary")).toBeNull();
    expect(getPref(PREFS.tasksTodoShown)).toBe("1");
  } finally {
    size.mockRestore();
  }
});

describe("the Tasks page as a calendar, wide screen", () => {
  it("is laid out like Google Calendar: 新增任務 and the month on the left, the week in the middle, 待辦 on the right, no tabs", async () => {
    seed([taskRow("walk", today), taskRow("call", today, { time: "23:00" })]);
    const { container } = renderTasks();
    const pane = await planner();
    expect(container.querySelector(".tasks-mode-header")).toBeNull();
    const side = within(pane).getByRole("complementary", { name: "Month and to do" });
    expect(within(side).getByRole("button", { name: "Add task" })).toBeTruthy();
    expect(within(pane).getAllByRole("radio").map((r) => r.textContent)).toEqual(["One day", "3 days", "Week", "Month"]);
    expect(within(pane).getByRole("radio", { name: "Week" }).getAttribute("aria-checked")).toBe("true");
    expect(container.querySelectorAll("[data-grid-day]")).toHaveLength(7);
    expect(screen.queryByRole("tab", { name: "One day" })).toBeNull();
    expect(within(within(pane).getByRole("complementary", { name: "Side panel" })).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["To do0", "Journal"]);
    expect(within(pane).getByRole("separator", { name: "Now" })).toBeTruthy();
    expect(screen.getAllByText("call")).toHaveLength(1);
    await userEvent.click(within(pane).getByRole("radio", { name: "One day" }));
    expect(screen.getAllByRole("button", { name: "Start focus on call" })).toHaveLength(1);
  });

  it("the top bar's two buttons fold the left column and the right panel (待辦｜日記), and they stay as they were left", async () => {
    seed([taskRow("loose", null, { due_date: null })]);
    const first = renderTasks();
    const pane = await planner();
    // The page has no buttons of its own for these: the top bar's do the job.
    expect(within(pane).queryByRole("button", { name: /side panel/i })).toBeNull();
    await userEvent.click(topCells().getByRole("button", { name: "Side panel" }));
    await userEvent.click(topCells().getByRole("button", { name: "Calendar and filters" }));
    expect(within(pane).queryByRole("region", { name: "To do" })).toBeNull();
    expect(within(pane).queryByRole("complementary", { name: "Month and to do" })).toBeNull();
    // 「新增任務」 stays in reach, on the calendar's bar.
    expect(within(pane).getByRole("button", { name: "Add task" })).toBeTruthy();
    first.unmount();
    renderTasks();
    const again = await planner();
    expect(within(again).queryByRole("complementary")).toBeNull();
    expect(topCells().getByRole("button", { name: "Calendar and filters" }).getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(topCells().getByRole("button", { name: "Side panel" }));
    expect(within(within(again).getByRole("region", { name: "To do" })).getByText("loose")).toBeTruthy();
    await userEvent.click(topCells().getByRole("button", { name: "Calendar and filters" }));
    expect(within(again).getByRole("complementary", { name: "Month and to do" })).toBeTruthy();
    // The notes page's own two preferences are not touched.
    expect([getPref(PREFS.sidebarCollapsed), getPref(PREFS.inspectorOpen)]).toEqual([null, null]);
  });

  it("the pane not in use, and a narrow pane, hand the top bar nothing", async () => {
    seed([]);
    const page = (active: boolean) => <><TopCells /><PaneCommandsActive.Provider value={active}>
      <TasksMode online onSelectNode={vi.fn()} onRefresh={() => {}} onError={vi.fn()} reminderPermission="unsupported" onEnableReminders={() => {}} />
    </PaneCommandsActive.Provider></>;
    const view = render(page(false));
    await planner();
    expect(topCells().queryAllByRole("button")).toHaveLength(0);
    view.rerender(page(true));
    expect(topCells().getAllByRole("button")).toHaveLength(2);
    const size = vi.spyOn(paneSize, "usePaneSize").mockReturnValue({ size: "narrow", ref: () => {} });
    try {
      // A fresh mount: the stand-in for usePaneSize does not call the hooks the real one does.
      view.unmount();
      render(page(true));
      expect(topCells().queryAllByRole("button")).toHaveLength(0);
      expect(screen.getByRole("button", { name: "Side panel" })).toBeTruthy();
    } finally {
      size.mockRestore();
    }
  });

  it("「日記」 shows the day being looked at: its note in full (a tap opens it), and follows the day chosen on the month", async () => {
    const day = dayInMonth(1);
    seed([]);
    setData((s) => ({ ...s, nodes: [...s.nodes, note("day-y", { title: day, markdown: "那天去了 DevFest" })] }));
    const onSelectNode = vi.fn();
    render(<TasksMode online onSelectNode={onSelectNode} onRefresh={() => {}} onError={vi.fn()} reminderPermission="unsupported" onEnableReminders={() => {}} />);
    const pane = await planner();
    const side = within(pane).getByRole("complementary", { name: "Side panel" });
    await userEvent.click(within(side).getByRole("tab", { name: "Journal" }));
    // Today has no note: one line to start it.
    expect(within(side).getByRole("button", { name: "Write something…" })).toBeTruthy();
    // The day beside it, picked on the month: its words.
    const month = within(pane).getByRole("complementary", { name: "Month and to do" });
    await userEvent.click(within(month).getByRole("gridcell", { name: (name) => name.startsWith(dayIdLabel(day)) }));
    const words = await within(side).findByText("那天去了 DevFest");
    await userEvent.click(words);
    expect(onSelectNode).toHaveBeenCalledWith("day-y");
  });

  it("the left column's 「我的」 leaves out what is unticked: tasks, the 到期 ones", async () => {
    seed([taskRow("call", today, { time: "09:00", until: "10:00" }), taskRow("report", null, { due_date: null, deadline: today })]);
    const { container } = renderTasks();
    const pane = await planner();
    const mine = within(pane).getByRole("region", { name: "Mine" });
    expect(within(mine).getAllByRole("checkbox").map((box) => box.textContent)).toEqual(["Tasks", "Focus records", "Due"]);
    expect(container.querySelector(".day-block")!.textContent).toContain("call");
    expect(screen.getAllByRole("list", { name: /^Due on / }).some((list) => within(list).queryByText("report"))).toBe(true);
    fireEvent.click(within(mine).getByRole("checkbox", { name: "Tasks" }));
    expect(container.querySelector(".day-block")).toBeNull();
    fireEvent.click(within(mine).getByRole("checkbox", { name: "Due" }));
    expect(screen.queryByRole("list", { name: /^Due on / })).toBeNull();
    expect(within(mine).getByRole("checkbox", { name: "Tasks" }).getAttribute("aria-checked")).toBe("false");
  });

  it("a course note's class times are blocks on their weekday; a tap opens the note; 「上課」 hides them", async () => {
    const weekday = ((new Date(`${today}T12:00:00`).getDay() + 6) % 7) + 1;
    const schedule = JSON.stringify({ slots: [{ id: "s1", weekday, start: "10:10", end: "12:00" }] });
    seed([]);
    setData((s) => ({ ...s, nodes: [...s.nodes, note("algo", { title: "演算法", attrs: { [SCHEDULE_ATTR.schedule]: schedule } })] }));
    const onSelectNode = vi.fn();
    const { container } = render(<TasksMode online onSelectNode={onSelectNode} onRefresh={() => {}} onError={vi.fn()} reminderPermission="unsupported" onEnableReminders={() => {}} />);
    const pane = await planner();
    const column = container.querySelector<HTMLElement>(`[data-grid-day="${today}"]`)!;
    const block = within(column).getByRole("button", { name: "Class 演算法, 10:10–12:00" });
    fireEvent.click(block);
    expect(onSelectNode).toHaveBeenCalledWith("algo");
    fireEvent.click(within(within(pane).getByRole("region", { name: "Mine" })).getByRole("checkbox", { name: "Classes" }));
    expect(within(column).queryByRole("button", { name: /^Class / })).toBeNull();
  });

  it("a 待辦 task that already has a time keeps its length when carried to another hour", async () => {
    const yesterday = addDays(today, -1);
    seed([taskRow("late", yesterday, { time: "22:00", until: "23:00" })]);
    const { container } = renderTasks();
    await planner();
    const column = container.querySelector(`[data-grid-day="${today}"]`)!;
    dropOn(column, "late", (9 * 60 * HOUR_PX) / 60);
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/late", { time: "09:00", until: "10:00", when_date: today, someday: null }]]));
  });

  it("week is the same grid with seven columns; a task dropped on a column at 14:00 gets that day and time", async () => {
    seed([taskRow("loose", null, { due_date: null })]);
    const { container } = renderTasks();
    await userEvent.click(await screen.findByRole("radio", { name: "Week" }));
    const columns = container.querySelectorAll("[data-grid-day]");
    expect(columns).toHaveLength(7);
    const day = columns[3]!.getAttribute("data-grid-day")!;
    dropOn(columns[3]!, "loose", (14 * 60 * HOUR_PX) / 60);
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/loose", { time: "14:00", until: "14:30", when_date: day, someday: null }]]));
  });

  it("「排到今天」 in 待辦 plans a task without dragging", async () => {
    seed([taskRow("loose", null, { due_date: null })]);
    renderTasks();
    await userEvent.click(within(await planner()).getByRole("button", { name: "Plan loose for today" }));
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/loose", expect.objectContaining({ when_date: today })]]));
  });

  it("a day's heading on the week opens that day alone, and 「今天」 returns", async () => {
    seed([]);
    const { container } = renderTasks();
    await userEvent.click(await screen.findByRole("radio", { name: "3 days" }));
    const later = addDays(today, 2);
    await userEvent.click(container.querySelectorAll<HTMLElement>(".tg-day-name")[2]!);
    expect([...container.querySelectorAll("[data-grid-day]")].map((el) => el.getAttribute("data-grid-day"))).toEqual([later]);
    expect(within(screen.getByRole("radiogroup", { name: "How many days" })).getByRole("radio", { name: "One day" }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Next day" }));
    await userEvent.click(screen.getByRole("button", { name: "Today" }));
    expect([...container.querySelectorAll("[data-grid-day]")].map((el) => el.getAttribute("data-grid-day"))).toEqual([today]);
  });

  it("the month says what is due in each day (two lines, then +N); a task dropped on a day is planned for it, with no time", async () => {
    const day = dayInMonth(3);
    seed([
      ...["r1", "r2", "r3"].map((id) => taskRow(id, null, { due_date: null, deadline: day })),
      taskRow("loose", null, { due_date: null }),
    ]);
    const { container } = renderTasks();
    await userEvent.click(await screen.findByRole("radio", { name: "Month" }));
    const cell = container.querySelector<HTMLElement>(`.month-board [data-day="${day}"]`)!;
    expect([...cell.querySelectorAll(".month-board-line")].map((el) => el.textContent)).toEqual(["r1", "r2"]);
    expect(cell.querySelector(".month-board-more")!.textContent).toBe("+1");
    expect(cell.getAttribute("aria-label")).toContain("r3");
    // A day with nothing due has no lines (the control).
    expect(container.querySelector(`.month-board [data-day="${addDays(day, 1)}"] .month-board-line`)).toBeNull();
    dropOn(cell, "loose");
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/loose", { when_date: day, someday: null }]]));
  });

  it("a task that already has a day, dropped on a month day: only the date changes (time kept), told without a raw date, and 復原 gives the old day back; a done task stays", async () => {
    const day = dayInMonth(3);
    seed([taskRow("dated", today, { time: "10:00" }), taskRow("finished", today, { status: "done" })]);
    const { container } = renderTasks();
    await userEvent.click(await screen.findByRole("radio", { name: "Month" }));
    const cell = container.querySelector<HTMLElement>(`.month-board [data-day="${day}"]`)!;
    dropOn(cell, "finished");
    dropOn(cell, "dated");
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/dated", { when_date: day, someday: null }]]));
    const toast = getAppState().toasts.find((entry) => entry.action)!;
    expect(toast.message).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    act(() => toast.action!.onClick());
    await waitFor(() => expect(patches()).toEqual([
      ["/api/tasks/dated", { when_date: day, someday: null }],
      ["/api/tasks/dated", { when_date: today, someday: null }],
    ]));
  });

  it("is not there while the tasks module is off", () => {
    seed([], ["daily"]);
    const { container } = renderTasks();
    expect(container.querySelector(".day-pane")).toBeNull();
  });

  it("works while the daily-notes module is off", async () => {
    seed([taskRow("walk", today)], ["tasks"]);
    renderTasks();
    const pane = await planner();
    expect(within(pane).getByTestId("day-timeline")).toBeTruthy();
  });
});

describe("the Tasks page as a calendar, on a phone", () => {
  const choosePhoneSpan = async (name: "Day" | "Week" | "Month") => {
    fireEvent.click(screen.getByRole("button", { name: "Day, week or month" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name }));
  };
  it("a phone's 日記 tab is the day's journal, with ‹ › for the day and no grid", async () => {
    setPhone(true);
    seed([]);
    const { container } = renderTasks();
    await planner();
    await userEvent.click(screen.getByRole("tab", { name: "Journal" }));
    expect(container.querySelector("[data-grid-day]")).toBeNull();
    expect(screen.getByRole("button", { name: "Write something…" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Next day" }));
    expect(screen.getByRole("region", { name: `Journal of ${dayIdLabel(addDays(today, 1), "long")}` })).toBeTruthy();
  });

  it("天 is one day with 待辦 one line at the bottom until tapped (the old four tabs are gone)", async () => {
    setPhone(true);
    seed([taskRow("walk", today), taskRow("loose", null, { due_date: null })]);
    const { container } = renderTasks();
    await planner();
    expect(screen.queryByRole("tab", { name: /Coming up|Anytime|Someday/ })).toBeNull();
    expect(container.querySelectorAll("[data-grid-day]")).toHaveLength(1);
    expect(screen.queryByRole("radiogroup", { name: "How many days" })).toBeNull();
    const todo = screen.getByRole("region", { name: "To do" });
    expect(screen.getByText("loose")).not.toBeVisible();
    await userEvent.click(within(todo).getByRole("button", { name: /^To do/ }));
    expect(screen.getByText("loose")).toBeVisible();
    // The week row changes the day; there are no ‹ › beside it.
    expect(screen.queryByRole("button", { name: "Next day" })).toBeNull();
    pressDay(neighbour(today));
    expect(container.querySelector("[data-grid-day]")!.getAttribute("data-grid-day")).toBe(neighbour(today));
  });

  it("待辦 has three heights; Esc goes down one at a time, then does nothing more; only open or not is remembered", async () => {
    setPhone(true);
    seed([taskRow("loose", null, { due_date: null })]);
    const first = renderTasks();
    await planner();
    const todo = () => screen.getByRole("region", { name: "To do" });
    const height = () => todo().getAttribute("data-height");
    expect(height()).toBe("bar");
    await userEvent.click(within(todo()).getByRole("button", { name: /^To do/ }));
    expect(height()).toBe("half");
    await userEvent.click(within(todo()).getByRole("button", { name: "Full screen" }));
    expect(height()).toBe("full");
    expect(getPref(PREFS.tasksTodoUnfolded)).toBe("1");
    await userEvent.keyboard("{Escape}");
    expect(height()).toBe("half");
    await userEvent.keyboard("{Escape}");
    expect(height()).toBe("bar");
    expect(getPref(PREFS.tasksTodoUnfolded)).toBe("0");
    await userEvent.keyboard("{Escape}");
    expect(height()).toBe("bar");
    await userEvent.click(within(todo()).getByRole("button", { name: /^To do/ }));
    await userEvent.click(within(todo()).getByRole("button", { name: "Full screen" }));
    first.unmount();
    renderTasks();
    await planner();
    expect(height()).toBe("half");
  });

  it("a row picked up while 待辦 is full lowers it to half; 日記 has no 待辦 panel", async () => {
    setPhone(true);
    seed([taskRow("loose", null, { due_date: null })]);
    renderTasks();
    await planner();
    const todo = () => screen.getByRole("region", { name: "To do" });
    await userEvent.click(within(todo()).getByRole("button", { name: /^To do/ }));
    await userEvent.click(within(todo()).getByRole("button", { name: "Full screen" }));
    const row = screen.getByText("loose").closest(".tk-row")!;
    fireEvent.dragStart(row, { dataTransfer: { setData: () => {}, setDragImage: () => {}, types: [] } });
    await waitFor(() => expect(todo().getAttribute("data-height")).toBe("half"));
    fireEvent.dragEnd(screen.getByText("loose").closest(".tk-row")!);
    await userEvent.click(screen.getByRole("tab", { name: "Journal" }));
    expect(screen.queryByRole("region", { name: "To do" })).toBeNull();
  });

  it("held upright, 行事曆's week is narrow: each column says how many, and a drop plans the day only", async () => {
    setPhone(true);
    seed([taskRow("walk", today), taskRow("loose", null, { due_date: null })]);
    const { container } = renderTasks();
    await planner();
    await choosePhoneSpan("Week");
    expect(container.querySelector(".tg.is-narrow")).not.toBeNull();
    expect(container.querySelectorAll("[data-grid-day]")).toHaveLength(7);
    expect(within(container.querySelector<HTMLElement>(".tg-head")!).getByText("To do 1")).toBeTruthy();
    const day = container.querySelectorAll("[data-grid-day]")[6]!;
    dropOn(day, "loose", 600);
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/loose", { when_date: day.getAttribute("data-grid-day"), someday: null }]]));
  });

  it("held upright, a task that already has a day dropped on a narrow column moves there with 復原; a done one is not written", async () => {
    setPhone(true);
    seed([taskRow("dated", today, { time: "10:00" }), taskRow("finished", today, { status: "done" })]);
    const { container } = renderTasks();
    await planner();
    await choosePhoneSpan("Week");
    const column = [...container.querySelectorAll("[data-grid-day]")].find((el) => el.getAttribute("data-grid-day") !== today)!;
    const day = column.getAttribute("data-grid-day")!;
    dropOn(column, "finished", 600);
    dropOn(column, "dated", 600);
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/dated", { when_date: day, someday: null }]]));
    const toast = getAppState().toasts.find((entry) => entry.action)!;
    expect(toast.message).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    act(() => toast.action!.onClick());
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]).toEqual(["/api/tasks/dated", { when_date: today, someday: null }]);
  });

  it("turned sideways, the week has hours again (not narrow)", async () => {
    setPhone(false);
    seed([]);
    const { container } = renderTasks();
    await planner();
    await choosePhoneSpan("Week");
    expect(container.querySelectorAll("[data-grid-day]")).toHaveLength(7);
    expect(container.querySelector(".tg.is-narrow")).toBeNull();
  });

  it("on the narrow week, things at the same time are one block with +N, which lists them all; apart, they are two", async () => {
    setPhone(true);
    const day = today;
    seed([taskRow("a", day, { time: "10:00", until: "11:00" }), taskRow("b", day, { time: "10:30", until: "11:00" }), taskRow("c", day, { time: "15:00" })]);
    const { container } = renderTasks();
    await planner();
    await choosePhoneSpan("Week");
    const stacks = [...container.querySelectorAll(".tg-stack")];
    expect(stacks).toHaveLength(2);
    expect(stacks[0]!.textContent).toBe("a+1");
    expect(stacks[1]!.textContent).toBe("c");
    await userEvent.click(stacks[0]!);
    const sheet = await screen.findByRole("dialog", { name: "At this time" });
    expect(within(sheet).getByText("a")).toBeTruthy();
    expect(within(sheet).getByText("b")).toBeTruthy();
  });

  it("a day chosen on the month is shown as 天", async () => {
    setPhone(true);
    seed([]);
    const { container } = renderTasks();
    await planner();
    await choosePhoneSpan("Month");
    const day = dayInMonth(5);
    await userEvent.click(container.querySelector<HTMLElement>(`.month-board [data-day="${day}"]`)!);
    expect(screen.getByRole("button", { name: "Day, week or month" })).toHaveTextContent("Day");
    expect(container.querySelector("[data-grid-day]")!.getAttribute("data-grid-day")).toBe(day);
  });

  it("the month has one ‹ month › row: its arrows and PageDown move the title and the grid together", async () => {
    setPhone(true);
    seed([]);
    const { container } = renderTasks();
    await planner();
    await choosePhoneSpan("Month");
    expect(screen.getAllByRole("button", { name: "Next month" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Previous month" })).toHaveLength(1);
    const title = () => container.querySelector(".cal-nav-label")!.textContent;
    const grid = () => screen.getByRole("grid").getAttribute("aria-label");
    expect(title()).toBe(grid());
    const first = title();
    await userEvent.click(screen.getByRole("button", { name: "Next month" }));
    await userEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(title()).not.toBe(first);
    expect(title()).toBe(grid());
    // The keyboard's month step (PageDown on a day) moves the title too.
    const before = title();
    const cell = container.querySelector<HTMLElement>(".month-board [tabindex='0']")!;
    cell.focus();
    await userEvent.keyboard("{PageDown}");
    expect(title()).not.toBe(before);
    expect(title()).toBe(grid());
  });
});

describe("「可以排進今天的」 in 待辦", () => {
  const card = async (n: number) => within(await planner()).getByRole("region", { name: `Can go on today · ${n}` });

  it("late and due-soon tasks are one card with its count; late ones first, longest-waiting on top", async () => {
    seed([taskRow("walk", today), taskRow("soon", today, { deadline: addDays(today, 1) }), taskRow("a", addDays(today, -1)), taskRow("b", addDays(today, -3))]);
    renderTasks();
    const c = await card(3);
    expect(within(c).getByRole("heading", { name: "Can go on today · 3" })).toBeTruthy();
    expect(within(c).getAllByText(/^(a|b|soon|walk)$/).map((el) => el.textContent)).toEqual(["b", "a", "soon"]);
    // What is only dated today is on the grid's 「這天要做」, not in 待辦.
    expect(within(screen.getByRole("region", { name: "To do" })).queryByText("walk")).toBeNull();
  });

  it("no candidates: no card; no 都留在今天 button anywhere", async () => {
    seed([taskRow("walk", today)]);
    renderTasks();
    await planner();
    expect(screen.queryByRole("region", { name: /Can go on today/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep all on today" })).toBeNull();
  });

  it("lists three; 「看全部」 opens the rest in the same card, and closes it again", async () => {
    seed([1, 2, 3, 4, 5].map((n) => taskRow(`t${n}`, addDays(today, -n))));
    renderTasks();
    const c = await card(5);
    expect(within(c).getAllByRole("listitem")).toHaveLength(3);
    expect(within(c).getByText("t5")).toBeTruthy(); // the longest-waiting first
    expect(within(c).queryByText("t1")).toBeNull();
    await userEvent.click(within(c).getByRole("button", { name: "See all ›" }));
    expect(within(c).getAllByRole("listitem")).toHaveLength(5);
    await userEvent.click(within(c).getByRole("button", { name: "Show fewer" }));
    expect(within(c).getAllByRole("listitem")).toHaveLength(3);
  });

  it("three or fewer: no 「看全部」", async () => {
    seed([taskRow("a", addDays(today, -1)), taskRow("b", addDays(today, -2)), taskRow("c", addDays(today, -3))]);
    renderTasks();
    expect(within(await card(3)).queryByRole("button", { name: "See all ›" })).toBeNull();
  });

  it("says which day a late task was left over from and where it was written", async () => {
    seed([taskRow("a", addDays(today, -1)), taskRow("b", addDays(today, -10))]);
    renderTasks();
    const c = await card(2);
    expect(within(c).getByText("Left over from yesterday")).toBeTruthy();
    expect(within(c).getByText("Left over from 10 days ago")).toBeTruthy();
    expect(within(c).getByText("From note of a")).toBeTruthy();
  });

  it("a late row has two visible buttons, 排到今天 and 某天; a due-soon row only 排到今天", async () => {
    seed([taskRow("late", addDays(today, -2)), taskRow("soon", addDays(today, 5), { deadline: addDays(today, 1) })]);
    renderTasks();
    const c = await card(2);
    expect(within(c).getByRole("button", { name: "Plan late for today" })).toBeTruthy();
    expect(within(c).getByRole("button", { name: "Move late to Someday" })).toBeTruthy();
    expect(within(c).getByRole("button", { name: "Plan soon for today" })).toBeTruthy();
    expect(within(c).queryByRole("button", { name: "Move soon to Someday" })).toBeNull();
  });

  it("a due-soon task already dated today has no 排到今天 (nothing to write)", async () => {
    seed([taskRow("soon", today, { deadline: today })]);
    renderTasks();
    expect(within(await card(1)).queryByRole("button", { name: /Plan soon for today/ })).toBeNull();
  });

  it("排到今天 writes the day and clears the flags, tells it, and Undo gives the old day back", async () => {
    const day = addDays(today, -4);
    seed([taskRow("a", day), taskRow("other", addDays(today, -1))]);
    renderTasks();
    await userEvent.click(within(await card(2)).getByRole("button", { name: "Plan a for today" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()).toEqual([["/api/tasks/a", { when_date: today, evening: false, someday: false }]]);
    const toast = getAppState().toasts.find((x) => x.action?.label === "Undo")!;
    expect(toast.message).toBe("Planned “a” for today");
    sendOrQueue.mockClear();
    await act(async () => { toast.action!.onClick(); });
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()).toEqual([["/api/tasks/a", { when_date: day, evening: false, someday: false }]]);
  });

  it("某天 is the task sheet's 某天: parked, no day", async () => {
    seed([taskRow("a", addDays(today, -1))]);
    renderTasks();
    await userEvent.click(within(await card(1)).getByRole("button", { name: "Move a to Someday" }));
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/a", expect.objectContaining({ someday: true, when_date: null })]]));
  });

  it("「不做了」 in the task sheet cancels a task with a box and tells it with an Undo", async () => {
    seed([taskRow("a", addDays(today, -1))]);
    renderTasks();
    await userEvent.click(within(await card(1)).getByRole("button", { name: "Edit a" }));
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Won't do" }));
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/a", { status: "cancelled" }]]));
    const toast = getAppState().toasts.find((x) => x.action?.label === "Undo")!;
    sendOrQueue.mockClear();
    await act(async () => { toast.action!.onClick(); });
    await waitFor(() => expect(patches()).toEqual([["/api/tasks/a", { status: "todo" }]]));
  });

  it("a row of the card can be carried onto the calendar", async () => {
    seed([taskRow("a", addDays(today, -1))]);
    const { container } = renderTasks();
    await card(1);
    expect(container.querySelector(".tk-group .tk-row[draggable='true']")).not.toBeNull();
  });
});

describe("before the cached tasks arrive", () => {
  it.each(["desktop", "phone"])("waits to show zero, keeping the calendar and local changes on %s", async (device) => {
    if (device === "phone") setPhone(true);
    seed([]);
    setAppState({ cachedRelationsPending: true });
    renderTasks();
    const pane = await planner();
    const todo = within(pane).getByRole("region", { name: "To do" });
    const heading = () => device === "phone" ? within(todo).getByRole("button", { name: /^To do/ }) : within(pane).getByRole("tab", { name: /^To do/ });
    // The phone's one line turns into the panel's header once opened.
    const title = () => device === "phone" ? within(todo).getByRole("heading", { level: 2 }) : heading();
    expect(heading().textContent).toBe("To do");
    // A phone's 待辦 is one line until it is opened.
    if (device === "phone") await userEvent.click(heading());
    expect(title().textContent).toBe("To do");
    expect(within(todo).getByRole("status")).toHaveTextContent("Loading…");
    expect(within(todo).queryByText("Everything has a day.")).toBeNull();

    act(() => seed([taskRow("local task", null)]));
    expect(within(todo).getByText("local task")).toBeVisible();
    expect(within(todo).queryByText("Loading…")).toBeNull();
    expect(title().textContent).toBe("To do"); // a count over the tasks read so far would change when the rest arrive
    act(() => { seed([]); setAppState({ cachedRelationsPending: false }); });
    expect(title().textContent).toBe("To do0");
    expect(within(todo).getByText("Everything has a day.")).toBeVisible();
  });

  it("saved tasks that cannot be read say so with a retry, not Loading and not an empty list", async () => {
    seed([]);
    setAppState({ cachedRelationsUnreadable: true });
    renderTasks();
    const pane = await planner();
    const todo = within(pane).getByRole("region", { name: "To do" });
    expect(within(todo).getByRole("alert")).toHaveTextContent("Couldn't read the tasks kept on this device");
    expect(within(todo).queryByText("Loading…")).toBeNull();
    expect(within(todo).queryByText("Everything has a day.")).toBeNull();
    expect(within(pane).getByRole("tab", { name: /^To do/ }).textContent).toBe("To do");
    await userEvent.click(within(todo).getByRole("button", { name: "Try again" }));
    expect(await within(todo).findByText("Everything has a day.")).toBeVisible();
    expect(getAppState().cachedRelationsUnreadable).toBe(false);
  });

  it("waits before declaring today empty in list view", () => {
    seed([], ["daily"]);
    setAppState({ cachedRelationsPending: true });
    renderTasks();
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
    expect(screen.queryByText("Nothing for today.")).toBeNull();
    act(() => setAppState({ cachedRelationsPending: false }));
    expect(screen.getByText("Nothing for today.")).toBeVisible();
  });
});

describe("日程 on a phone: two tabs, one row of controls", () => {
  const tabs = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
  const span = () => {
    if (screen.queryAllByRole("menuitemradio").length === 0) fireEvent.click(screen.getByRole("button", { name: "Day, week or month" }));
    return screen;
  };
  const chooseSpan = async (name: "Day" | "Week" | "Month") => {
    if (screen.queryAllByRole("menuitemradio").length === 0) {
      await userEvent.click(screen.getByRole("button", { name: "Day, week or month" }));
    }
    await userEvent.click(screen.getByRole("menuitemradio", { name }));
  };
  const gridDays = (container: HTMLElement) => [...container.querySelectorAll("[data-grid-day]")].map((el) => el.getAttribute("data-grid-day"));
  const back = () => document.querySelector<HTMLButtonElement>(".cal-back-today");
  const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));
  async function phone(tasks: NodeTask[] = [], modules?: string[]) {
    setPhone(true);
    seed(tasks, modules);
    const view = renderTasks();
    await planner();
    return view;
  }

  it("has 行事曆 and 日記; with 日記 off, no tab row at all", async () => {
    const view = await phone();
    expect(tabs()).toEqual(["Calendar view", "Journal"]);
    view.unmount();
    await phone([], ["tasks"]);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByTestId("day-timeline")).toBeTruthy();
  });

  it("starts on 天 and remembers 天｜週｜月, without touching the wide screen's view", async () => {
    setPref(PREFS.tasksCalendarView, "3days");
    const first = await phone();
    expect(span().getByRole("menuitemradio", { checked: true }).textContent).toBe("Day");
    expect(gridDays(first.container)).toEqual([today]);
    await chooseSpan("Week");
    expect(gridDays(first.container)).toHaveLength(7);
    first.unmount();
    await phone();
    expect(span().getByRole("menuitemradio", { checked: true }).textContent).toBe("Week");
    expect(getPref(PREFS.tasksCalendarView)).toBe("3days");
  });

  it("a day tapped on the week or the month is shown as 天, in the same tab", async () => {
    const { container } = await phone();
    await chooseSpan("Week");
    const last = gridDays(container)[6]!;
    await userEvent.click(container.querySelectorAll<HTMLElement>(".tg-day-name")[6]!);
    expect(gridDays(container)).toEqual([last]);
    expect(span().getByRole("menuitemradio", { checked: true }).textContent).toBe("Day");
    expect(screen.getByRole("tab", { name: "Calendar view", selected: true })).toBeTruthy();
    await chooseSpan("Month");
    await userEvent.click(container.querySelector<HTMLElement>(`.month-board [data-day="${last}"]`)!);
    expect(gridDays(container)).toEqual([last]);
  });

  it("「回到今天」 is always there, off while what is shown holds today", async () => {
    const { container } = await phone();
    const off = () => back()!.getAttribute("aria-disabled") === "true";
    expect(off()).toBe(true);
    await userEvent.click(back()!);
    expect(gridDays(container)).toEqual([today]);
    pressDay(neighbour(today));
    expect(off()).toBe(false);
    await userEvent.click(back()!);
    expect(gridDays(container)).toEqual([today]);
    expect(off()).toBe(true);
    // Off, not gone: the focus that pressed it stays on it instead of falling to the top of the page.
    expect(document.activeElement).toBe(back());
    await chooseSpan("Week");
    expect(off()).toBe(true);
    await press("Next week");
    await userEvent.click(back()!);
    expect(gridDays(container)).toContain(today);
    await chooseSpan("Month");
    expect(off()).toBe(true);
    await press("Next month");
    expect(off()).toBe(false);
    await press("Previous month");
    expect(off()).toBe(true);
  });

  it("a swipe across the week row turns the week, keeping the weekday", async () => {
    const { container } = await phone();
    const row = screen.getByRole("group", { name: weekRangeLabel(today) });
    row.getBoundingClientRect = () => ({ left: 0, right: 390, top: 0, bottom: 60, width: 390, height: 60, x: 0, y: 0, toJSON: () => ({}) });
    const swipe = (from: number, to: number) => {
      const at = (x: number) => ({ clientX: x, clientY: 30 });
      fireEvent.touchStart(row, { touches: [at(from)] });
      fireEvent.touchMove(row, { touches: [at(to)] });
      fireEvent.touchEnd(row, { touches: [], changedTouches: [at(to)] });
    };
    swipe(300, 80);
    expect(gridDays(container)).toEqual([addDays(today, 7)]);
    expect(row.getAttribute("aria-label")).toBe(weekRangeLabel(addDays(today, 7)));
    swipe(80, 300);
    expect(gridDays(container)).toEqual([today]);
  });

  it("日記 keeps the calendar's day", async () => {
    await phone();
    pressDay(neighbour(today));
    await userEvent.click(screen.getByRole("tab", { name: "Journal" }));
    expect(screen.getByRole("region", { name: `Journal of ${dayIdLabel(neighbour(today), "long")}` })).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Day, week or month" })).toBeNull();
    expect(back()!.getAttribute("aria-disabled")).toBe("false");
  });

  it("a day opened from 週 or 月 is shown as 天 this once; the page next opens on the chosen view", async () => {
    const view = await phone();
    for (const [chosen, open] of [["Week", () => view.container.querySelector<HTMLElement>(".tg-day-name")!], ["Month", () => view.container.querySelector<HTMLElement>(`.month-board [data-day="${today}"]`)!]] as const) {
      await chooseSpan(chosen);
      await userEvent.click(open());
      expect(span().getByRole("menuitemradio", { name: "Day" }).getAttribute("aria-checked")).toBe("true");
      expect(getPref(PREFS.tasksPhoneSpan)).toBe(chosen.toLowerCase());
    }
  });

  // Opening a note unmounts the page: coming back (Back, or 日程 in the bar) mounts it again.
  const spanIs = (name: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Day, week or month" }));
    const selected = screen.getByRole("menuitemradio", { name }).getAttribute("aria-checked") === "true";
    fireEvent.click(screen.getByRole("button", { name: "Day, week or month" }));
    return selected;
  };
  async function comeBack(view: ReturnType<typeof renderTasks>) {
    view.unmount();
    const next = renderTasks();
    await planner();
    return next;
  }
  const dayIn = (container: HTMLElement, chosen: "Week" | "Month", day: string) => chosen === "Week"
    ? [...container.querySelectorAll<HTMLElement>(".tg-day-name")][gridDays(container).indexOf(day)]!
    : container.querySelector<HTMLElement>(`.month-board [data-day="${day}"]`)!;

  it.each(["Week", "Month"] as const)("a day opened from %s is still that day after leaving the page and coming back", async (chosen) => {
    let view = await phone();
    await chooseSpan(chosen);
    // Another day of the week shown, and today itself.
    const other = chosen === "Week" ? gridDays(view.container).find((d) => d !== today)! : addDays(today, today.endsWith("-01") ? 1 : -1);
    for (const day of [other, today]) {
      await userEvent.click(dayIn(view.container, chosen, day));
      view = await comeBack(view);
      expect(spanIs("Day")).toBe(true);
      expect(gridDays(view.container)).toEqual([day]);
      expect(getPref(PREFS.tasksPhoneSpan)).toBe(chosen.toLowerCase());
      await chooseSpan(chosen);
      // Back on the week or the month, leaving does not bring the day back.
      view = await comeBack(view);
      expect(spanIs(chosen)).toBe(true);
    }
  });

  it("stepping to another day after opening one is remembered too, and a long press on 日程 forgets it", async () => {
    let view = await phone();
    await chooseSpan("Week");
    await userEvent.click(dayIn(view.container, "Week", today));
    pressDay(neighbour(today));
    view = await comeBack(view);
    expect(spanIs("Day")).toBe(true);
    expect(gridDays(view.container)).toEqual([neighbour(today)]);
    act(() => forgetPickedDay());
    expect(spanIs("Week")).toBe(true);
    await comeBack(view);
    expect(spanIs("Week")).toBe(true);
  });

  it("the filter button says when something is left out", async () => {
    await phone();
    await press("Filter");
    const tick = () => within(screen.getByRole("dialog", { name: "Filter" })).getByRole("checkbox", { name: "Tasks" });
    await userEvent.click(tick());
    await press("Close");
    expect(screen.getByRole("button", { name: "Filter (filtered)" })).toBeTruthy();
    await press("Filter (filtered)");
    await userEvent.click(tick());
    await press("Close");
    expect(screen.getByRole("button", { name: "Filter" })).toBeTruthy();
  });

  it("the filter button opens the ticks, and unticking takes things off the grid", async () => {
    const { container } = await phone([taskRow("walk", today, { time: "10:00" })]);
    expect(container.querySelector(".day-block")).not.toBeNull();
    await press("Filter");
    await userEvent.click(within(screen.getByRole("dialog", { name: "Filter" })).getByRole("checkbox", { name: "Tasks" }));
    expect(container.querySelector(".day-block")).toBeNull();
  });

  it("a long press on 日程 in the bottom bar opens today's 日記, even while the page is up; a tap does not", async () => {
    setPhone(true);
    seed([]);
    const setMode = vi.fn();
    const openModule = vi.fn((id: string) => { viewShownAs(id); });
    render(<><TasksMode online onSelectNode={vi.fn()} onRefresh={() => {}} onError={vi.fn()} reminderPermission="unsupported" onEnableReminders={() => {}} />
      <MobileNav account={{ onOpenSettings: () => {}, onOpenMembers: () => {} }} mode="tasks" setMode={setMode} onCapture={vi.fn()} onOpenFeature={vi.fn()} onOpenModule={openModule} /></>);
    await planner();
    pressDay(neighbour(today));
    const slot = within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "Schedule" });
    await userEvent.click(slot);
    expect(openModule).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "Calendar view", selected: true })).toBeTruthy();
    fireEvent.contextMenu(slot); // the browser's long press
    expect(openModule).toHaveBeenCalledWith("daily");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("tab", { name: "Journal", selected: true })).toBeTruthy();
    expect(screen.getByRole("region", { name: `Journal of ${dayIdLabel(today, "long")}` })).toBeTruthy();
  });

  it("with 日記 off a long press on 日程 offers the slot's own menu, as on any bar entry", async () => {
    seed([], ["tasks"]);
    const openModule = vi.fn();
    render(<MobileNav account={{ onOpenSettings: () => {}, onOpenMembers: () => {} }} mode="tasks" setMode={vi.fn()} onCapture={vi.fn()} onOpenFeature={vi.fn()} onOpenModule={openModule} />);
    const bar = screen.getByRole("navigation", { name: "Primary" });
    fireEvent.contextMenu(within(bar).getByRole("button", { name: "Schedule" }));
    expect(openModule).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove from navigation bar" }));
    expect(within(bar).queryByRole("button", { name: "Schedule" })).toBeNull();
  });
});

// A page left open over midnight (2027-01-31 is a Sunday: the day, the week and the month all turn): it follows
// today only if it was on today; a day someone chose stays, on 行事曆 and 日記 alike.
describe("日程 over midnight", () => {
  const night = new Date(2027, 0, 31, 23, 59, 30);
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); vi.setSystemTime(night); });
  afterEach(() => { vi.useRealTimers(); });
  const label = () => document.querySelector(".cal-nav-label, .cal-title")!.textContent;
  const columns = () => [...document.querySelectorAll("[data-grid-day]")].map((el) => el.getAttribute("data-grid-day"));
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const midnight = () => act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  async function open(device: "phone" | "desktop") {
    if (device === "phone") setPhone(true);
    seed([]);
    renderTasks();
    await planner();
  }
  const spans = [["Day", "Previous day"], ["Week", "Previous week"], ["Month", "Previous month"]] as const;

  it.each(spans)("a phone's %s: a chosen day stays", async (span, back) => {
    await open("phone");
    fireEvent.click(screen.getByRole("button", { name: "Day, week or month" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: span }));
    if (span === "Day") pressDay("2027-01-30"); else press(back);
    const [was, days] = [label(), columns()];
    await midnight();
    expect(label()).toBe(was);
    expect(columns()).toEqual(days);
  });

  it.each(spans)("a phone's %s: left on today, it moves on to the new one", async (span) => {
    await open("phone");
    fireEvent.click(screen.getByRole("button", { name: "Day, week or month" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: span }));
    const was = label();
    await midnight();
    expect(label()).not.toBe(was);
    if (span !== "Month") expect(columns()).toContain("2027-02-01");
  });

  it("日記 stays on the chosen day, with the calendar", async () => {
    await open("phone");
    pressDay("2027-01-30");
    fireEvent.click(screen.getByRole("tab", { name: "Journal" }));
    await midnight();
    expect(screen.getByRole("region", { name: `Journal of ${dayIdLabel("2027-01-30", "long")}` })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Calendar view" }));
    expect(columns()).toEqual(["2027-01-30"]);
  });

  it("a wide screen keeps a chosen week too", async () => {
    await open("desktop");
    press("Previous week");
    const days = columns();
    await midnight();
    expect(columns()).toEqual(days);
  });
});
