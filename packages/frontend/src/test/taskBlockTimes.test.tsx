// A task planned more than once: what another place says about one of its times is that time's own, and a list of tasks
// shows the next time, not a day stored before it passed.

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { encodeTaskSpans } from "@onden/markdown/task-spans";
import { blockTimes } from "../lib/taskShown";
import { SlotTaskList } from "../modules/tasks/QuickAddSlot";
import { dayAndClock } from "../lib/localDate";
import { dayLabel } from "../modules/tasks/quickAddTask";
import type { NodeTask } from "../lib/api";

const shift = (days: number) => dayAndClock(new Date(Date.now() + days * 86_400_000)).today;
const times = encodeTaskSpans([{ id: "a", date: shift(2), start: "10:00", end: "12:00" }, { id: "b", date: shift(3), start: "15:00" }]);

describe("one of a task's several times", () => {
  it("a carried block has its own length, not the next time's", () => {
    const task = { when_date: shift(2), time: "10:00", until: "12:00", times };
    expect(blockTimes(task, "a")).toEqual({ time: "10:00", until: "12:00" });
    expect(blockTimes(task, "b")).toEqual({ time: "15:00", until: null });
  });

  it("the tasks offered for a slot say the next time's day, not a stored day that has passed", () => {
    const task = { id: "t1", title: "two times", when_date: shift(-5), times } as unknown as NodeTask;
    render(<SlotTaskList choices={[{ task, bucket: "upcoming" }]} today={shift(0)} typed={false} busy={false} onPick={() => {}} />);
    expect(screen.getByText(dayLabel(shift(2), shift(0)))).toBeTruthy();
  });
});
