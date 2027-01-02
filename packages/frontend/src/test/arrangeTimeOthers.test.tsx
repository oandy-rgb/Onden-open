// @vitest-environment jsdom
// 「安排時間」 borrows the day's time grid: only the task being arranged can be moved there, and the day's other
// things are looked at, not used.

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ArrangeTime from "../modules/daily/day/ArrangeTime";
import { resetAppState } from "../lib/appStore";
import { todayId } from "../lib/localDate";
import { clockInstant } from "../lib/dayWindow";

const TODAY = todayId();
const other = { kind: "task" as const, title: "Other", ref: { type: "task" as const, id: "o1" }, past: false, done: false,
  at: clockInstant(TODAY, "19:00"), until: clockInstant(TODAY, "20:00") };

vi.mock("../modules/daily/day/useGridDays", () => ({ useGridDays: () => ({ days: [{ date: TODAY, items: [other], due: [], external: [] }], nowMs: 0, external: [] }) }));
vi.mock("../lib/taskRefs", async (original) => ({ ...await original<object>(), useTaskRefs: () => [], taskRefById: () => ({ task: { writable: true } }) }));
vi.mock("../lib/data", async (original) => ({ ...await original<object>(), useWorkspaceTasksRead: () => ({ value: [
  { id: "t1", title: "Write", status: "todo", node_id: null, when_date: TODAY, time: "09:00", until: "10:00" },
] }) }));

afterEach(() => { cleanup(); resetAppState(); });

describe("「安排時間」的時間格", () => {
  it("lets only this task's times move, and adds nothing on another task's block", () => {
    const onChange = vi.fn();
    const { container } = render(<ArrangeTime taskId="t1" spans={[{ id: "first", date: TODAY, start: "09:00", end: "10:00" }]} date={TODAY}
      selected={null} today={TODAY} canAdd onShow={() => {}} onChange={onChange} />);
    const block = (title: string) => [...container.querySelectorAll<HTMLElement>(".day-block")].find((el) => el.textContent!.includes(title))!;
    expect(block("Write")).toHaveClass("is-movable");
    expect(block("Write")).not.toHaveClass("is-fixed");
    expect(block("Other")).not.toHaveClass("is-movable");
    expect(block("Other")).toHaveClass("is-fixed");
    fireEvent.click(block("Other"));
    fireEvent.keyDown(block("Other"), { key: "ArrowDown", altKey: true });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(container.querySelector("[data-grid-day]")!);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("adds nothing when the mouse pressed on another task's block is let go on an empty hour", () => {
    const onChange = vi.fn();
    const { container } = render(<ArrangeTime taskId="t1" spans={[{ id: "first", date: TODAY, start: "09:00", end: "10:00" }]} date={TODAY}
      selected={null} today={TODAY} canAdd onShow={() => {}} onChange={onChange} />);
    const other = [...container.querySelectorAll(".day-block")].find((el) => el.textContent!.includes("Other"))!;
    const column = container.querySelector("[data-grid-day]")!;
    // A browser gives that click to what holds both ends: the column.
    fireEvent.pointerDown(other);
    fireEvent.click(column);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerDown(column);
    fireEvent.click(column);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
