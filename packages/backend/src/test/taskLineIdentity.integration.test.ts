// A task line keeps its task through whole-text writes (no editor ChangeSet): an agent, an import, another device, `updateNode`.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { Hono } from "hono";
import { beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { ChangeSet, Text } from "@codemirror/state";
import { dropPlaces, movableBlockAt, moveBlockTo } from "@onden/markdown/movable-blocks";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import type { ActorCtx } from "../types.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import tasksRouter from "../modules/tasks/routes.js";
import reviewRouter from "../modules/review/routes.js";
import { updateNode } from "../services/nodeUpdate.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { checkAsync } from "./helpers/propsConfig.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "task-identity-admin", name: "Tasks", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
registerShippedModules();

type Task = { id: string; title: string; due: string | null; deleted: boolean };
const tasksOf = async (noteId: string): Promise<Task[]> => (await q<Task>(
  `SELECT t.id::text, t.title, d.value AS due, t.deleted_at IS NOT NULL AS deleted
     FROM content_nodes t
     JOIN node_attributes s ON s.node_id = t.id AND s.key = '_task_status'
     LEFT JOIN node_attributes d ON d.node_id = t.id AND d.key = '_task_when'
    WHERE t.parent_id = $1 ORDER BY t.title, t.created_at`, [noteId])).rows;

const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/tasks", tasksRouter);
app.route("/review", reviewRouter);
const send = (url: string, method: string, body: unknown) => app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** A note saved as `markdown`, each live task of it dated, and the tasks as they stand. */
async function note(markdown: string) {
  const res = await send("/nodes", "POST", { title: `n ${randomUUID().slice(0, 6)}`, markdown });
  expect(res.status).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  let day = 10;
  for (const task of await tasksOf(id)) expect((await send(`/tasks/${task.id}`, "PATCH", { due_date: `2027-01-${day++}` })).status).toBe(200);
  return { id, tasks: await tasksOf(id) };
}
/** One whole-text write, as an agent or another device makes it. */
const write = (id: string, markdown: string) => updateNode(workspaceId, id, { markdown }, { actor, source: "agent" });
const identity = (tasks: Task[]) => tasks.map(({ id, title, due, deleted }) => ({ id, title, due, deleted }));

describe.skipIf(!isTestDb)("task lines keep their task through whole-text writes", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Task identity',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });

  it("two paragraphs swapped, the tagged line keeps its task", async () => {
    const { id, tasks } = await note("- [ ] 寫第三章作業 {task, operating-systems}\n\n晚點再說\n\n讀完第五章 {operating-systems}");
    await write(id, "讀完第五章 {operating-systems}\n\n晚點再說\n\n- [ ] 寫第三章作業 {task, operating-systems}");
    expect(identity(await tasksOf(id))).toEqual(identity(tasks));
  });

  it("two task lines swapped, each keeps its task and date", async () => {
    const { id, tasks } = await note("- [ ] 寫第三章作業 {task, operating-systems}\n\n晚點再說\n\n- [ ] 讀完第五章 {task, operating-systems}");
    await write(id, "- [ ] 讀完第五章 {task, operating-systems}\n\n晚點再說\n\n- [ ] 寫第三章作業 {task, operating-systems}");
    expect(identity(await tasksOf(id))).toEqual(identity(tasks));
  });

  // Two task lines with the same words: a write that leaves as many of them as there were keeps both tasks and dates, paired in order; one
  // that leaves fewer keeps one of the original tasks on each line left, never a new one.
  const twice = "- [ ] 運動 {task}";
  const live = (now: Task[]) => now.filter((t) => !t.deleted).map(({ id, due }) => ({ id, due }));
  it.each([
    ["the paragraph between them moved to the top", `${twice}\n\n中間的說明在這裡\n\n${twice}`, `中間的說明在這裡\n\n${twice}\n\n${twice}`],
    ["two days swapped (single line breaks)", `## 週一\n${twice}\n## 週二\n${twice}`, `## 週二\n${twice}\n## 週一\n${twice}`],
  ])("two same-worded task lines, %s, keep both tasks and dates", async (_, before, after) => {
    const { id, tasks } = await note(before);
    expect(tasks).toHaveLength(2);
    await write(id, after);
    expect(live(await tasksOf(id))).toEqual(live(tasks));
  });
  it("a third same-worded task line added on top keeps both tasks and dates and adds one", async () => {
    const { id, tasks } = await note(`${twice}\n\n中間的說明在這裡\n\n${twice}`);
    await write(id, `${twice}\n\n${twice}\n\n中間的說明在這裡\n\n${twice}`);
    const now = live(await tasksOf(id));
    expect(now).toHaveLength(3);
    expect(now.filter((t) => t.due !== null)).toEqual(live(tasks));
  });
  // Too large to diff line by line: the copies are paired in order when none of them went, as a write that leaves as many of them does.
  const paste = Array.from({ length: 2100 }, (_, i) => `第${i}行`).join("\n");
  it.each([
    ["at the end", (before: string) => `${before}\n\n${paste}`],
    ["at the top", (before: string) => `${paste}\n\n${before}`],
  ])("two same-worded task lines keep both tasks and dates when 2100 lines are pasted %s", async (_, pasted) => {
    const before = `${twice}\n\n中間的說明在這裡\n\n${twice}`;
    const { id, tasks } = await note(before);
    await write(id, pasted(before));
    expect(live(await tasksOf(id))).toEqual(live(tasks));
  });
  it("one of two same-worded task lines removed with the paragraph between them: the line left keeps one of the two tasks", async () => {
    const { id, tasks } = await note(`${twice}\n\n中間的說明在這裡\n\n${twice}`);
    await write(id, twice);
    const now = live(await tasksOf(id));
    expect(now).toHaveLength(1);
    expect(live(tasks)).toContainEqual(now[0]);
  });

  it("a tag added to a task line and a paragraph added after it in one write", async () => {
    const { id, tasks } = await note("- [ ] 買牛奶和蛋 {task}\n");
    await write(id, "- [ ] 買牛奶和蛋 {task, 家務}\n\n會議記錄今天沒有結論\n");
    expect(identity(await tasksOf(id))).toEqual(identity(tasks));
  });

  it("a word changed in a task line and a paragraph added after it in one write", async () => {
    const { id, tasks } = await note("- [ ] 買牛奶和蛋 {task}\n");
    await write(id, "- [ ] 買牛奶和雞蛋 {task}\n\n會議記錄今天沒有結論\n");
    expect(identity(await tasksOf(id))).toEqual([{ ...identity(tasks)[0]!, title: "買牛奶和雞蛋" }]);
  });

  it("a task line moved back and edited by one write (#3446)", async () => {
    const { id, tasks } = await note("這週的事\n\n- [ ] 買牛奶 和蛋 {task}");
    await write(id, "- [ ] 買牛奶 和蛋 {task}\n\n這週的事");
    await write(id, "這週的事\n\n- [ ] 買牛奶 {task}");
    expect(identity(await tasksOf(id))).toEqual([{ ...identity(tasks)[0]!, title: "買牛奶" }]);
  });

  // A line in a box is not a whole line of its own words: the same task outside the box must not be taken for it.
  const boxed = [
    ["checked in a callout", "> [!todo] 本週\n> - [ ] 寫第三章作業 {task}", "> [!todo] 本週\n> - [x] 寫第三章作業 {task}", "- [ ] 寫第三章作業 {task}"],
    ["words added in a callout", "> [!todo] 本週\n> - [ ] 交報告 {task}", "> [!todo] 本週\n> - [ ] 交報告初稿 {task}", "- [ ] 交報告 {task}"],
    ["a word changed in a quote", "> - [ ] 買牛奶和蛋 {task}", "> - [ ] 買牛奶和雞蛋 {task}", "- [ ] 買牛奶和蛋 {task}"],
    ["a tag added in a callout", "> [!todo] 本週\n> - [ ] 寫第三章作業 {task}", "> [!todo] 本週\n> - [ ] 寫第三章作業 {task, os}", "- [ ] 寫第三章作業 {task}"],
  ];
  const sameTasks = (now: Task[], was: Task[]) => {
    expect(now.filter((t) => t.deleted)).toEqual([]);
    expect(now.map(({ id, due }) => ({ id, due })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(was.map(({ id, due }) => ({ id, due })).sort((a, b) => a.id.localeCompare(b.id)));
  };
  it.each(boxed)("a task %s, beside the same words outside the box, keeps its task and date", async (_, inBox, edited, outside) => {
    const { id, tasks } = await note(`${inBox}\n\n${outside}`);
    expect(tasks).toHaveLength(2);
    await write(id, `${edited}\n\n${outside}`);
    sameTasks(await tasksOf(id), tasks);
  });
  // Which of the two same-titled tasks is the one in the box is not read here: each is checked in a note of its own.
  it.each([0, 1])("checking either of two same-worded tasks from the task list, one in a callout, keeps both tasks (task %i)", async (which) => {
    const { id, tasks } = await note("> [!todo] 本週\n> - [ ] 寫第三章作業 {task}\n\n- [ ] 寫第三章作業 {task}");
    expect(tasks).toHaveLength(2);
    expect((await send(`/tasks/${tasks[which]!.id}`, "PATCH", { status: "done" })).status).toBe(200);
    sameTasks(await tasksOf(id), tasks);
  });

  // Words and tag both change, so only the character diff can place the line: the paragraph added under it must be its own edit.
  it("a word changed, a tag added and a paragraph added after a task line in one write", async () => {
    const { id, tasks } = await note("- [ ] 買牛奶和蛋 {task}\n");
    await write(id, "- [ ] 買牛奶和麵包 {task, 家務}\n\n會議記錄今天沒有結論\n");
    expect(identity(await tasksOf(id))).toEqual([{ ...identity(tasks)[0]!, title: "買牛奶和麵包" }]);
  });

  it("a long tag added to a short task line keeps its task", async () => {
    const { id, tasks } = await note("- [ ] 讀完第五章 {task}");
    await write(id, "- [ ] 讀完第五章 {task, distributed-systems-seminar}");
    expect(identity(await tasksOf(id))).toEqual(identity(tasks));
  });

  it("lines of one character, or that differ only in their tags, are not exchanged", async () => {
    const { id, tasks } = await note("- [ ] 讀 {task, operating-systems}\n\n筆記 {a}\n\n筆記 {b}\n\n晚點再說");
    await write(id, "晚點再說\n\n筆記 {a}\n\n筆記 {b}\n\n- [ ] 讀 {task, operating-systems}");
    expect(identity(await tasksOf(id))).toEqual(identity(tasks));
  });

  // The editor's own save: the menu and keys move a block with these changes (frontend lib/editorBlockMove.ts).
  it.each([["a plain paragraph", "讀完第五章 {operating-systems}"], ["another task", "- [ ] 讀完第五章 {task, operating-systems}"]])(
    "the editor moves a task line under %s and saves its own changes", async (_, last) => {
      const before = `- [ ] 寫第三章作業 {task, operating-systems}\n\n晚點再說\n\n${last}`;
      const { id, tasks } = await note(before);
      const block = movableBlockAt(before, 0)!;
      const moved = moveBlockTo(before, block, dropPlaces(before, block).at(-1)!)!;
      const changes = ChangeSet.of(moved.changes, before.length);
      const after = changes.apply(Text.of(before.split("\n"))).toString();
      expect(after.indexOf("寫第三章作業")).toBeGreaterThan(after.indexOf("讀完第五章"));
      await updateNode(workspaceId, id, { markdown: after }, { actor, baseMarkdown: before, bodyChange: { changes: changes.toJSON(), device: "test" } });
      expect(identity(await tasksOf(id))).toEqual(identity(tasks));
    });

  it("the editor adds a tag to a task line and a paragraph after it, and saves its own changes", async () => {
    const before = "- [ ] 買牛奶和蛋 {task}\n";
    const { id, tasks } = await note(before);
    const changes = ChangeSet.of([{ from: before.indexOf("}"), insert: ", 家務" }, { from: before.indexOf("}") + 1, insert: "\n\n會議記錄今天沒有結論" }], before.length);
    const after = changes.apply(Text.of(before.split("\n"))).toString();
    await updateNode(workspaceId, id, { markdown: after }, { actor, baseMarkdown: before, bodyChange: { changes: changes.toJSON(), device: "test" } });
    expect(identity(await tasksOf(id))).toEqual(identity(tasks));
  });

  // A task line's words can also stand in a plain line, a heading or an untagged box; the task stays with the task line that was edited.
  it.each([
    ["sub-items repeat its words", "- [ ] 寫第三章作業 {task}", "- [ ] 寫第三章作業和第四章作業 {task}\n  - [ ] 寫第三章作業\n  - [ ] 寫第四章作業"],
    ["the old words stay as a ticked box", "- [ ] 寫第三章作業 {task}", "- [ ] 寫第四章作業 {task}\n\n- [x] 寫第三章作業"],
    ["the old words become a heading", "- [ ] 寫第三章作業 {task}", "## 寫第三章作業\n\n- [ ] 寫第三章作業的草稿 {task}"],
    ["the old words become a paragraph", "- [ ] 買牛奶 {task}", "- [ ] 買豆漿 {task}\n\n買牛奶"],
  ])("a task line edited while %s keeps its task", async (_, before, after) => {
    const { id, tasks } = await note(before);
    await write(id, after);
    expect((await tasksOf(id)).map(({ id, due, deleted }) => ({ id, due, deleted }))).toEqual(tasks.map(({ id, due, deleted }) => ({ id, due, deleted })));
  });

  // The old words can also stand in a line that keeps fewer of the tags: another kind of thing, which the anchor does not go to.
  it.each([
    ["sub-items with the course tag repeat its words", "- [ ] 寫第三章作業 {task, os}", "- [ ] 寫第三章和第四章作業 {task, os}\n  - [ ] 寫第三章作業 {os}\n  - [ ] 寫第四章作業 {os}"],
    ["the old words stay ticked with the course tag", "- [ ] 寫第三章作業 {task, os}", "- [ ] 寫第四章作業 {task, os}\n- [x] 寫第三章作業 {os}"],
    ["the old words stay ticked with another tag", "- [ ] 買牛奶 {task}", "- [ ] 買豆漿 {task}\n\n- [x] 買牛奶 {家務}"],
  ])("a task line edited while %s keeps its task", async (_, before, after) => {
    const { id, tasks } = await note(before);
    await write(id, after);
    const dated = (all: Task[]) => all.filter((t) => t.id === tasks[0]!.id).map(({ id, due, deleted }) => ({ id, due, deleted }));
    expect(dated(await tasksOf(id))).toEqual(dated(tasks));
  });

  // The old words stay in a line with none of the tags, ABOVE the edited task line, where the write's positions lead: that line is not the task.
  it.each([
    ["a heading", "## 寫第三章作業\n\n- [ ] 先寫第三章作業 {task, os}\n\n晚點再說"],
    ["a paragraph", "寫第三章作業\n\n- [ ] 先寫第三章作業 {task, os}\n\n晚點再說"],
    ["a list item", "- 寫第三章作業\n\n- [ ] 先寫第三章作業 {task, os}\n\n晚點再說"],
    ["a heading, with words left out of the task line", "## 寫第三章作業\n\n- [ ] 寫第三章作 {task, os}\n\n晚點再說"],
  ])("a task line edited while its old words stay above it as %s keeps its task", async (_, after) => {
    const { id, tasks } = await note("- [ ] 寫第三章作業 {task, os}\n\n晚點再說");
    await write(id, after);
    const dated = (all: Task[]) => all.filter((t) => t.id === tasks[0]!.id).map(({ id, due, deleted }) => ({ id, due, deleted }));
    expect(dated(await tasksOf(id))).toEqual(dated(tasks));
  });

  // A tagged paragraph above keeps the old words and the next task line is edited: the character diff can lead into the middle of the
  // paragraph's tag, and half a line plus the task line must not stand for the task.
  it.each([
    ["a course tag", "寫第三章作業 {operating-systems}\n\n- [ ] 讀完第五章 {task, os}", "## 寫第三章作業\n\n寫第三章作業和第四章 {operating-systems}\n\n- [ ] 先讀完第五章 {task, os}"],
    ["a long tag", "晚點再說 {review, distributed-systems-seminar}\n\n- [ ] call mum {task}", "- 晚點再說\n\n晚點再說x {review, distributed-systems-seminar}\n\n- [ ] call mumx {task}"],
  ])("a task line edited under a paragraph with %s whose old words stay above it keeps its task", async (_, before, after) => {
    const { id, tasks } = await note(before);
    await write(id, after);
    const dated = (all: Task[]) => all.filter((t) => t.id === tasks[0]!.id).map(({ id, due, deleted }) => ({ id, due, deleted }));
    expect(dated(await tasksOf(id))).toEqual(dated(tasks));
  });

  it("random edits of a long-tagged paragraph, its old words left above it, and the task line under it keep the task", async () => {
    const shape = fc.record({
      upper: fc.constantFrom({ words: "寫第三章作業", tags: "operating-systems" }, { words: "晚點再說", tags: "review, distributed-systems-seminar" }),
      old: fc.constantFrom("## ", "- "), added: fc.constantFrom("和第四章", "x"),
      task: fc.constantFrom({ words: "讀完第五章", edited: "先讀完第五章", tags: "task, os" }, { words: "call mum", edited: "call mumx", tags: "task" }),
    });
    await checkAsync(fc.asyncProperty(shape, async ({ upper, old, added, task }) => {
      const { id, tasks } = await note(`${upper.words} {${upper.tags}}\n\n- [ ] ${task.words} {${task.tags}}`);
      const after = `${old}${upper.words}\n\n${upper.words}${added} {${upper.tags}}\n\n- [ ] ${task.edited} {${task.tags}}`;
      await write(id, after);
      const mine = (await tasksOf(id)).filter((t) => t.id === tasks[0]!.id);
      expect(mine.map(({ due, deleted }) => ({ due, deleted })), JSON.stringify(after)).toEqual([{ due: tasks[0]!.due, deleted: false }]);
    }), 40);
  }, 120_000);

  /** The blocks of the note that are cards now, and those anyone has a schedule for. */
  const cards = async (noteId: string) => (await q<{ id: string }>(
    `SELECT b.id::text FROM function_refs r JOIN block_nodes b ON b.id = r.holder_block_id WHERE b.note_id = $1 AND r.function_id = 'review' ORDER BY 1`, [noteId])).rows.map((r) => r.id);

  it.each([
    ["its words become a heading", "二分搜尋的複雜度 {review}", "## 二分搜尋的複雜度\n\n二分搜尋的複雜度是 O(log n) {review}"],
    ["its old words stay as a paragraph", "讀完第五章 {review}", "讀完第五章和第六章 {review}\n\n讀完第五章"],
    ["sub-items repeat its words", "- 二分搜尋的複雜度 {review}", "- 二分搜尋的複雜度與證明 {review}\n  - 二分搜尋的複雜度\n  - 證明"],
    ["a sub-item with its other tag repeats them", "- 二分搜尋的複雜度 {review, 演算法}", "- 二分搜尋的複雜度與證明 {review, 演算法}\n  - 二分搜尋的複雜度 {演算法}"],
    ["its old words stay above it as a ticked box", "寫第三章作業 {review}\n\n晚點再說", "- [x] 寫第三章作業\n\n先寫第三章作業 {review}\n\n晚點再說"],
  ])("a card edited while %s keeps its schedule", async (_, before, after) => {
    const { id } = await note(before);
    const [card] = await cards(id);
    expect((await send(`/review/blocks/${card}/grade`, "POST", { rating: 3, now: "2026-11-13T02:00:00.000Z" })).status).toBe(200);
    await write(id, after);
    expect(await cards(id)).toEqual([card]);
  });

  // Words changed, and the old words stay in a line with fewer of the tags.
  it("random edits that leave the old words in a line with fewer tags keep the task", async () => {
    const OTHER = ["os", "家務"];
    const shape = fc.record({
      tags: fc.subarray(OTHER), kept: fc.nat(2), box: fc.constantFrom("- [ ] ", "- [x] ", "## ", ""),
      sub: fc.boolean(), first: fc.boolean(),
    });
    await checkAsync(fc.asyncProperty(shape, async ({ tags, kept, box, sub, first }) => {
      // Fewer than the task line has: its task tag is never among them.
      const fewer = tags.slice(0, kept);
      const all = ["task", ...tags].join(", ");
      const nested = sub && box.startsWith("- "); // indented plain text would only continue the task's paragraph
      const old = `${nested ? "  " : ""}${box}寫第三章作業${fewer.length ? ` {${fewer.join(", ")}}` : ""}`;
      const edited = `- [ ] 寫第三章和第四章作業 {${all}}`;
      const { id, tasks } = await note(`- [ ] 寫第三章作業 {${all}}`);
      // Above the edited line only where the old line cannot be what stands at the task's place (no box).
      const after = first && !box.startsWith("- ") ? `${old}\n\n${edited}` : `${edited}${nested ? "\n" : "\n\n"}${old}`;
      await write(id, after);
      const mine = (await tasksOf(id)).filter((t) => t.id === tasks[0]!.id);
      expect(mine.map(({ due, deleted }) => ({ due, deleted })), JSON.stringify(after)).toEqual([{ due: tasks[0]!.due, deleted: false }]);
    }), 25);
  }, 120_000);

  // The old words above the edited task line, as a heading with none of the tags, where the write's positions lead: other words and tags,
  // with and without a paragraph after. (A paragraph or plain list item there is not always told apart, as on main: the fixed cases above.)
  it("random edits that leave the old words above the task line as a heading keep the task", async () => {
    const EDITS: Array<{ words: string; editedWords: string }> = [["寫第三章作業", "寫第三章和第四章作業"], ["寫第三章作業", "先寫第三章作業"], ["寫第三章作業", "寫第三章作"], ["整理實驗數據", "整理實驗數據和圖表"]]
      .map(([words, editedWords]) => ({ words: words!, editedWords: editedWords! }));
    const shape = fc.record({ tags: fc.subarray(["os", "家務"]), edit: fc.constantFrom(...EDITS), tail: fc.boolean() });
    await checkAsync(fc.asyncProperty(shape, async ({ tags, edit: { words, editedWords }, tail }) => {
      const all = ["task", ...tags].join(", ");
      const rest = tail ? "\n\n晚點再說" : "";
      const { id, tasks } = await note(`- [ ] ${words} {${all}}${rest}`);
      const after = `## ${words}\n\n- [ ] ${editedWords} {${all}}${rest}`;
      await write(id, after);
      const mine = (await tasksOf(id)).filter((t) => t.id === tasks[0]!.id);
      expect(mine.map(({ due, deleted }) => ({ due, deleted })), JSON.stringify(after)).toEqual([{ due: tasks[0]!.due, deleted: false }]);
    }), 25);
  }, 120_000);

  // A card edited while its old words stay below it in a line without its `{review}`: a box, a heading, a paragraph or a list item, with and without
  // its other tag. (Old words above a card are not always told apart, as on main: the fixed cases above.)
  it("random edits that leave a card's old words below it without its tag keep its schedule", async () => {
    const EDITS: Array<{ words: string; editedWords: string }> = [["二分搜尋的複雜度", "二分搜尋的複雜度與證明"], ["讀完第五章", "讀完第五章和第六章"]]
      .map(([words, editedWords]) => ({ words: words!, editedWords: editedWords! }));
    const shape = fc.record({ box: fc.constantFrom("- [ ] ", "- [x] ", "## ", "", "- "), other: fc.boolean(), edit: fc.constantFrom(...EDITS), tail: fc.boolean() });
    await checkAsync(fc.asyncProperty(shape, async ({ box, other, edit: { words, editedWords }, tail }) => {
      const tags = other ? "review, 演算法" : "review";
      const rest = tail ? "\n\n晚點再說" : "";
      const { id } = await note(`${words} {${tags}}${rest}`);
      const [card] = await cards(id);
      expect((await send(`/review/blocks/${card}/grade`, "POST", { rating: 3, now: "2026-11-13T02:00:00.000Z" })).status).toBe(200);
      const after = `${editedWords} {${tags}}\n\n${box}${words}${other ? " {演算法}" : ""}${rest}`;
      await write(id, after);
      expect(await cards(id), JSON.stringify(after)).toEqual([card]);
    }), 25);
  }, 120_000);

  // A task in a quote or callout starts after `> `: a line break typed into its words spreads it over two lines from the middle of the first.
  const inQuote = [
    ["a quote, words added on a new line", "> - [ ] 讀完第五章 {task}", "> - [ ] 讀完第五章\n>   還有細節要補 {task}"],
    ["a callout, words added on a new line", "> [!note] 本週\n> - [ ] 讀完第五章 {task}", "> [!note] 本週\n> - [ ] 讀完第五章\n>   還有細節要補 {task}"],
    ["a callout, only a line break", "> [!note] 本週\n> - [ ] 讀完第五章 {task}", "> [!note] 本週\n> - [ ] 讀完\n>   第五章 {task}"],
    ["a callout, cut into two tasks", "> [!note] 本週\n> - [ ] 讀完第五章和第六章 {task}", "> [!note] 本週\n> - [ ] 讀完第五章 {task}\n> - [ ] 和第六章 {task}"],
  ];
  /** The task that was there is still there with its date. */
  const kept = async (id: string, tasks: Task[]) => {
    const now = await tasksOf(id);
    expect(now.filter((t) => t.id === tasks[0]!.id).map(({ due, deleted }) => ({ due, deleted }))).toEqual([{ due: tasks[0]!.due, deleted: false }]);
  };
  const oneEdit = (before: string, after: string) => {
    let from = 0;
    while (from < before.length && before[from] === after[from]) from++;
    let end = 0;
    while (end < before.length - from && end < after.length - from && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
    return ChangeSet.of({ from, to: before.length - end, insert: after.slice(from, after.length - end) }, before.length).toJSON();
  };
  it.each(inQuote)("a task in %s keeps its task (whole-text write)", async (_, before, after) => {
    const { id, tasks } = await note(`${before}\n\n晚點再說`);
    await write(id, `${after}\n\n晚點再說`);
    await kept(id, tasks);
  });
  it.each(inQuote)("a task in %s keeps its task (the editor's save)", async (_, before, after) => {
    const was = `${before}\n\n晚點再說`, now = `${after}\n\n晚點再說`;
    const { id, tasks } = await note(was);
    await updateNode(workspaceId, id, { markdown: now }, { actor, baseMarkdown: was, bodyChange: { changes: oneEdit(was, now), device: "test" } });
    await kept(id, tasks);
  });

  it("random line breaks typed into a task in a quote or callout keep the task", async () => {
    const WORDS = "讀完第五章的習題";
    await checkAsync(fc.asyncProperty(fc.constantFrom("", "> [!note] 本週\n"), fc.integer({ min: 1, max: WORDS.length - 1 }), fc.constantFrom("", "還有細節要補", "明天"), fc.boolean(),
      async (head, at, more, editor) => {
        const was = `${head}> - [ ] ${WORDS} {task}\n\n晚點再說`;
        const now = `${head}> - [ ] ${WORDS.slice(0, at)}\n>   ${more}${WORDS.slice(at)} {task}\n\n晚點再說`;
        const { id, tasks } = await note(was);
        await updateNode(workspaceId, id, { markdown: now }, { actor, ...(editor ? { baseMarkdown: was, bodyChange: { changes: oneEdit(was, now), device: "test" } } : { source: "agent" as const }) });
        await kept(id, tasks);
      }), 20);
  }, 120_000);

  // Over 32,000 characters the whole body is not read as blocks: a task line spread over two lines must still be seen to start one.
  const inLongNote = [
    ["words added on a new line", "- [ ] 讀完第五章 {task}", "- [ ] 讀完第五章\n  還有細節要補 {task}"],
    ["cut into two tasks", "- [ ] 讀完第五章和第六章 {task}", "- [ ] 讀完第五章 {task}\n- [ ] 和第六章 {task}"],
    ["words added on a new line, in a quote", "> - [ ] 讀完第五章 {task}", "> - [ ] 讀完第五章\n>   還有細節要補 {task}"],
  ];
  const LECTURE = Array.from({ length: 1000 }, (_, i) => `第 ${i + 1} 段上課內容：行程排程、記憶體管理與檔案系統的重點整理。`).join("\n\n");
  it.each(inLongNote.flatMap(([name, before, after]) => [[name, "a whole-text write", before, after], [name, "the editor's save", before, after]]))(
    "a task in a long note, %s by %s, keeps its task once the note is short again", async (_, how, before, after) => {
      expect(LECTURE.length).toBeGreaterThan(32_000);
      const { id, tasks } = await note(`${before}\n\n晚點再說`);
      const long = `${before}\n\n晚點再說\n\n${LECTURE}`, edited = `${after}\n\n晚點再說\n\n${LECTURE}`;
      await write(id, long);
      await updateNode(workspaceId, id, { markdown: edited }, { actor, ...(how === "the editor's save" ? { baseMarkdown: long, bodyChange: { changes: oneEdit(long, edited), device: "test" } } : { source: "agent" as const }) });
      await write(id, `${after}\n\n晚點再說`);
      await kept(id, tasks);
    }, 60_000);

  // Swaps, moves, added tags and added paragraphs in any mix, all in one write: every task keeps its id, date and words.
  it("random mixes of moves, tags and new paragraphs keep every task with its own words", async () => {
    const WORDS = ["寫第三章作業", "讀完第五章", "買牛奶和蛋", "晚點再說", "整理實驗數據", "回覆助教的信", "讀"];
    const TAGS = ["operating-systems", "家務", "distributed-systems-seminar"];
    const block = fc.record({ task: fc.boolean(), tags: fc.subarray(TAGS, { maxLength: 2 }) });
    const write_ = fc.record({
      blocks: fc.array(block, { minLength: 2, maxLength: WORDS.length }),
      order: fc.array(fc.nat(), { minLength: WORDS.length, maxLength: WORDS.length }),
      added: fc.array(fc.option(fc.constantFrom(...TAGS), { nil: undefined }), { minLength: WORDS.length, maxLength: WORDS.length }),
      extra: fc.array(fc.nat(WORDS.length), { maxLength: 2 }),
      end: fc.constantFrom("", "\n"),
    });
    const line = (i: number, task: boolean, tags: string[]) => {
      const all = [...(task ? ["task"] : []), ...tags];
      return `${task ? "- [ ] " : ""}${WORDS[i]}${all.length ? ` {${all.join(", ")}}` : ""}`;
    };
    await checkAsync(fc.asyncProperty(write_, async ({ blocks, order, added, extra, end }) => {
      const before = blocks.map((b, i) => line(i, b.task, b.tags));
      const { id, tasks } = await note(before.join("\n\n") + end);
      const after = blocks.map((b, i) => ({ at: order[i]!, text: line(i, b.task, [...new Set([...b.tags, ...(added[i] ? [added[i]!] : [])])]) }))
        .sort((x, y) => x.at - y.at).map((x) => x.text);
      extra.forEach((at, n) => after.splice(Math.min(at, after.length), 0, `會議記錄今天沒有結論 ${n + 1}`));
      await write(id, after.join("\n\n") + end);
      expect(identity(await tasksOf(id)), `${JSON.stringify(before)} → ${JSON.stringify(after)}`).toEqual(identity(tasks));
    }), 25);
  }, 120_000);
});
