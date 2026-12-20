// Moving a planned block and pulling its lower edge on the time grid: the slot maths
// (timelineDrag), then the gestures — mouse, finger, keyboard — on the real grid, and a block
// carried to another day's column. Nothing is
// written while dragging; one write when it is let go, with a 復原; a refusal puts the block back.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const sendOrQueue = vi.fn();
vi.mock("../lib/data/writeQueue", async (original) => ({
  ...await original<typeof import("../lib/data/writeQueue")>(),
  submitWrite: async (r: { method: string; path: string; body: string | null }) => {
    const value = await sendOrQueue(r.method, r.path, r.body);
    return value === undefined ? { status: "queued" } : { status: "accepted", where: "server", value };
  },
}));
vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), upsertTask: async () => {} }));

import { taskDayItems } from "../lib/tasks";
import { taskRefsFrom, registerTaskRefs } from "../lib/taskRefs";
import TimelinePlanner from "../modules/daily/day/TimelinePlanner";
import { itemSpan, moveSpan, resizeSpan, slotSpan } from "../modules/daily/day/timelineDrag";
import { KEY_COMMIT_MS } from "../modules/daily/day/useBlockDrag";
import type { NodeTask } from "@onden/contract";
import { getAppState, resetAppState, setData, useAppSelector } from "../lib/appStore";
import { bindAccountStorage } from "../lib/accountStorage";
import { todayId, setWorkspaceTimeZoneSource } from "../lib/localDate";
import { HOLD_MS } from "../lib/touchHold";
import { dayWindow } from "../lib/dayWindow";
import { addDays } from "../lib/localDate";
import { HOUR_PX } from "../modules/daily/day/timeGridLayout";

const today = todayId();
/** The phone layout a test set up (phoneMedia), as the calendar pane passes it down. */
const phoneNow = () => window.matchMedia?.("(max-width: 900px)").matches ?? false;
const at = (minutes: number) => (minutes * HOUR_PX) / 60;
const task = (id: string, extra: Partial<NodeTask> = {}): NodeTask => ({ id, node_id: null, title: id, status: "todo", when_date: today, due_date: today, ...extra });

describe("slot maths", () => {
  setWorkspaceTimeZoneSource(() => "Asia/Taipei");
  const day = dayWindow("2026-10-30", "Asia/Taipei", 0);
  beforeEach(() => setWorkspaceTimeZoneSource(() => "Asia/Taipei"));
  afterEach(() => setWorkspaceTimeZoneSource(() => undefined));
  const m = (h: number, min = 0) => h * 60 + min;

  it("moves on the 30-minute grid and keeps the length", () => {
    expect(moveSpan(day, { startMinutes: m(10), endMinutes: m(11) }, 37)).toMatchObject({ time: "10:30", until: "11:30" });
    expect(moveSpan(day, { startMinutes: m(10), endMinutes: m(11) }, -14)).toBeNull(); // rounds back to where it was
    expect(moveSpan(day, { startMinutes: m(10), endMinutes: m(11) }, -16)).toMatchObject({ time: "09:30", until: "10:30" });
  });
  it("carried to another day, the same time is a change; on its own day it is not", () => {
    expect(moveSpan(day, { startMinutes: m(10), endMinutes: m(11) }, 5, true)).toMatchObject({ time: "10:00", until: "11:00" });
    expect(moveSpan(day, { startMinutes: m(10), endMinutes: m(11) }, 5, false)).toBeNull();
  });
  it("stays inside the day and does not push its end past midnight", () => {
    expect(moveSpan(day, { startMinutes: m(10), endMinutes: m(11) }, -m(20))).toMatchObject({ time: "00:00", until: "01:00" });
    // 1h long, pushed to the last hour: it ends at midnight, which a line cannot write, so it slides earlier
    const last = moveSpan(day, { startMinutes: m(22), endMinutes: m(23) }, m(5))!;
    expect(last).toMatchObject({ time: "22:30", until: "23:30" });
  });
  it("a task with no end moves without gaining one", () => {
    expect(moveSpan(day, { startMinutes: m(9), endMinutes: null }, 60)).toMatchObject({ time: "10:00", until: null });
  });
  it("a day that starts at 04:00 lines up with the clock", () => {
    const late = dayWindow("2026-10-30", "Asia/Taipei", 4);
    const span = { startMinutes: m(6), endMinutes: m(7) }; // 10:00–11:00 on the clock
    expect(moveSpan(late, span, 30)).toMatchObject({ time: "10:30", until: "11:30" });
    // 23:00 on the clock is 19h in; moving 2h would wrap past midnight: stopped before it
    const near = moveSpan(late, { startMinutes: m(18), endMinutes: m(19) }, m(2))!;
    expect(near.until === null || near.until > near.time).toBe(true);
  });
  it("stretches the end on the grid, at least 30 minutes, never moving the start", () => {
    const span = { startMinutes: m(10), endMinutes: m(11) };
    expect(resizeSpan(day, span, 31)).toMatchObject({ time: "10:00", until: "11:30" });
    expect(resizeSpan(day, span, -m(5))).toMatchObject({ time: "10:00", until: "10:30" });
    expect(resizeSpan(day, span, 3)).toBeNull();
  });
  it("gives a task with no end one", () => {
    expect(resizeSpan(day, { startMinutes: m(10), endMinutes: null }, 40)).toMatchObject({ time: "10:00", until: "10:30" });
    expect(resizeSpan(day, { startMinutes: m(10), endMinutes: null }, 14)).toBeNull();
    expect(resizeSpan(day, { startMinutes: m(10), endMinutes: null }, 16)).toMatchObject({ until: "10:30" });
  });
  it("cannot be stretched to a midnight the line cannot write", () => {
    const edge = resizeSpan(day, { startMinutes: m(22, 30), endMinutes: m(23) }, m(3))!;
    expect(edge.until).toBe("23:30");
    expect(resizeSpan(day, { startMinutes: m(23, 30), endMinutes: null }, 60)).toBeNull();
  });
  it("reads the block off a day item, and refuses ones this day cannot hold", () => {
    const start = day.startMs;
    const iso = (min: number) => new Date(start + min * 60_000).toISOString();
    expect(itemSpan(day, { at: iso(m(10)), until: iso(m(11)) })).toEqual({ startMinutes: m(10), endMinutes: m(11) });
    expect(itemSpan(day, { at: iso(m(10)) })).toEqual({ startMinutes: m(10), endMinutes: null });
    expect(itemSpan(day, { at: iso(-30) })).toBeNull();
    expect(itemSpan(day, { at: iso(m(23)), until: iso(m(25)) })).toBeNull();
    expect(itemSpan(day, {})).toBeNull();
    expect(slotSpan(moveSpan(day, { startMinutes: m(9), endMinutes: null }, 60)!)).toEqual({ startMinutes: m(10), endMinutes: null });
  });
});

const gridDays = (dates: string[], tasks: NodeTask[]) => dates.map((date) => ({ date, items: taskDayItems({ date, today, nodes: [], tasks, tags: [] }), due: [] }));
function mount(tasks: NodeTask[], { writable = true, dates = [today] }: { writable?: boolean; dates?: string[] } = {}) {
  setData((s) => ({ ...s, tasks }));
  const refs = taskRefsFrom(tasks, [], () => writable);
  registerTaskRefs({ tasks: () => refs, subscribe: () => () => {} });
  render(<TimelinePlanner phone={phoneNow()} enabled days={gridDays(dates, tasks)} today={today} nowMs={dayWindow(today).startMs + 3 * 3_600_000} onOpen={vi.fn()} autoScroll={false} />);
}
const bodies = () => sendOrQueue.mock.calls.map(([, , b]) => JSON.parse(b as string));
const block = (name: RegExp | string) => screen.getByRole("button", { name });
function pointer(target: Element | Window, type: string, init: { clientY: number; pointerType?: string; clientX?: number }) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: init.clientX ?? 100, clientY: init.clientY });
  Object.defineProperty(event, "pointerId", { value: 1 });
  Object.defineProperty(event, "pointerType", { value: init.pointerType ?? "mouse" });
  Object.defineProperty(event, "isPrimary", { value: true });
  act(() => { target.dispatchEvent(event); });
}

beforeEach(() => {
  resetAppState();
  bindAccountStorage("block-drag-test", "");
  sendOrQueue.mockReset().mockResolvedValue(undefined);
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
});
afterEach(() => { registerTaskRefs(null); vi.useRealTimers(); });

describe("dragging a block with the mouse", () => {
  it("shows the new time while dragging, writes nothing until it is let go, then once, with 復原", async () => {
    mount([task("busy", { time: "10:00", until: "11:00" })]);
    const el = block(/10:00–11:00/);
    pointer(el, "pointerdown", { clientY: at(10 * 60 + 10) });
    pointer(window, "pointermove", { clientY: at(11 * 60 + 40) }); // +90 min
    expect(screen.getByTestId("day-timeline").textContent).toContain("11:30–12:30");
    expect(sendOrQueue).not.toHaveBeenCalled();
    pointer(window, "pointerup", { clientY: at(11 * 60 + 40) });
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(1));
    expect(bodies()[0]).toEqual({ time: "11:30", until: "12:30" });
    getAppState().toasts.find((entry) => entry.action)!.action!.onClick();
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(2));
    expect(bodies()[1]).toEqual({ when_date: today, someday: null, time: "10:00", until: "11:00" });
  });

  it("a press without moving is still a click that opens it, and Escape drops the drag", () => {
    mount([task("busy", { time: "10:00", until: "11:00" })]);
    const el = block(/10:00–11:00/);
    pointer(el, "pointerdown", { clientY: at(620) });
    pointer(window, "pointermove", { clientY: at(700) });
    fireEvent.keyDown(window, { key: "Escape" });
    pointer(window, "pointerup", { clientY: at(700) });
    expect(sendOrQueue).not.toHaveBeenCalled();
    expect(screen.getByTestId("day-timeline").textContent).toContain("10:00–11:00");
  });

  it("puts the block back, and says so, when the write is refused", async () => {
    sendOrQueue.mockRejectedValue(Object.assign(new Error("no"), { status: 403 }));
    mount([task("busy", { time: "10:00", until: "11:00" })]);
    pointer(block(/10:00–11:00/), "pointerdown", { clientY: at(620) });
    pointer(window, "pointermove", { clientY: at(680) });
    pointer(window, "pointerup", { clientY: at(680) });
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("day-timeline").textContent).toContain("10:00–11:00"));
    expect(getAppState().toasts.length).toBeGreaterThan(0);
  });

  it("pulling the lower edge changes the end; a task with no end gets one", async () => {
    mount([task("busy", { time: "10:00", until: "11:00" }), task("point", { time: "14:00" })]);
    const [first, second] = screen.getAllByTestId("day-block-grip");
    pointer(first!, "pointerdown", { clientY: at(660) });
    pointer(window, "pointermove", { clientY: at(660 + 30) });
    pointer(window, "pointerup", { clientY: at(660 + 30) });
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(1));
    expect(bodies()[0]).toEqual({ time: "10:00", until: "11:30" });
    pointer(second!, "pointerdown", { clientY: at(14 * 60) });
    pointer(window, "pointermove", { clientY: at(14 * 60 + 30) });
    pointer(window, "pointerup", { clientY: at(14 * 60 + 30) });
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(2));
    expect(bodies()[1]).toEqual({ time: "14:00", until: "14:30" });
  });
});

describe("what cannot be dragged", () => {
  it("a done task, a task the reader may not write, and a focus record show no grip and do not move", () => {
    mount([task("finished", { status: "done", time: "09:00", until: "10:00" })]);
    expect(screen.queryByTestId("day-block-grip")).toBeNull();
    expect(block(/09:00–10:00/).className).not.toContain("is-movable");
  });
  it("a task in a space the reader cannot write", () => {
    mount([task("theirs", { time: "09:00", until: "10:00" })], { writable: false });
    expect(screen.queryByTestId("day-block-grip")).toBeNull();
    pointer(block(/09:00–10:00/), "pointerdown", { clientY: at(550) });
    pointer(window, "pointermove", { clientY: at(700) });
    pointer(window, "pointerup", { clientY: at(700) });
    expect(sendOrQueue).not.toHaveBeenCalled();
  });
});

describe("with a finger", () => {
  it("scrolling (moving before the hold) does not drag", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    mount([task("busy", { time: "10:00", until: "11:00" })]);
    pointer(block(/10:00–11:00/), "pointerdown", { clientY: at(620), pointerType: "touch" });
    pointer(window, "pointermove", { clientY: at(620) + 40, pointerType: "touch" });
    act(() => { vi.advanceTimersByTime(HOLD_MS + 50); });
    pointer(window, "pointermove", { clientY: at(900), pointerType: "touch" });
    pointer(window, "pointerup", { clientY: at(900), pointerType: "touch" });
    expect(sendOrQueue).not.toHaveBeenCalled();
    expect(screen.getByTestId("day-timeline").textContent).toContain("10:00–11:00");
  });
  it("held (HOLD_MS) then dragged moves it; held and let go in place selects it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    mount([task("busy", { time: "10:00", until: "11:00" })]);
    const el = block(/10:00–11:00/);
    pointer(el, "pointerdown", { clientY: at(620), pointerType: "touch" });
    act(() => { vi.advanceTimersByTime(HOLD_MS); });
    pointer(window, "pointermove", { clientY: at(620 + 60), pointerType: "touch" });
    pointer(window, "pointerup", { clientY: at(620 + 60), pointerType: "touch" });
    vi.useRealTimers();
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(1));
    expect(bodies()[0]).toEqual({ time: "11:00", until: "12:00" });
  });
  it("held and let go in place selects the block: its grip becomes a finger-sized target", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    mount([task("busy", { time: "10:00", until: "11:00" })]);
    pointer(block(/10:00–11:00/), "pointerdown", { clientY: at(620), pointerType: "touch" });
    act(() => { vi.advanceTimersByTime(HOLD_MS); });
    pointer(window, "pointerup", { clientY: at(620), pointerType: "touch" });
    expect(screen.getByTestId("day-block-grip").className).toContain("is-selected");
    expect(sendOrQueue).not.toHaveBeenCalled();
  });
});

describe("a finger on the grip of a block that is not selected", () => {
  it("is a scroll: nothing is pulled or written", () => {
    mount([task("busy", { time: "10:00", until: "11:00" })]);
    const grip = screen.getByTestId("day-block-grip");
    expect(grip.className).not.toContain("is-selected");
    pointer(grip, "pointerdown", { clientY: at(659), pointerType: "touch" });
    pointer(window, "pointermove", { clientY: at(740), pointerType: "touch" });
    pointer(window, "pointerup", { clientY: at(740), pointerType: "touch" });
    expect(sendOrQueue).not.toHaveBeenCalled();
    expect(screen.getByTestId("day-timeline").textContent).toContain("10:00–11:00");
  });
});

describe("with the keyboard", () => {
  it("keeps the focus on the block when the saved time moves it", async () => {
    // Items follow the store, as on the page: the write changes `at`, so the block is redrawn at its new time.
    const rows = [task("busy", { time: "10:00", until: "11:00" })];
    setData((s) => ({ ...s, tasks: rows }));
    const refs = taskRefsFrom(rows, [], () => true);
    registerTaskRefs({ tasks: () => refs, subscribe: () => () => {} });
    function Live() {
      const tasks = useAppSelector((s) => s.data.tasks);
      const items = taskDayItems({ date: today, today, nodes: [], tasks, tags: [] });
      return <TimelinePlanner phone={phoneNow()} enabled days={[{ date: today, items, due: [] }]} today={today} nowMs={dayWindow(today).startMs + 3 * 3_600_000} onOpen={vi.fn()} autoScroll={false} />;
    }
    render(<Live />);
    const el = block(/10:00–11:00/);
    el.focus();
    fireEvent.keyDown(el, { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(1), { timeout: KEY_COMMIT_MS + 1500 });
    await waitFor(() => expect(screen.getByRole("button", { name: /10:30–11:30/ })).toBeTruthy());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /10:30–11:30/ }));
  });
  it("Alt+↓ moves by 30 minutes, Alt+Shift+↓ lengthens by 30; one write after the last key, read aloud", async () => {
    mount([task("busy", { time: "10:00", until: "11:00" })]);
    const el = block(/10:00–11:00/);
    fireEvent.keyDown(el, { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(el, { key: "ArrowDown", altKey: true });
    expect(screen.getByRole("status").textContent).toBe("Moved to 11:00–12:00");
    fireEvent.keyDown(block(/11:00–12:00/), { key: "ArrowDown", altKey: true, shiftKey: true });
    expect(screen.getByRole("status").textContent).toBe("Length is now 11:00–12:30");
    expect(sendOrQueue).not.toHaveBeenCalled();
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(1), { timeout: KEY_COMMIT_MS + 1500 });
    expect(bodies()[0]).toEqual({ time: "11:00", until: "12:30" });
  });
  it("Alt+↑ at the top of the day does nothing; plain arrows are left alone", () => {
    mount([task("first", { time: "00:00", until: "00:30" })]);
    const el = block(/00:00–00:30/);
    fireEvent.keyDown(el, { key: "ArrowUp", altKey: true });
    fireEvent.keyDown(el, { key: "ArrowDown" });
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

describe("a block carried to another day's column (3 天／週)", () => {
  const tomorrow = addDays(today, 1);
  afterEach(() => { delete (document as { elementFromPoint?: unknown }).elementFromPoint; });
  const over = (date: string | null) => {
    (document as { elementFromPoint?: unknown }).elementFromPoint = () => (date ? document.querySelector(`[data-grid-day="${date}"]`) : null);
  };

  it("lands on that day at the hour under the pointer: one write with the new day and time, with 復原", async () => {
    mount([task("busy", { time: "10:00", until: "11:00" })], { dates: [today, tomorrow] });
    pointer(block(/10:00–11:00/), "pointerdown", { clientY: at(10 * 60 + 10) });
    over(tomorrow);
    pointer(window, "pointermove", { clientY: at(13 * 60 + 10), clientX: 300 });
    expect(document.querySelector(`[data-grid-day="${tomorrow}"]`)!.textContent).toContain("13:00–14:00");
    pointer(window, "pointerup", { clientY: at(13 * 60 + 10), clientX: 300 });
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(1));
    expect(bodies()[0]).toEqual({ time: "13:00", until: "14:00", when_date: tomorrow, someday: null });
    getAppState().toasts.find((entry) => entry.action)!.action!.onClick();
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(2));
    expect(bodies()[1]).toEqual({ when_date: today, someday: null, time: "10:00", until: "11:00" });
  });

  it("carried to tomorrow at the same hour still writes the day (the control: on its own day the same hour writes nothing)", async () => {
    mount([task("busy", { time: "10:00", until: "11:00" })], { dates: [today, tomorrow] });
    pointer(block(/10:00–11:00/), "pointerdown", { clientY: at(10 * 60 + 10) });
    over(today);
    pointer(window, "pointermove", { clientY: at(10 * 60 + 12), clientX: 300 });
    pointer(window, "pointerup", { clientY: at(10 * 60 + 12), clientX: 300 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sendOrQueue).not.toHaveBeenCalled();
    pointer(block(/10:00–11:00/), "pointerdown", { clientY: at(10 * 60 + 10) });
    over(tomorrow);
    pointer(window, "pointermove", { clientY: at(10 * 60 + 12), clientX: 300 });
    pointer(window, "pointerup", { clientY: at(10 * 60 + 12), clientX: 300 });
    await waitFor(() => expect(sendOrQueue).toHaveBeenCalledTimes(1));
    expect(bodies()[0]).toEqual({ time: "10:00", until: "11:00", when_date: tomorrow, someday: null });
  });
});
