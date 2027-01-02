// A task planned more than once, ticked: the day's blocks and the dots under the days ask the same question
// (lib/tasks drawnSpans), so a time that was still ahead when it was ticked leaves both.

import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { encodeTaskSpans } from "@onden/markdown/task-spans";
import { drawnSpans, taskDayItems } from "../lib/tasks";
import { useDayMarks } from "../modules/daily/useDayMarks";
import { dayAndClock } from "../lib/localDate";
import type { NodeTask } from "../lib/api";

vi.mock("../lib/data", async (original) => ({ ...await original<typeof import("../lib/data")>(), useWorkspaceTasksRead: () => ({ value: tasks }) }));
vi.mock("../lib/appStore", async (original) => ({ ...await original<typeof import("../lib/appStore")>(), useAllNodes: () => [] }));

const shift = (days: number) => dayAndClock(new Date(Date.now() + days * 86_400_000)).today;
let tasks: NodeTask[] = [];

describe("the times drawn for a ticked task planned more than once", () => {
  const spans = [{ id: "a", date: shift(-1), start: "10:00" }, { id: "b", date: shift(2), start: "10:00" }];
  const ticked = {
    id: "t1", title: "two times", status: "done", done_at: new Date().toISOString(), node_id: null,
    when_date: shift(2), time: "10:00", until: null, times: encodeTaskSpans(spans),
  } as unknown as NodeTask;

  it("keeps the one behind and drops the one ahead, in the blocks and the dots alike", () => {
    expect(drawnSpans(ticked, spans).map((s) => s.id)).toEqual(["a"]);
    const blocks = (date: string) => taskDayItems({ tasks: [ticked], nodes: [], tags: [], date, today: shift(0) } as never);
    expect(blocks(shift(-1))).toHaveLength(1);
    expect(blocks(shift(2))).toHaveLength(0);
    tasks = [ticked];
    const { result } = renderHook(() => useDayMarks(true));
    expect([...result.current.planned]).toEqual([shift(-1)]);
  });

  it("never draws the time with no day", () => {
    const withUndated = [...spans, { id: "undated", start: "14:00" }];
    for (const task of [ticked, { ...ticked, status: "todo", done_at: null } as NodeTask]) {
      expect(drawnSpans(task, withUndated).map((s) => s.id)).not.toContain("undated");
    }
  });

  it("draws every time while it is not done", () => {
    expect(drawnSpans({ ...ticked, status: "todo", done_at: null } as NodeTask, spans).map((s) => s.id)).toEqual(["a", "b"]);
  });
});
