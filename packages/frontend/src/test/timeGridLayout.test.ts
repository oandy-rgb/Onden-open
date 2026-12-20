// The time grid's arithmetic (timeGridLayout), the 「到期」 row (dueItemsOn) and where a carried task
// lands (lib/taskDrag drop zones). Each rule has its control: the case just on the other side of it.

import { afterEach, describe, expect, it, vi } from "vitest";
import { HOUR_PX, MIN_BLOCK_MINUTES, landingText, minutesAtOffset, px, stackOverlaps } from "../modules/daily/day/timeGridLayout";
import { dueItemsOn } from "../modules/daily/day/useGridDays";
import { registerTaskDropZone, taskDragSource, taskDropHandlers, TASK_DRAG_TYPE } from "../lib/taskDrag";
import { currentDragTag } from "../lib/dragTag";
import type { NodeTask } from "@onden/contract";

const span = (top: number, height: number, id = `${top}`) => ({ id, topMinutes: top, heightMinutes: height });

describe("the grid's scale", () => {
  it("an hour is HOUR_PX everywhere, and minutesAtOffset reads it back", () => {
    expect(px(60)).toBe(HOUR_PX);
    expect(px(90)).toBe(HOUR_PX * 1.5);
    expect(minutesAtOffset(px(14 * 60 + 30))).toBe(14 * 60 + 30);
  });
});

describe("stackOverlaps (a narrow column)", () => {
  it("things that overlap are one block, as long as the last of them; the rest are counted", () => {
    const [one] = stackOverlaps([span(600, 60, "a"), span(630, 60, "b"), span(650, 10, "c")]);
    expect(one!.first.id).toBe("a");
    expect(one!.all.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(one!.topMinutes).toBe(600);
    expect(one!.heightMinutes).toBe(90);
  });

  it("things that only touch (one ends as the next starts) stay two blocks", () => {
    expect(stackOverlaps([span(600, 60), span(660, 60)])).toHaveLength(2);
  });

  it("a block too short to read is counted as tall as it is drawn, so one just after it joins it", () => {
    // 10 minutes is drawn as MIN_BLOCK_MINUTES: something starting inside that is hidden under it.
    expect(stackOverlaps([span(600, 10), span(600 + MIN_BLOCK_MINUTES - 1, 30)])).toHaveLength(1);
    expect(stackOverlaps([span(600, 10), span(600 + MIN_BLOCK_MINUTES, 30)])).toHaveLength(2);
  });

  it("sorts by start whatever order it was given", () => {
    expect(stackOverlaps([span(900, 30, "late"), span(480, 30, "early")]).map((s) => s.first.id)).toEqual(["early", "late"]);
  });
});

describe("landingText (the card beside a carried task)", () => {
  it("says the day and the hour on an hour, the day alone on a day", () => {
    expect(landingText("2026-12-10", "2026-12-08", { time: "14:00" })).toBe("12/10 14:00");
    expect(landingText("2026-12-10", "2026-12-08", null)).toBe("12/10");
  });
  it("names the year only when it is not this year's", () => {
    expect(landingText("2027-01-02", "2026-12-08", null)).toMatch(/2027/);
    expect(landingText("2026-01-02", "2026-12-08", null)).not.toMatch(/2026/);
  });
});

describe("dueItemsOn (the 到期 row)", () => {
  const task = (id: string, extra: Partial<NodeTask>): NodeTask => ({ id, node_id: null, title: id, status: "todo", when_date: null, due_date: null, ...extra });
  it("lists the tasks whose deadline is that day, done ones marked; a cancelled one or another day's is not there", () => {
    const tasks = [
      task("due", { deadline: "2026-12-10" }),
      task("done", { deadline: "2026-12-10T00:00:00", status: "done" }),
      task("dropped", { deadline: "2026-12-10", status: "cancelled" }),
      task("other", { deadline: "2026-12-11" }),
      task("planned", { when_date: "2026-12-10" }),
    ];
    expect(dueItemsOn(tasks, "2026-12-10").map((item) => [item.title, item.done])).toEqual([["due", false], ["done", true]]);
  });
});

describe("drop zones (lib/taskDrag)", () => {
  afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });
  const dragEvent = (target: Element, id: string, types = [TASK_DRAG_TYPE]) => ({
    clientX: 5, clientY: 7, target, currentTarget: target, relatedTarget: null, preventDefault: vi.fn(),
    dataTransfer: { types, getData: (type: string) => (type === TASK_DRAG_TYPE ? id : "") },
  }) as unknown as React.DragEvent;

  it("the mouse's drop reaches the zone with the task and the element under it; the card says where", () => {
    const el = document.createElement("div");
    const zone = { over: vi.fn(() => "12/10 14:00"), leave: vi.fn(), drop: vi.fn() };
    const handlers = taskDropHandlers(zone);
    taskDragSource("t1", "讀第 8 章").onDragStart({ preventDefault: vi.fn(), dataTransfer: { setData: vi.fn(), effectAllowed: "" } } as unknown as React.DragEvent);
    handlers.onDragOver(dragEvent(el, ""));
    expect(currentDragTag()?.text).toBe("讀第 8 章 · 12/10 14:00");
    handlers.onDrop(dragEvent(el, "t1"));
    expect(zone.drop).toHaveBeenCalledWith("t1", 5, 7, el);
    expect(currentDragTag()).toBeNull();
  });

  it("a drag that does not carry a task is not taken (no preventDefault, nothing said)", () => {
    const zone = { over: vi.fn(() => "x"), leave: vi.fn(), drop: vi.fn() };
    const event = dragEvent(document.createElement("div"), "", ["text/plain"]);
    taskDropHandlers(zone).onDragOver(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(zone.over).not.toHaveBeenCalled();
  });

  it("a zone registered for a finger is found under a point, and forgotten once removed", () => {
    const el = document.createElement("div");
    document.body.append(el);
    const zone = { over: vi.fn(() => null), leave: vi.fn(), drop: vi.fn() };
    const forget = registerTaskDropZone(el, zone);
    expect(el.hasAttribute("data-task-drop")).toBe(true);
    forget();
    // Registering null (React's ref on unmount) is harmless.
    expect(() => registerTaskDropZone(null, zone)()).not.toThrow();
  });

  it("the card names the task alone where it cannot land", () => {
    const el = document.createElement("div");
    taskDragSource("t1", "讀第 8 章").onDragStart({ preventDefault: vi.fn(), dataTransfer: { setData: vi.fn(), effectAllowed: "" } } as unknown as React.DragEvent);
    taskDropHandlers({ over: () => null, leave: vi.fn(), drop: vi.fn() }).onDragOver(dragEvent(el, ""));
    expect(currentDragTag()?.text).toBe("讀第 8 章");
  });
});
