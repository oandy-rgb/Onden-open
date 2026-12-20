const create = vi.fn(async (_note: unknown) => ({ status: "accepted" }));
vi.mock("../lib/data", () => ({
  noteWriter: { create: (note: unknown) => create(note) },
  writeErrors: { report: vi.fn() },
  propertyWriter: { set: vi.fn(), remove: vi.fn() },
}));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SCHEDULE_ATTR, classNoteKey, decodeNoteSchedule, encodeNoteSchedule } from "@onden/markdown/note-schedule";
import CourseSlotEditor from "../components/CourseSlotEditor";
import CourseSlotLine from "../components/CourseSlotLine";
import { propertyWriter } from "../lib/data";
import { noWorkspaceData } from "../lib/api";
import type { ContentNode } from "@onden/contract";
import { resetAppState } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";
import { classNoteTitle, inWeekOrder, meetingNow, slotPhrase } from "../lib/courseSlots";

// A course note's weekly class times in the grey line under its title: the words, the entry for a folder note with
// none, and 「開今天的課堂筆記」 while a class is on — made once, then found again by its mark, never by its title.

const COURSE = "11111111-1111-4111-8111-111111111111";
const schedule = encodeNoteSchedule({ slots: [{ id: "thu", weekday: 4, start: "13:10", end: "15:00" }, { id: "tue", weekday: 2, start: "10:10", end: "12:00" }] });
const course = (attrs: Record<string, string> = { [SCHEDULE_ATTR.schedule]: schedule }): ContentNode =>
  ({ id: COURSE, title: "微積分", slug: "calc", markdown: "", node_type: "content", source_type: "manual", attrs });
const child: ContentNode = { id: "c1", title: "講義", slug: "c1", markdown: "", node_type: "content", source_type: "manual", parent_id: COURSE };
const zh = ((key: string, vars?: Record<string, string | number>) =>
  key.replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? ""))) as never;

function at(nodes: ContentNode[], when: Date) {
  vi.setSystemTime(when);
  resetAppState({ data: { ...noWorkspaceData, nodes }, online: true });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await setLocalePref("zh-TW");
  create.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe("the words", () => {
  it("say the weekday and times plainly, Monday first; the class note's title is month/day", () => {
    expect(inWeekOrder([{ weekday: 4, start: "13:10", end: "15:00" }, { weekday: 2, start: "10:10", end: "12:00" }]).map((s) => s.weekday)).toEqual([2, 4]);
    expect(slotPhrase({ weekday: 2, start: "10:10", end: "12:00" }, zh)).toBe("Every Tue. 10:10–12:00");
    expect(classNoteTitle("2026-12-08", zh)).toBe("12/8 class notes");
  });

  it("meetingNow: start ≤ now < end, on the slot's weekday only (negative controls at both edges and another day)", () => {
    const n = course();
    expect(meetingNow(n, "2026-12-08", "10:10")?.slotId).toBe("tue");
    expect(meetingNow(n, "2026-12-08", "11:59")?.slotId).toBe("tue");
    expect(meetingNow(n, "2026-12-08", "12:00")).toBeNull();
    expect(meetingNow(n, "2026-12-08", "10:09")).toBeNull();
    expect(meetingNow(n, "2026-12-09", "11:00")).toBeNull();
    expect(meetingNow(n, "2026-12-10", "14:00")?.slotId).toBe("thu");
  });
});

describe("CourseSlotLine", () => {
  it("shows the class times in plain words, never the stored value", () => {
    at([course()], new Date(2026, 11, 9, 9, 0)); // a Wednesday: no class on
    render(<CourseSlotLine node={course()} canEdit onOpenNote={() => {}} />);
    const line = screen.getByTestId("course-slot-line");
    expect(line.textContent).toContain("每週二 10:10–12:00");
    expect(line.textContent).toContain("每週四 13:10–15:00");
    expect(line.textContent).not.toMatch(/[{}"]|tue|thu/);
    expect(screen.queryByTestId("course-slot-today")).toBeNull();
  });

  it("offers 「＋ 上課時間」 only on a folder note someone may edit (negative controls: a plain note, read-only)", () => {
    const plain = course({});
    at([plain, child], new Date(2026, 11, 9, 9, 0));
    const { unmount } = render(<CourseSlotLine node={plain} canEdit />);
    expect(screen.getByTestId("course-slot-add").textContent).toContain("上課時間");
    unmount();
    const { container: readOnly, unmount: u2 } = render(<CourseSlotLine node={plain} canEdit={false} />);
    expect(readOnly.textContent).toBe("");
    u2();
    at([plain], new Date(2026, 11, 9, 9, 0));
    const { container: leaf } = render(<CourseSlotLine node={plain} canEdit />);
    expect(leaf.textContent).toBe("");
  });

  it("during class: the first press makes 「12/8 課堂筆記」 under the course, marked with the slot and day", async () => {
    at([course()], new Date(2026, 11, 8, 10, 30)); // Tuesday 10:30
    const opened: string[] = [];
    render(<CourseSlotLine node={course()} canEdit onOpenNote={(id) => opened.push(id)} />);
    await act(async () => { fireEvent.click(screen.getByTestId("course-slot-today")); });
    expect(create).toHaveBeenCalledTimes(1);
    const made = create.mock.calls[0]![0] as { id: string; title: string; parent_id: string; attributes: Array<{ key: string; value: string }> };
    expect(made).toMatchObject({ title: "12/8 課堂筆記", parent_id: COURSE });
    expect(made.attributes).toEqual([{ key: SCHEDULE_ATTR.classNote, value: classNoteKey(COURSE, "tue", "2026-12-08") }]);
    expect(opened).toEqual([made.id]);
  });

  it("the same day again opens the note it made — found by its mark even after a rename — and makes none", async () => {
    const renamed: ContentNode = { ...child, id: "made", title: "極限的定義（改過標題）", attrs: { [SCHEDULE_ATTR.classNote]: classNoteKey(COURSE, "tue", "2026-12-08") } };
    at([course(), renamed], new Date(2026, 11, 8, 11, 59));
    const opened: string[] = [];
    render(<CourseSlotLine node={course()} canEdit onOpenNote={(id) => opened.push(id)} />);
    await act(async () => { fireEvent.click(screen.getByTestId("course-slot-today")); });
    expect(create).not.toHaveBeenCalled();
    expect(opened).toEqual(["made"]);
  });

  it("negative control: a note titled like the class note but without the mark is not taken for it", async () => {
    const lookalike: ContentNode = { ...child, id: "same-title", title: "12/8 課堂筆記" };
    at([course(), lookalike], new Date(2026, 11, 8, 10, 10));
    render(<CourseSlotLine node={course()} canEdit onOpenNote={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByTestId("course-slot-today")); });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("negative control: last week's class note is not today's; and after the class ends the button is gone", async () => {
    const lastWeek: ContentNode = { ...child, id: "old", attrs: { [SCHEDULE_ATTR.classNote]: classNoteKey(COURSE, "tue", "2026-12-01") } };
    at([course(), lastWeek], new Date(2026, 11, 8, 10, 30));
    const { unmount } = render(<CourseSlotLine node={course()} canEdit onOpenNote={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByTestId("course-slot-today")); });
    expect(create).toHaveBeenCalledTimes(1);
    unmount();
    at([course()], new Date(2026, 11, 8, 12, 0));
    render(<CourseSlotLine node={course()} canEdit onOpenNote={() => {}} />);
    expect(screen.queryByTestId("course-slot-today")).toBeNull();
  });
});

describe("CourseSlotEditor", () => {
  const one = encodeNoteSchedule({ slots: [{ id: "tue", weekday: 2, start: "10:10", end: "12:00" }] });
  beforeEach(() => { vi.mocked(propertyWriter.set).mockReset(); vi.mocked(propertyWriter.remove).mockReset(); });

  it("deleting the last slot still saves from the value it opened with, so a slot another device added meanwhile is kept", async () => {
    at([course({ [SCHEDULE_ATTR.schedule]: one })], new Date(2026, 11, 9, 9, 0));
    vi.mocked(propertyWriter.set).mockResolvedValue(undefined as never);
    const onClose = vi.fn();
    render(<CourseSlotEditor node={course({ [SCHEDULE_ATTR.schedule]: one })} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "刪除這個時段" }));
    await act(async () => { fireEvent.submit(screen.getByTestId("course-slot-editor")); });
    expect(propertyWriter.remove).not.toHaveBeenCalled();
    expect(propertyWriter.set).toHaveBeenCalledTimes(1);
    const [nodeId, key, value, options] = vi.mocked(propertyWriter.set).mock.calls[0]!;
    expect([nodeId, key, options]).toEqual([COURSE, SCHEDULE_ATTR.schedule, { base: one }]);
    expect(decodeNoteSchedule(value as string)?.slots).toEqual([]);
    expect(onClose).toHaveBeenCalled();
  });

  it("a refused save keeps the dialog open and the rows as they were edited", async () => {
    at([course({ [SCHEDULE_ATTR.schedule]: one })], new Date(2026, 11, 9, 9, 0));
    vi.mocked(propertyWriter.set).mockRejectedValue(new Error("refused"));
    const onClose = vi.fn();
    render(<CourseSlotEditor node={course({ [SCHEDULE_ATTR.schedule]: one })} onClose={onClose} />);
    fireEvent.click(screen.getByTestId("course-slot-new"));
    await act(async () => { fireEvent.submit(screen.getByTestId("course-slot-editor")); });
    expect(propertyWriter.set).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button", { name: "刪除這個時段" })).toHaveLength(2);
  });
});
