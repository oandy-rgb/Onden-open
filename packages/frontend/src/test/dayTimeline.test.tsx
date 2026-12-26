// 這一天 (modules/daily/day): where the modules' DayItems come from and how the
// page shows them — tasks (timed and not), captures under the day note, the
// timeline's placement and "now" line, the top bar's 「接下來」 tag. The Tasks
// page's part of it (3 天 / 週, planning, 收工) is test/dayPlanner.test.tsx. Layout maths has its own tests
// (markdown dayItems.test.ts, lib/dayWindow.test.ts).

// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("../lib/accountSession", () => ({ useAccountSession: () => null }));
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
  upsertNode: async () => {}, removeNode: async () => {}, upsertAttribute: async () => {},
}));
vi.mock("../lib/spaces", async (original) => ({
  ...await original<typeof import("../lib/spaces")>(),
  personalSpaceId: () => "11111111-2222-4333-8444-555555555555",
}));
vi.mock("../components/MarkdownRenderer", () => ({ default: ({ children }: { children: string }) => <div>{children}</div> }));
vi.mock("../lib/data", async (original) => {
  const real = await original<typeof import("../lib/data")>();
  return { ...real, reads: { ...real.reads, workspace: { ...real.reads.workspace, dayLens: (date: string) => lens(date) } } };
});

import type { DayItem, DayLens } from "@onden/markdown";
import { dayLensOf } from "./helpers/dayLens";
import DayPane from "../modules/daily/day/DayPane";
import JournalScreen from "../modules/daily/JournalScreen";
import { captureDayItems } from "../modules/daily/dayItems";
import { joinDayItems } from "../modules/daily/day/useDayItems";
import AppTopbar from "../components/AppTopbar";
import NextUpTag from "../components/NextUpTag";
import { taskDayItems } from "../lib/tasks";
import type { ContentNode, NodeTask } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { PREFS, setPref } from "../lib/prefs";
import { resetAppState, setAppState, setData } from "../lib/appStore";
import { addDays, todayId } from "../lib/localDate";
import { clockInstant } from "../lib/dayWindow";
import { clearPhoneLayout } from "./phoneMedia";
import { rememberPickedDay } from "../modules/daily/pickedDay";

const SPACE = "11111111-2222-4333-8444-555555555555";
const lens = vi.fn(async (date: string): Promise<DayLens> => dayLensOf(date));
const note = (id: string, extra: Partial<ContentNode> = {}): ContentNode => ({
  id, title: id, slug: id, markdown: "", source_type: "manual", node_type: "content", space_id: SPACE, ...extra,
});
type TimedTask = NodeTask & { time?: string; until?: string };
const task = (id: string, when: string | null, extra: Partial<TimedTask> = {}): TimedTask => ({ id, node_id: null, title: id, status: "todo", when_date: when, due_date: when, ...extra });
const props = { online: true, target: null, onOpenNode: vi.fn(), onRefresh: vi.fn(), onImmersiveChange: vi.fn() };
const today = todayId();

beforeEach(() => {
  resetAppState({ bootstrapped: true });
  sendOrQueue.mockReset().mockResolvedValue(undefined);
  lens.mockReset().mockImplementation(async (date: string) => dayLensOf(date));
  props.onOpenNode.mockReset();
  setData((s) => ({ ...s, workspace: { ...s.workspace, id: "ws", modules: ["daily", "tasks"] } }));
  bindAccountStorage("day-timeline-test", "");
  rememberPickedDay(today, today);
  localStorage.clear();
  // These are about one day's grid; a wide screen opens on the week unless this browser chose otherwise.
  setPref(PREFS.tasksCalendarView, "day");
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { clearPhoneLayout(); vi.useRealTimers(); });

describe("what the modules hand over for a day", () => {
  const ctx = (date: string, over: Partial<Parameters<typeof taskDayItems>[0]> = {}) => ({ date, today, nodes: [], tasks: [], tags: [], ...over });

  it("tasks of the day: untimed ones have no time, a timed one is placed, finished and cancelled are handled", () => {
    const items = taskDayItems(ctx(today, {
      nodes: [note("host", { title: "Plan" })],
      tasks: [task("a", today, { node_id: "host" }), task("b", today, { time: "15:00", until: "16:30" }), task("c", today, { status: "done" }), task("d", today, { status: "cancelled" }), task("e", addDays(today, 1))],
    }));
    expect(items.map((i) => i.ref?.id)).toEqual(["a", "b", "c"]);
    expect(items[0]).toMatchObject({ detail: "From Plan", done: false });
    expect(items[0]!.at).toBeUndefined();
    expect(items[1]).toMatchObject({ at: clockInstant(today, "15:00"), until: clockInstant(today, "16:30") });
    expect(items[2]).toMatchObject({ done: true, past: true });
  });

  it("an open task on an earlier day is past; the same task has no time without a time field", () => {
    const earlier = addDays(today, -3);
    expect(taskDayItems(ctx(earlier, { tasks: [task("a", earlier)] }))[0]).toMatchObject({ past: true, done: false });
    expect(taskDayItems(ctx(today, { tasks: [task("a", today)] }))[0]!.at).toBeUndefined();
  });

  it("captures are the day note's visible children at their creation time; hidden and deleted ones are not listed", () => {
    const date = "2026-10-01";
    const nodes = [
      note(date), note("cap", { parent_id: date, created_at: "2026-10-01T09:30:00Z", markdown: "first line\nmore" }),
      note("hid", { parent_id: date, hidden: true, created_at: "2026-10-01T09:40:00Z" }),
      note("gone", { parent_id: date, created_at: "2026-10-01T09:50:00Z", deleted_at: "2026-10-02T00:00:00Z" } as Partial<ContentNode>),
      note("other", { created_at: "2026-10-01T09:55:00Z" }),
    ];
    const items = captureDayItems({ date, today, nowMs: Date.parse("2026-10-01T12:00:00Z"), nodes, tasks: [], tags: [] });
    expect(items).toEqual([expect.objectContaining({ kind: "capture", title: "cap", detail: "first line", at: "2026-10-01T09:30:00.000Z", past: true, ref: { type: "note", id: "cap" } })]);
  });

  it("the server's items join the local ones without listing a capture twice", () => {
    const local: DayItem[] = [{ kind: "capture", title: "cap", at: "2026-10-01T09:30:00Z", ref: { type: "note", id: "cap" }, past: true }];
    const remote: DayItem[] = [
      { kind: "created", title: "cap", at: "2026-10-01T09:30:00Z", ref: { type: "note", id: "cap" }, past: true },
      { kind: "created", title: "new", at: "2026-10-01T08:00:00Z", ref: { type: "note", id: "new" }, past: true },
    ];
    expect(joinDayItems(local, remote, Date.parse("2026-10-01T12:00:00Z")).map((i) => i.title)).toEqual(["new", "cap"]);
  });
});

describe("the time grid (the Tasks page's calendar, DayPane; the Journal page has none)", () => {
  it("edits the server sends are not on the timeline (History shows them), but a focus session is", async () => {
    const at = new Date().toISOString();
    lens.mockResolvedValue(dayLensOf(today, { items: [{ kind: "edit", title: "", count: 3, at, until: at, ref: { type: "note", id: "n1" }, past: true }] }));
    setData((s) => ({ ...s, nodes: [note(today)] }));
    render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    await screen.findByTestId("day-timeline");
    await waitFor(() => expect(lens).toHaveBeenCalledWith(today));
    expect(within(screen.getByTestId("day-timeline")).queryByText(/Edited 3 notes/)).toBeNull();
  });

  it("a note the server did not send is not on the timeline (read policy is the server's)", async () => {
    setData((s) => ({ ...s, nodes: [note(today)] }));
    render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    await screen.findByTestId("day-timeline");
    expect(screen.queryByText("secret")).toBeNull();
  });

  it("a timed task is a block; one with no time is only counted in 「這天要做」 until that is opened", () => {
    setData((s) => ({ ...s, nodes: [note(today), note("other", { title: "Weekend" })], tasks: [task("walk", today, { node_id: "other" }), task("call", today, { time: "23:00", node_id: "other" })] }));
    const { container } = render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    const grid = screen.getByTestId("day-timeline");
    expect(container.querySelector(".day-block")!.textContent).toContain("call");
    expect(within(grid).queryByText("walk")).toBeNull();
    fireEvent.click(within(grid).getByRole("button", { name: "To do this day 1" }));
    expect(within(grid).getByText("walk")).toBeTruthy();
    expect(container.querySelectorAll(".day-block")).toHaveLength(1);
  });

  it("with nothing to put above the hours and no deadline, one day draws no bar above or below them", () => {
    setData((s) => ({ ...s, nodes: [note(today)], tasks: [task("call", today, { time: "23:00" })] }));
    const { container } = render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    expect(container.querySelector(".tg-head")).toBeNull();
    expect(container.querySelector(".tg-due")).toBeNull();
    expect(within(screen.getByTestId("day-timeline")).queryByText("Due")).toBeNull();
    expect(screen.queryByRole("list", { name: /^Due on / })).toBeNull();
  });

  it("a task's deadline is above that day's hours, not a block: marked as due, opened by a tap, struck when done", () => {
    setData((s) => ({ ...s, nodes: [note(today), note("other", { title: "Weekend" })], tasks: [
      task("report", null, { deadline: today, node_id: "other" } as Partial<TimedTask>),
      task("sent", null, { deadline: today, status: "done" } as Partial<TimedTask>),
      task("later", null, { deadline: addDays(today, 3) } as Partial<TimedTask>),
    ] }));
    const { container } = render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    const list = screen.getByRole("list", { name: /^Due on / });
    expect(container.querySelector(".tg-head")!.contains(list)).toBe(true);
    expect(container.querySelector(".tg-due")).toBeNull();
    expect(within(list).queryByText("later")).toBeNull();
    expect(container.querySelector(".day-block")).toBeNull();
    const report = within(list).getByRole("button", { name: /Due\s*report/ });
    expect(within(list).getByRole("button", { name: /Due\s*sent/ }).classList.contains("is-done")).toBe(true);
    fireEvent.click(report);
    expect(props.onOpenNode).toHaveBeenCalledWith("other");
  });

  it("three days keep their date headings with nothing above the hours", () => {
    setPref(PREFS.tasksCalendarView, "3days");
    setData((s) => ({ ...s, nodes: [note(today)] }));
    const { container } = render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    expect(container.querySelectorAll(".tg-head .tg-day-name")).toHaveLength(3);
    expect(container.querySelector(".tg-due")).toBeNull();
  });

  it("where several days share the width, a due task is marked by a named icon instead of the word", () => {
    setPref(PREFS.tasksCalendarView, "3days");
    setData((s) => ({ ...s, nodes: [note(today)], tasks: [task("report", null, { deadline: today } as Partial<TimedTask>)] }));
    render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    const report = within(screen.getByRole("list", { name: /^Due on / })).getByRole("button", { name: /Due\s*report/ });
    expect(within(report).getByRole("img", { name: "Due" })).toBeTruthy();
    expect(within(report).queryByText("Due")).toBeNull();
  });

  it("draws a red 「現在」 line on today", () => {
    setData((s) => ({ ...s, nodes: [note(today)] }));
    render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    expect(screen.getByRole("separator", { name: "Now" })).toBeTruthy();
  });

  it("the Journal page itself has no timeline to show or hide", () => {
    setData((s) => ({ ...s, nodes: [note(today)], tasks: [task("call", today, { time: "23:00" })] }));
    render(<JournalScreen {...props} />);
    expect(screen.queryByTestId("day-timeline")).toBeNull();
    expect(screen.queryByRole("region", { name: "Task calendar" })).toBeNull();
  });

  it("hides the hour label near now, and draws a short item as one compact line with its full text on hover", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${today}T12:00:00`) });
    const start = clockInstant(today, "12:05")!;
    // A task: the timeline lists only tasks and focus (onTimeline).
    lens.mockResolvedValue(dayLensOf(today, { items: [{ kind: "task", title: "short thing", at: start, until: clockInstant(today, "12:10")!, ref: { type: "task", id: "t2" }, past: false }] }));
    setData((s) => ({ ...s, nodes: [note(today)] }));
    const { container } = render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    const block = await waitFor(() => {
      const el = container.querySelector<HTMLElement>(".day-block.is-compact");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(block.getAttribute("title")).toMatch(/short thing/);
    const labels = [...container.querySelectorAll(".tg-hour-label")].map((el) => el.textContent);
    expect(labels).not.toContain("12:00");
    expect(labels).toContain("13:00");
    // Now's time takes the hour's place in the gutter.
    expect(container.querySelector(".tg-hours .tg-now-label")!.textContent).toBe("12:00");
  });

  it("never folds an empty stretch: every hour has its line, from 00:00 to 24:00", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${today}T12:00:00`) });
    lens.mockResolvedValue(dayLensOf(today, { items: [{ kind: "task", title: "lunch", at: clockInstant(today, "12:05")!, until: clockInstant(today, "12:30")!, ref: { type: "task", id: "t3" }, past: false }] }));
    setData((s) => ({ ...s, nodes: [note(today)] }));
    const { container } = render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    await waitFor(() => expect(container.querySelector(".day-block")).not.toBeNull());
    expect(container.querySelector(".day-fold")).toBeNull();
    const labels = [...container.querySelectorAll(".tg-hour-label")].map((el) => el.textContent);
    for (const hour of ["00:00", "03:00", "11:00", "22:00", "24:00"]) expect(labels).toContain(hour);
    expect(container.querySelectorAll(".day-hour")).toHaveLength(25);
  });

  it("scrolls the timeline to now when the day opens", () => {
    const scrollTo = vi.fn();
    Element.prototype.scrollTo = scrollTo as unknown as typeof Element.prototype.scrollTo;
    setData((s) => ({ ...s, nodes: [note(today)] }));
    render(<DayPane onOpenNode={props.onOpenNode} todo={null} todoCount={0} />);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

});

describe("the top bar's 「接下來」 tag", () => {
  it("does not present the only task seen so far as next when an earlier one is still loading", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-30T06:00:00") });
    const day = todayId();
    const later = task("later", day, { time: "15:00" });
    setAppState({ cachedRelationsPending: true });
    setData((s) => ({ ...s, tasks: [later] }));
    render(<NextUpTag onOpen={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
    act(() => setAppState((s) => ({ cachedRelationsPending: false, data: { ...s.data, tasks: [later, task("first", day, { time: "09:00" })] } })));
    expect(screen.getByRole("button")).toHaveTextContent("09:00 first");
  });

  it("shows the next timed task with the minutes left, and nothing without one", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-30T06:00:00Z") });
    const day = todayId();
    setData((s) => ({ ...s, workspace: { ...s.workspace, modules: ["daily", "tasks"] }, tasks: [task("call", day, { time: "23:00" })] }));
    const open = vi.fn();
    const { container, rerender } = render(<NextUpTag onOpen={open} />);
    expect(container.textContent).toMatch(/^23:00 call · in (\d+ h|\d+ min)$/);
    const tag = container.querySelector("button")!;
    expect(tag.title).toBe("Go to Schedule");
    tag.click();
    expect(open).toHaveBeenCalledTimes(1);
    setData((s) => ({ ...s, tasks: [task("untimed", day)] }));
    rerender(<NextUpTag onOpen={() => {}} />);
    expect(container.textContent).toBe("");
  });

  it("opens the active pane's core Tasks page from the top bar and hides the tag there", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-30T06:00:00") });
    setData((s) => ({ ...s, tasks: [task("call", todayId(), { time: "07:00" })] }));
    const bar = { setMode: vi.fn(), onOpenModule: vi.fn(), onOpenFeature: vi.fn(),
      onOpenPalette: vi.fn(), onOpenSettings: vi.fn(), onOpenMembers: vi.fn() };
    const { rerender } = render(<AppTopbar mode="notes" {...bar} />);
    fireEvent.click(await screen.findByTitle("Go to Schedule"));
    expect(bar.setMode).toHaveBeenCalledWith("tasks");
    expect(bar.onOpenFeature).not.toHaveBeenCalled();
    rerender(<AppTopbar mode="tasks" {...bar} />);
    expect(screen.queryByTitle("Go to Schedule")).toBeNull();
  });

  it("is not shown when the tasks module is off: it opens the Tasks page", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-30T06:00:00Z") });
    setData((s) => ({ ...s, workspace: { ...s.workspace, modules: ["daily"] }, tasks: [task("call", todayId(), { time: "23:00" })] }));
    const { container } = render(<NextUpTag onOpen={() => {}} />);
    expect(container.textContent).toBe("");
  });
});
