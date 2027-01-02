// @vitest-environment jsdom
// The times of a task in its sheet: what each way of adding, changing and deleting one writes, for a task
// planned once (its plain day and time) and one planned more than once (`times`, merged by id on the server).

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import TaskSheet from "../modules/tasks/TaskSheet";
import { getAppState, resetAppState } from "../lib/appStore";
import { sheetSpans, spanChanges, todoGroups, type TaskChanges, type TaskItem } from "../lib/tasks";
import { decodeTaskSpans } from "@onden/markdown/task-spans";
import { addDays, todayId } from "../lib/localDate";
import { editTaskSpans } from "@onden/markdown/task-spans-edit";
import { deviceSpanNow } from "../lib/taskShown";

// The day's other things come from the server; these are about the task's own times.
vi.mock("../modules/daily/day/useDayLens", () => ({ useDayLens: () => ({ lens: null, failed: false }) }));
vi.mock("../modules/daily/day/useFocusOfDay", () => ({ useFocusOfDay: () => null }));
vi.mock("../hooks/useExternalEvents", () => ({ useExternalEvents: () => [] }));

afterEach(() => { cleanup(); resetAppState(); });

const TODAY = todayId();
const task = (over: Partial<TaskItem> = {}): TaskItem => ({
  id: "t1", title: "Write", status: "todo", source: "standalone", noteId: null, noteTitle: "",
  whenDate: null, evening: false, someday: false, deadline: null, recur: null, recurMode: "fixed", remindAt: null,
  time: null, until: null, spans: null, hasBody: false, ...over,
} as TaskItem);
const listed = () => task({ spans: [
  { id: "first", date: addDays(TODAY, -1), start: "09:00", end: "10:00" },
  { id: "b", date: addDays(TODAY, 2) },
] });

function sheet(item: TaskItem) {
  const change = vi.fn();
  render(<TaskSheet task={item} today={TODAY} notes={[]} onClose={() => {}}
    actions={{ change, complete() {}, openNote() {}, openBody() {}, remove() {}, drop() {} }} />);
  return change;
}
const times = () => within(screen.getByRole("region", { name: "Time" }));
const words = async (text: string) => userEvent.type(await screen.findByRole("textbox", { name: "Add a time in words" }), `${text}{Enter}`);

describe("what an edit of the times writes", () => {
  it("a task planned once keeps its plain day and time: only what changed", () => {
    const one = task({ whenDate: TODAY, time: "09:00", until: "10:00" });
    const [span] = sheetSpans(one);
    expect(spanChanges(one, [{ ...span!, start: "11:00", end: "12:00" }])).toEqual({ time: "11:00", until: "12:00" });
    expect(spanChanges(one, [])).toEqual({ when_date: null, time: null, until: null });
  });

  it("a second time is sent as the two lists, and takes a shelved task off the shelf", () => {
    const one = task({ whenDate: TODAY });
    const from = sheetSpans(one);
    const to = [...from, { id: "x", date: addDays(TODAY, 1) }];
    expect(spanChanges(one, to)).toEqual({ times: { from, to } });
    expect(spanChanges(task({ someday: true }), [{ id: "x", date: TODAY }])).toEqual({ when_date: TODAY, someday: false });
  });
});

describe("the sheet's 時間", () => {
  it("offers 今天, 明天 and 其他 to a task with no time", async () => {
    const change = sheet(task());
    await userEvent.click(times().getByRole("button", { name: "Tomorrow" }));
    expect(change).toHaveBeenLastCalledWith(expect.anything(), { when_date: addDays(TODAY, 1), evening: false, someday: false });
  });

  it("lists every time, the past one pale, and opens the day of the one pressed", async () => {
    sheet(listed());
    const rows = times().getAllByRole("button", { pressed: false });
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining("09:00–10:00"), expect.stringContaining("No set time")]);
    expect(rows[0]).toHaveClass("is-past");
    await userEvent.click(rows[1]!);
    expect(await screen.findByRole("button", { name: "Delete this time" })).toBeInTheDocument();
  });

  it("adds a time typed in words beside the others", async () => {
    const item = listed();
    const change = sheet(item);
    await userEvent.click(times().getByRole("button", { name: "Plan another time" }));
    await words("明天 19 點到 20 點半");
    const [, written] = change.mock.lastCall as [unknown, { times: { from: unknown[]; to: { date: string; start?: string; end?: string }[] } }];
    expect(written.times.from).toHaveLength(2);
    expect(written.times.to.at(-1)).toMatchObject({ date: addDays(TODAY, 1), start: "19:00", end: "20:30" });
  });

  it("says so, and writes nothing, for words with no day or time", async () => {
    const change = sheet(listed());
    await userEvent.click(times().getByRole("button", { name: "Plan another time" }));
    await words("soon");
    expect(screen.getByText("No day or time in that")).toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });

  it("deletes one time and can put it back", async () => {
    const item = listed();
    const change = sheet(item);
    await userEvent.click(times().getAllByRole("button", { pressed: false })[1]!);
    await userEvent.click(await screen.findByRole("button", { name: "Delete this time" }));
    expect(change).toHaveBeenLastCalledWith(expect.anything(), { times: { from: sheetSpans(item), to: [sheetSpans(item)[0]] } });
    getAppState().toasts.find((toast) => toast.action?.label === "Undo")!.action!.onClick();
    expect(change).toHaveBeenLastCalledWith(expect.anything(), { times: { from: [sheetSpans(item)[0]], to: sheetSpans(item) } });
  });
});

/** What the server keeps of a listed task's times after each write of the sheet. */
function stored(item: TaskItem, changes: readonly TaskChanges[]) {
  let fields: { when: string | null; time: string | null; until: string | null; times: string | null } =
    { when: item.whenDate, time: item.time, until: item.until, times: item.spans ? JSON.stringify(item.spans) : null };
  for (const c of changes) {
    const edited = editTaskSpans(fields, { times: c.times, when: c.when_date, time: c.time, until: c.until }, deviceSpanNow());
    if (edited.full) throw new Error("full");
    fields = edited;
  }
  return decodeTaskSpans(fields.times) ?? [];
}
const shelve = async () => {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Shelve for now" }));
};
const pressUndo = () => {
  const toast = getAppState().toasts.find((t) => t.action?.label === "Undo");
  expect(toast).toBeDefined();
  toast!.action!.onClick();
};

describe("a time with no day", () => {
  it("alone, is given a day from the sheet and keeps its clock", async () => {
    const change = sheet(task({ time: "15:00", until: "16:00" }));
    expect(times().getByRole("button", { name: /No date/ })).toHaveTextContent("15:00–16:00");
    expect(times().queryByRole("button", { name: "Plan another time" })).toBeNull();
    await userEvent.click(times().getByRole("button", { name: "Tomorrow" }));
    expect(change).toHaveBeenLastCalledWith(expect.anything(), { when_date: addDays(TODAY, 1), evening: false, someday: false });
  });

  it("takes the day picked while it is being arranged", async () => {
    const change = sheet(task({ time: "15:00", until: "16:00" }));
    await userEvent.click(times().getByRole("button", { name: "Other" }));
    const week = (await screen.findByRole("textbox", { name: "Add a time in words" })).closest(".arrange")!;
    await userEvent.click(week.querySelector<HTMLElement>(`[data-day="${TODAY}"]`)!);
    expect(change).toHaveBeenLastCalledWith(expect.anything(), { when_date: TODAY });
  });

  it("follows a tap on another day when the first tap was the wrong one; any other time stays when a day is looked at", async () => {
    const waiting = task({ time: "15:00", until: "16:00" });
    const change = vi.fn();
    const shown = (item: TaskItem) => <TaskSheet task={item} today={TODAY} notes={[]} onClose={() => {}}
      actions={{ change, complete() {}, openNote() {}, openBody() {}, remove() {}, drop() {} }} />;
    const view = render(shown(waiting));
    await userEvent.click(times().getByRole("button", { name: "Other" }));
    const arrange = (await screen.findByRole("textbox", { name: "Add a time in words" })).closest(".arrange")!;
    const other = [...arrange.querySelectorAll<HTMLElement>("[data-day]")].map((el) => el.dataset.day!).find((d) => d !== TODAY)!;
    const tap = (d: string) => userEvent.click(arrange.querySelector<HTMLElement>(`[data-day="${d}"]`)!);
    await tap(TODAY);
    view.rerender(shown({ ...waiting, whenDate: TODAY }));
    await tap(other);
    expect(change).toHaveBeenLastCalledWith(expect.anything(), { when_date: other });

    cleanup();
    const planned = sheet(task({ whenDate: TODAY, time: "15:00" }));
    await userEvent.click(times().getByRole("button", { name: /15:00/ }));
    const again = (await screen.findByRole("textbox", { name: "Add a time in words" })).closest(".arrange")!;
    await userEvent.click(again.querySelector<HTMLElement>(`[data-day="${other}"]`)!);
    expect(planned).not.toHaveBeenCalled();
  });

  it("is filled by the day typed, never left behind beside it", async () => {
    const item = task({ spans: [{ id: "p", date: addDays(TODAY, -2), start: "09:00" }, { id: "undated", start: "15:00" }] });
    const change = sheet(item);
    await userEvent.click(times().getByRole("button", { name: "Plan another time" }));
    await words("tomorrow 19:00-20:30");
    const sent = change.mock.lastCall![1] as { times: { to: { id: string; date?: string; start?: string; end?: string }[] } };
    expect(sent.times.to).toEqual([sheetSpans(item)[0], { id: expect.any(String), date: addDays(TODAY, 1), start: "19:00", end: "20:30" }]);
  });

  it("is listed as such beside the dated ones, and can be opened and taken off", async () => {
    const item = task({ spans: [{ id: "b", date: addDays(TODAY, 1), start: "09:00" }, { id: "undated", start: "15:00", end: "16:00" }] });
    const change = sheet(item);
    const row = times().getByRole("button", { name: /No date/ });
    expect(row).not.toHaveClass("is-past");
    await userEvent.click(row);
    await userEvent.click(await screen.findByRole("button", { name: "Delete this time" }));
    expect(change).toHaveBeenLastCalledWith(expect.anything(), { times: { from: sheetSpans(item), to: [sheetSpans(item)[0]] } });
  });
});

describe("先擱著", () => {
  it("of a task with four times can be taken back: all four are there again, off the shelf", async () => {
    const four = [
      { id: "first", date: addDays(TODAY, -1), start: "09:00", end: "10:00" },
      { id: "b", date: addDays(TODAY, 1), start: "17:00" },
      { id: "c", date: addDays(TODAY, 2), start: "14:00" },
      { id: "d", date: addDays(TODAY, 3) },
    ];
    const item = task({ spans: four });
    const change = sheet(item);
    await shelve();
    const written = () => change.mock.calls.map((call) => call[1] as TaskChanges);
    expect(stored(item, written()).map((s) => s.id)).toEqual(["first", "undated"]); // the clock of the next one is kept, with no day
    pressUndo();
    expect(stored(item, written())).toEqual(four);
    expect(written().at(-1)).toMatchObject({ someday: false, evening: false });
  });

  it("of a task planned once gives its day and time back", async () => {
    const change = sheet(task({ whenDate: addDays(TODAY, 1), time: "09:00", until: "10:00" }));
    await shelve();
    pressUndo();
    expect(change).toHaveBeenLastCalledWith(expect.anything(), { when_date: addDays(TODAY, 1), time: "09:00", until: "10:00", someday: false, evening: false });
  });

  it("is left on the shelf by an edit of a time that has passed, and left by a time still ahead", () => {
    const past = { id: "p", date: addDays(TODAY, -2), start: "09:00", end: "10:00" };
    const shelved = task({ someday: true, spans: [past, { id: "q", date: addDays(TODAY, -1) }] });
    const [p, q] = sheetSpans(shelved);
    expect(spanChanges(shelved, [{ ...p!, start: "11:00", end: "12:00" }, q!])).not.toHaveProperty("someday");
    expect(spanChanges(shelved, [p!])).not.toHaveProperty("someday");
    expect(spanChanges(shelved, [p!, q!, { id: "n", date: addDays(TODAY, 1) }])).toHaveProperty("someday", false);
  });
});

describe("待辦", () => {
  it("lists a task planned for several times once, whatever its next time is; one timed once stays on the calendar", () => {
    const spans = [{ id: "first", date: TODAY, start: "09:00" }, { id: "b", date: addDays(TODAY, 1), start: "09:00" }];
    const { anytime } = todoGroups([
      task({ id: "today", whenDate: TODAY, time: "09:00", spans }),
      task({ id: "later", whenDate: addDays(TODAY, 1), time: "09:00", spans }),
      task({ id: "once", whenDate: TODAY, time: "09:00" }),
    ], TODAY);
    expect(anytime.map((item) => item.id)).toEqual(["today", "later"]);
  });
});
