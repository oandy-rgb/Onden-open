import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Presentation } from "lucide-react";
import NoteActionList from "../components/NoteActionList";
import { type ContentNode, type NodeEdge, type NodeTask } from "../lib/api";
import { setLocalePref } from "../lib/i18n";
import taskNoteFunctionRows from "../modules/tasks/noteFunctionRows";
import canvasNoteFunctionRows from "../modules/canvas/noteFunctionRows";
import dailyNoteFunctionRows from "../modules/daily/noteFunctionRows";
import aiNoteFunctionRows from "../modules/ai/noteFunctionRows";
import websiteNoteFunctionRows from "../modules/website/noteFunctionRows";
import slidesNoteFunctionRows from "../modules/slides/noteFunctionRows";
import { reviewModule } from "../modules/review";
import { websiteModule } from "../modules/website";
import type { NoteFunctionEnv, NoteFunctionRow } from "../modules";

vi.mock("../modules/tasks/openQuickAddTask", () => ({ openQuickAddTask: vi.fn() }));
import { openQuickAddTask } from "../modules/tasks/openQuickAddTask";
import type { SuggestionItem } from "@onden/contract";
import type { CanvasMembership } from "@onden/contract";

// What each module says about a note in 「有關」 (its sentence, with names that can be pressed) and offers under the ＋,
// with data and without. The panel knows no module; these are plain functions of NoteFunctionEnv.

const node = (id: string, extra: Partial<ContentNode> = {}): ContentNode => ({
  id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual", updated_at: "2026-10-01T00:00:00Z", ...extra,
});
const task = (id: string, extra: Partial<NodeTask> = {}): NodeTask => ({ id, node_id: "me", title: id, status: "todo", ...extra });
const nav = { openNote: vi.fn(), setMode: vi.fn(), openCanvas: vi.fn(), showContent: vi.fn() };
const env = (extra: Partial<NoteFunctionEnv> = {}): NoteFunctionEnv => ({
  node: node("me", { title: "Me" }), body: "", canEdit: true, online: true, nodes: [], edges: [], tasks: [], tasksLoading: false, canvasMemberships: [], suggestions: null, nav, ...extra,
});
const link = (source: string, target: string): NodeEdge =>
  ({ id: `${source}-${target}`, source_node_id: source, target_node_id: target, edge_type: "knowledge_link", status: "active", origin: "manual" });

const said = (row: NoteFunctionRow) => (row.line ?? []).map((part) => (typeof part === "string" ? part : part.text)).join("");
const names = (row: NoteFunctionRow) => (row.line ?? []).flatMap((part) => (typeof part === "string" ? [] : [part]));

beforeEach(() => { act(() => setLocalePref("en")); vi.clearAllMocks(); });
afterEach(() => { cleanup(); });

describe("任務", () => {
  it("with open tasks: how many and the nearest day, opening the Schedule page; 「＋ 任務」 into this note", () => {
    const [row] = taskNoteFunctionRows(env({ tasks: [
      task("write", { when_date: "2999-01-05" }), task("book", { deadline: "2999-01-03" }), task("x", { status: "done" }), task("other", { node_id: "elsewhere" }), task("a"),
    ] }));
    expect(row).toMatchObject({ id: "tasks", related: true });
    expect(said(row!)).toMatch(/^This note has 3 tasks, nearest Due .*\.$/);
    void row!.action!.run();
    expect(openQuickAddTask).toHaveBeenCalledWith({ id: "me", title: "Me" });
    names(row!)[0]!.run();
    expect(nav.setMode).toHaveBeenCalledWith("tasks");
  });
  it("while the tasks are read, a note with none yet is not offered as having none; unreadable says so", () => {
    expect(taskNoteFunctionRows(env({ tasksLoading: true }))[0]).toMatchObject({ related: false, status: "Loading…" });
    expect(taskNoteFunctionRows(env({ tasksUnreadable: true }))[0]).toMatchObject({ related: false, status: "Couldn't read the tasks kept on this device" });
  });
  it("without tasks it is offered under 「還能用在這則」; a viewer gets nothing", () => {
    const [row] = taskNoteFunctionRows(env());
    expect(row).toMatchObject({ related: false, status: "Add a task to this note" });
    expect(taskNoteFunctionRows(env({ canEdit: false }))).toEqual([]);
  });
});

describe("AI", () => {
  const item = (kind: SuggestionItem["kind"], base_text: string, new_text = "") => ({ kind, base_text, new_text }) as SuggestionItem;
  const items = [item("replace", "a"), item("title", "", ""), item("delete", "一段很長很長很長很長很長很長很長的文字"), item("comment", "d")];
  const suggestions = { pending: 2, items, acceptAll: vi.fn() };
  it("waiting places: the sentence goes to the first; accept all is under the ＋", () => {
    const [row] = aiNoteFunctionRows(env({ suggestions }));
    expect(said(row!)).toBe("2 places wait for your decision.");
    void row!.action!.run();
    expect(suggestions.acceptAll).toHaveBeenCalled();
    names(row!)[0]!.run();
    expect(nav.showContent).toHaveBeenCalled();
  });
  it("nothing waiting, no row; offline or read-only, no accept button", () => {
    expect(aiNoteFunctionRows(env())).toEqual([]);
    expect(aiNoteFunctionRows(env({ suggestions: { ...suggestions, pending: 0 } }))).toEqual([]);
    expect(aiNoteFunctionRows(env({ suggestions, online: false }))[0]!.action).toBeUndefined();
    expect(aiNoteFunctionRows(env({ suggestions, canEdit: false }))[0]!.action).toBeUndefined();
  });
});

describe("白板", () => {
  const memberships: CanvasMembership[] = [
    { canvas_id: "b1", canvas_title: "Plan", node_id: "me" }, { canvas_id: "b2", canvas_title: "", node_id: "me" }, { canvas_id: "b3", canvas_title: "Other", node_id: "x" },
  ];
  it("names the boards the note is on, each opening its board", () => {
    const [row] = canvasNoteFunctionRows(env({ canvasMemberships: memberships }));
    expect(said(row!)).toBe("Also on the whiteboard Plan and Untitled.");
    expect(row!.action).toBeUndefined();
    names(row!)[1]!.run();
    expect(nav.openCanvas).toHaveBeenCalledWith("b2");
  });
  it("on no board, no row", () => {
    expect(canvasNoteFunctionRows(env({ canvasMemberships: [memberships[2]!] }))).toEqual([]);
  });
});

describe("日記", () => {
  const day = (date: string) => node(`d${date}`, { title: date, slug: date });
  it("names the days whose diary links here, newest first, each opening that day", () => {
    const nodes = [node("me"), day("2026-10-28"), day("2026-10-31"), node("plain")];
    const edges = [link("d2026-10-28", "me"), link("d2026-10-31", "me"), link("plain", "me")];
    const [row] = dailyNoteFunctionRows(env({ nodes, edges }));
    expect(said(row!)).toMatch(/^In the diary of Oct 31.* and Oct 28.*\.$/);
    names(row!)[0]!.run();
    expect(nav.openNote).toHaveBeenCalledWith("d2026-10-31");
  });
  it("no day links here (or this is a day itself), no row", () => {
    expect(dailyNoteFunctionRows(env({ nodes: [node("me"), node("plain")], edges: [link("plain", "me")] }))).toEqual([]);
    const self = day("2026-10-31");
    expect(dailyNoteFunctionRows(env({ node: self, nodes: [self, day("2026-10-30")], edges: [link("d2026-10-30", self.id)] }))).toEqual([]);
  });
});

describe("command rows (簡報, 引用, 複習, 網站): the same type, now with a tie or without", () => {
  it("簡報: a note that splits into slides has a deck (page count, play); a plain note is only offered; no text, no row", () => {
    const deck = "# A\n---\n# B\n---\n# C";
    const [has] = slidesNoteFunctionRows(env({ body: deck }));
    expect(has).toMatchObject({ related: true, status: "Plays as 3 slides", action: { label: "Play slides" } });
    expect(slidesNoteFunctionRows(env({ body: "just text" }))[0]).toMatchObject({ related: false, status: "Play this note as slides" });
    expect(slidesNoteFunctionRows(env({ body: "  " }))).toEqual([]);
  });
  it("複習 keeps its row (about the note, no extra fields needed)", () => {
    // The two card on/off commands are palette-only (no row), like 「新增技能」; every command that has a row is well-formed.
    expect(reviewModule.noteCommands!.filter((command) => command.row).length).toBeGreaterThanOrEqual(2);
    for (const command of reviewModule.noteCommands!.filter((c) => c.row)) {
      expect(command.row?.related).toBeUndefined();
      expect(command.row?.describe(node("me"), "Q: a\nA: b")).toEqual(expect.any(String));
    }
  });
  it("網站: a note the site may show gets the site's own row, on it or kept off; a hidden note or one the reader can't edit gets none", () => {
    const publish = websiteModule.noteCommands!.find((c) => c.id === "a-publish-note")!;
    expect(publish.row!.related!(node("me"), "")).toBe(false);
    const [row] = websiteNoteFunctionRows(env());
    expect(row).toMatchObject({ id: "website", related: true });
    expect(row!.Custom).toBeDefined();
    expect(websiteNoteFunctionRows(env({ canEdit: false }))).toEqual([]);
    expect(websiteNoteFunctionRows(env({ node: node("me", { hidden: true }) }))).toEqual([]);
  });
});

describe("what the ＋ opens", () => {
  const row = (extra: Partial<NoteFunctionRow>): NoteFunctionRow => ({ id: "x", Icon: Presentation, name: "Name", related: true, status: "A sentence", ...extra });

  it("a button per thing that can be done (an idle function says what it does), and 「完整關係」; a row without one is not listed", () => {
    const run = vi.fn(); const full = vi.fn();
    render(<NoteActionList node={node("me")} onOpenFullRelations={full} rows={[
      row({ id: "t", name: "Tasks", related: false, status: "Add a task to this note", action: { label: "＋ Task", run } }),
      row({ id: "c", name: "Canvas" }),
    ]} />);
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /＋ Task/ })).toHaveTextContent("Add a task to this note");
    fireEvent.click(screen.getByRole("button", { name: /＋ Task/ }));
    expect(run).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Full relations" }));
    expect(full).toHaveBeenCalledWith("me");
  });

  it("does not repeat the function's name when the button already says it (「＋ 任務」, 「播放簡報」)", () => {
    render(<NoteActionList node={node("me")} onOpenFullRelations={() => {}} rows={[
      row({ id: "t", name: "任務", related: true, action: { label: "＋ 任務", run: () => {} } }),
      row({ id: "s", name: "簡報", related: true, action: { label: "播放簡報", run: () => {} } }),
      row({ id: "w", name: "白板", related: true, action: { label: "＋ 開一張新的", run: () => {} } }),
    ]} />);
    expect(screen.getByRole("button", { name: /＋ 任務/ }).textContent).toBe("＋ 任務");
    expect(screen.getByRole("button", { name: /播放簡報/ }).textContent).toBe("播放簡報");
    expect(screen.getByRole("button", { name: /開一張新的/ }).textContent).toBe("＋ 開一張新的白板");
  });

  it("a row the module draws itself (the site's) is shown as is", () => {
    const Custom = () => <span>site status</span>;
    render(<NoteActionList node={node("me")} onOpenFullRelations={() => {}} rows={[row({ id: "w", Custom })]} />);
    expect(screen.getByText("site status")).toBeInTheDocument();
  });
});
