// What hangs on a paragraph stays on that paragraph over saves (services/blockNodes.ts, services/blockAnchors): the
// task a line made, its tags, its place under the paragraph above it. Written from the mutation run of #3357 row 196;
// the general rules are in blockNodes.integration.test.ts and blockTasks.integration.test.ts.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import { seedQ } from "./helpers/seedQ.js";
import { sha256Hex } from "../utils.js";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import nodesRouter from "../routes/nodes.js";
import tagsRouter from "../routes/tags.js";
import tasksRouter from "../modules/tasks/routes.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { excerptBlock } from "@onden/markdown";
import { adoptAnchorsInto, enqueueAnchorRecovery, listNoteAnchors, listNoteParagraphs, parseNoteBlocks, takeBackStrandedAnchors } from "../services/blockAnchors/index.js";
import { recoverAnchorsOnce } from "../services/blockAnchors/recover.js";
import { withEventTransaction } from "../spine/eventTransaction.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "block-identity-admin", name: "Identity", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/tags", tagsRouter);
app.route("/tasks", tasksRouter);
registerShippedModules();
const send = (url: string, method: string, body: unknown = {}) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function create(markdown: string): Promise<string> {
  const res = await send("/nodes", "POST", { title: `段落 ${randomUUID().slice(0, 8)}`, markdown });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
async function save(id: string, markdown: string): Promise<void> {
  const res = await send(`/nodes/${id}`, "PATCH", { markdown });
  expect(res.status).toBe(200);
}
const bodyOf = async (id: string) => (await q<{ markdown: string }>("SELECT markdown FROM content_nodes WHERE id = $1", [id])).rows[0]!.markdown;
type Block = { id: string; label: string; hidden: boolean; parent: string | null; tags: string[] };
const blocksOf = async (noteId: string): Promise<Block[]> => (await q<Block>(
  `SELECT b.id::text, b.label, b.hidden_at IS NOT NULL AS hidden, p.label AS parent,
          coalesce(array_agg(t.title ORDER BY t.title) FILTER (WHERE t.title IS NOT NULL), '{}') AS tags
     FROM block_nodes b
     LEFT JOIN block_nodes p ON p.id = b.parent_block_id
     LEFT JOIN block_node_tags bt ON bt.block_node_id = b.id
     LEFT JOIN content_nodes t ON t.id = bt.tag_id
    WHERE b.note_id = $1 GROUP BY b.id, p.label ORDER BY b.created_at, b.label`, [noteId])).rows;
type Task = { id: string; title: string; status: string; deleted: boolean };
const tasksOf = async (noteId: string): Promise<Task[]> => (await q<Task>(
  `SELECT t.id::text, t.title, s.value AS status, t.deleted_at IS NOT NULL AS deleted
     FROM content_nodes t JOIN node_attributes s ON s.node_id = t.id AND s.key = '_task_status'
    WHERE t.parent_id = $1 ORDER BY t.created_at, t.title`, [noteId])).rows;

describe.skipIf(!isTestDb)("what hangs on a paragraph stays on it", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Identity',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, { ...actor, id: `identity-${randomUUID()}` });
  });

  it("a task finished on another device is not reopened by a later save that did not touch its line", async () => {
    const id = await create("- [ ] 交作業 {task}\n\n筆記\n");
    const [task] = await tasksOf(id);
    // what a change bundle leaves here: the task is done, the line in the stored text still has its old box
    await seedQ(`UPDATE node_attributes SET value = 'done' WHERE node_id = $1 AND key = '_task_status'`, [task!.id]);
    await save(id, "- [ ] 交作業 {task}\n\n筆記，多寫了一句\n");
    expect((await tasksOf(id))[0]).toMatchObject({ status: "done" });
  });

  it("a task's title is the words of its own line: not the lines under it, not an id", async () => {
    const id = await create("- [ ] 讀第三章 {task}\n  - 頁數很多，分兩天\n\n- [ ] 繳費 ^def34 {task}\n");
    expect((await tasksOf(id)).map((t) => t.title).sort()).toEqual(["繳費", "讀第三章"].sort());
  });

  // the deleted paragraph's anchor is the older one and stands "nowhere" (offset 0), where the first paragraph starts
  it("a deleted paragraph stays put away: the first paragraph of the note does not take over its row", async () => {
    const id = await create("要刪掉的段落 {待刪}\n");
    await save(id, "要刪掉的段落 {待刪}\n\n留下的段落 {留}\n");
    await save(id, "留下的段落 {留}\n");
    await save(id, "留下的段落，改了幾個字 {留}\n");
    const rows = await blocksOf(id);
    expect(rows.map((b) => [b.label, b.hidden, b.tags])).toEqual([["要刪掉的段落", true, ["待刪"]], ["留下的段落，改了幾個字", false, ["留"]]]);
  });

  it("an indented item that may have moved is asked about, not given a second identity", async () => {
    const item = "雜湊表用鍵直接算出位置，碰撞要另外處理";
    const id = await create(`- 甲類\n  - ${item} {重點}\n- 乙類\n`);
    await save(id, "- 甲類\n- 乙類\n  - 雜湊表把鍵算成位置，碰撞再另外處理 {重點}\n");
    expect((await q<{ status: string }>("SELECT status FROM block_anchors WHERE note_id = $1", [id])).rows).toEqual([{ status: "maybe" }]);
    expect(await blocksOf(id)).toHaveLength(1);
  });

  it("a paragraph's parent is the nearest tagged one above it, and follows when it is indented under another", async () => {
    const id = await create("- 第一章 {章}\n  - 小節沒有標籤\n    - 第一個重點 {點}\n- 第二章 {章}\n- 第二個重點 {點}\n");
    const parents = async () => Object.fromEntries((await blocksOf(id)).map((b) => [b.label, b.parent]));
    expect(await parents()).toEqual({ 第一章: null, 第一個重點: "第一章", 第二章: null, 第二個重點: null });
    await save(id, "- 第一章 {章}\n  - 小節沒有標籤\n    - 第一個重點 {點}\n- 第二章 {章}\n  - 第二個重點 {點}\n");
    expect(await parents()).toMatchObject({ 第二個重點: "第二章" });
  });

  const fresh = (name: string) => `${name}${randomUUID().slice(0, 6)}`;
  const tagId = async (title: string) => (await q<{ id: string }>(
    "SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND title = $2 AND deleted_at IS NULL", [workspaceId, title])).rows[0]?.id;
  const rename = async (from: string, to: string) => expect((await send(`/tags/${await tagId(from)}`, "PATCH", { name: to })).status).toBe(200);
  const tagsOfOnly = async (noteId: string) => (await blocksOf(noteId)).map((b) => b.tags);

  it("after a tag is renamed, a task line that still says the old name keeps the renamed tag and makes no new one", async () => {
    const [tag, renamed] = [fresh("書"), fresh("書籍")];
    const id = await create(`- [ ] 讀完一本 {task, ${tag}}\n\n其他\n`);
    await rename(tag, renamed);
    await save(id, `${await bodyOf(id)}多寫一句\n`);
    await save(id, `${await bodyOf(id)}再多寫一句\n`);
    expect(await tagsOfOnly(id)).toEqual([[renamed]]);
    expect(await tagId(tag)).toBeUndefined();
    expect(await tasksOf(id)).toHaveLength(1);
  });

  it("taking the old name of a renamed tag out of the braces takes that tag off the paragraph", async () => {
    const [tag, renamed, other] = [fresh("舊"), fresh("新"), fresh("另")];
    const id = await create(`一段話 {${tag}, ${other}}\n`);
    await rename(tag, renamed);
    await save(id, `一段話 {${other}}\n`);
    expect(await tagsOfOnly(id)).toEqual([[other]]);
    expect(await tagId(tag)).toBeUndefined();
  });

  it("two spellings of one tag: taking one out leaves the paragraph tagged", async () => {
    const tag = fresh("Book");
    const id = await create(`一段話 {${tag}}\n`);
    await save(id, `一段話 {${tag}, ${tag.toLowerCase()}}\n`);
    await save(id, `一段話 {${tag}}\n`);
    expect(await tagsOfOnly(id)).toEqual([[tag]]);
  });

  it("a tag put in the trash is not kept on a paragraph that still says its name: the name is looked up again", async () => {
    const [tag, other] = [fresh("丟"), fresh("留")];
    const id = await create(`一段話 {${tag}, ${other}}\n`);
    const trashed = await tagId(tag);
    expect((await send(`/nodes/${trashed}`, "DELETE")).status).toBeLessThan(300);
    await save(id, `一段話，改了 {${tag}, ${other}}\n`);
    const carried = (await q<{ tag_id: string }>(
      "SELECT t.tag_id::text FROM block_node_tags t JOIN block_nodes b ON b.id = t.block_node_id WHERE b.note_id = $1", [id])).rows.map((r) => r.tag_id);
    const now = await tagId(tag);
    expect(now).not.toBe(trashed);
    expect(carried.sort()).toEqual([now, await tagId(other)].sort());
  });
});

// An anchor is put on a block only where it is certain which block that is (services/blockAnchors/store.ts).
describe.skipIf(!isTestDb)("an anchor is never put on a guess", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Adopt',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, { ...actor, id: `adopt-${randomUUID()}` });
  });
  const anchorsOf = async (noteId: string) => (await listNoteAnchors(workspaceId, noteId)).map((a) => [a.anchorId, a.status, a.span.from]);
  const adopt = (...args: Parameters<typeof adoptAnchorsInto>) => withEventTransaction(workspaceId, () => adoptAnchorsInto(...args));
  const newId = () => `t${randomUUID().slice(0, 6)}`;

  it("text that stands twice gets no anchor unless the caller says which one", async () => {
    const markdown = "- 買牛奶\n\n- 買牛奶\n";
    const id = await create(markdown);
    const [first, second] = [newId(), newId()];
    expect(await adopt(workspaceId, id, markdown, [{ anchorId: first, text: "- 買牛奶", kind: "new" }], { actor })).toEqual([first]);
    expect(await anchorsOf(id)).toEqual([]);
    const at = markdown.lastIndexOf("- 買牛奶");
    expect(await adopt(workspaceId, id, markdown, [{ anchorId: second, text: "- 買牛奶", at, kind: "new" }], { actor })).toEqual([]);
    expect(await anchorsOf(id)).toEqual([[second, "valid", at]]);
  });

  it("text that is not there, an id another note holds, and an anchor that does not exist are reported, not placed", async () => {
    const markdown = "只有一段話\n";
    const [holder, id] = [await create(markdown), await create(markdown)];
    const taken = newId();
    expect(await adopt(workspaceId, holder, markdown, [{ anchorId: taken, text: "只有一段話", kind: "new" }], { actor })).toEqual([]);
    const gone = newId();
    const left = await adopt(workspaceId, id, markdown, [
      { anchorId: newId(), text: "沒有這段", kind: "new" },
      { anchorId: taken, text: "只有一段話", kind: "new" },
      { anchorId: gone, text: "只有一段話", kind: "return" },
    ], { actor });
    expect(left).toHaveLength(3);
    expect(left.slice(1)).toEqual([taken, gone]);
    expect(await anchorsOf(id)).toEqual([]);
    expect((await anchorsOf(holder)).map((a) => a[0])).toEqual([taken]);
  });

  it("a paragraph moved out with its text takes its tags to the new note", async () => {
    const source = await create("要搬走的段落 {搬家}\n\n留下的\n");
    const ref = (await listNoteAnchors(workspaceId, source))[0]!.anchorId;
    const target = await create("要搬走的段落\n");
    expect(await adopt(workspaceId, target, "要搬走的段落\n", [{ anchorId: ref, text: "要搬走的段落", kind: "carry" }], { actor })).toEqual([]);
    expect((await blocksOf(target)).map((b) => b.tags)).toEqual([["搬家"]]);
    expect(await blocksOf(source)).toEqual([]);
  });

  it("two paragraphs with the same words that left together are not guessed back", async () => {
    const parent = await create("一樣的字 {甲}\n\n一樣的字 {乙}\n");
    const child = (await send("/nodes", "POST", { title: "子", parent_id: parent, markdown: "一樣的字\n\n一樣的字\n" }));
    const childId = ((await child.json()) as { id: string }).id;
    const refs = (await listNoteAnchors(workspaceId, parent)).map((a) => a.anchorId);
    await adopt(workspaceId, childId, "一樣的字\n\n一樣的字\n",
      refs.map((anchorId, i) => ({ anchorId, text: "一樣的字", at: i === 0 ? 0 : 6, kind: "carry" as const })), { actor });
    expect(await anchorsOf(childId)).toHaveLength(2);
    expect((await send(`/nodes/${childId}`, "DELETE")).status).toBeLessThan(300);
    expect(await withEventTransaction(workspaceId, () => takeBackStrandedAnchors(workspaceId, parent, "一樣的字\n"))).toBe(0);
    expect(await anchorsOf(childId)).toHaveLength(2);
  });

  /** A note whose two tagged paragraphs left with their text into a child note, which is then put in the trash. */
  async function leftAndTrashed(first: string, second: string) {
    const parent = await create(`${first} {甲}\n\n${second} {乙}\n`);
    const res = await send("/nodes", "POST", { title: "子", parent_id: parent, markdown: `${first}\n\n${second}\n` });
    const child = ((await res.json()) as { id: string }).id;
    const refs = (await listNoteAnchors(workspaceId, parent)).sort((a, b) => a.span.from - b.span.from).map((a) => a.anchorId);
    await adopt(workspaceId, child, `${first}\n\n${second}\n`,
      [{ anchorId: refs[0]!, text: first, kind: "carry" }, { anchorId: refs[1]!, text: second, kind: "carry" }], { actor });
    expect((await send(`/nodes/${child}`, "DELETE")).status).toBeLessThan(300);
    return { parent, child };
  }
  const takeBack = (noteId: string, markdown: string) => withEventTransaction(workspaceId, () => takeBackStrandedAnchors(workspaceId, noteId, markdown));

  it("paragraphs whose move out was undone come back to their own anchors and tags", async () => {
    const { parent, child } = await leftAndTrashed("先搬走的一段", "後搬走的一段");
    await save(parent, "先搬走的一段\n\n後搬走的一段\n");
    expect((await blocksOf(parent)).map((b) => b.tags).sort()).toEqual([["乙"], ["甲"]].sort());
    expect(await anchorsOf(child)).toEqual([]);
  });

  it("a paragraph that already has an anchor of its own is not taken over by the one that left", async () => {
    const parent = await create("已經有人的一段 {甲}\n");
    const ref = (await listNoteAnchors(workspaceId, parent))[0]!.anchorId;
    const res = await send("/nodes", "POST", { title: "子", parent_id: parent, markdown: "已經有人的一段\n" });
    const child = ((await res.json()) as { id: string }).id;
    expect(await adopt(workspaceId, child, "已經有人的一段\n", [{ anchorId: ref, text: "已經有人的一段", kind: "carry" }], { actor })).toEqual([]);
    // written again while the child is still there: the note grows an anchor of its own for these words
    await save(parent, "別的\n");
    await save(parent, "已經有人的一段 {甲}\n");
    expect((await send(`/nodes/${child}`, "DELETE")).status).toBeLessThan(300);
    const before = [await anchorsOf(parent), await anchorsOf(child)];
    expect(await takeBack(parent, await bodyOf(parent))).toBe(0);
    expect([await anchorsOf(parent), await anchorsOf(child)]).toEqual(before);
  });

  it("a paragraph written twice after it left is not guessed back onto either", async () => {
    const { parent, child } = await leftAndTrashed("寫了兩次的一段", "別的一段");
    const before = await anchorsOf(child);
    await save(parent, "寫了兩次的一段\n\n寫了兩次的一段\n");
    expect(await anchorsOf(child)).toEqual(before);
  });

  it("a deleted paragraph's id is not handed to the paragraph that now stands first", async () => {
    const id = await create("要刪掉的段落 {待刪}\n");
    await save(id, "要刪掉的段落 {待刪}\n\n留下的段落 {留}\n");
    await save(id, "留下的段落 {留}\n");
    const anchors = await listNoteAnchors(workspaceId, id);
    expect(anchors.map((a) => a.status)).toEqual(["lost", "valid"]);
    expect((await parseNoteBlocks(workspaceId, id, await bodyOf(id))).map((b) => b.ref)).toEqual([anchors[1]!.anchorId]);
  });

  it("an indented excerpt is anchored once, however often the note is saved", async () => {
    const quote = excerptBlock({ exact: "The fox" }, { title: "Story", url: "https://example.com/a", feed: "" }).trim().split("\n").map((l) => `  ${l}`).join("\n");
    const markdown = `- 讀到的\n\n${quote}\n`;
    const id = await create(markdown);
    await save(id, `${markdown}\n後面多一句\n`);
    await save(id, `${markdown}\n後面多兩句\n`);
    expect(await anchorsOf(id)).toHaveLength(1);
  });
});

// 「本篇的段落」 and 「重新指定」 (services/blockAnchors/paragraphs.ts, blockNodeLink.ts) and the background lookup.
describe.skipIf(!isTestDb)("what the note's paragraph list says", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Panel',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, { ...actor, id: `panel-${randomUUID()}` });
  });
  const listed = async (noteId: string) => (await listNoteParagraphs(actor, workspaceId, noteId)).map((p) => [p.label, p.where]);

  it("the paragraphs still found are listed in the order of the note, none of them as not found", async () => {
    const [kept, edited, gone] = ["留著的段落", "雜湊表用鍵直接算出位置，碰撞要另外處理", "刪掉就找不到的段落"];
    const id = await create(`${kept} {一}\n\n${edited} {二}\n\n${gone} {三}\n`);
    await save(id, `${kept} {一}\n`);
    expect(await listed(id)).toEqual([[kept, "here"]]);
    const first = await create("甲段 {x}\n\n乙段 {y}\n");
    await save(first, "乙段 {y}\n\n甲段 {x}\n");
    expect(await listed(first)).toEqual([["乙段", "here"], ["甲段", "here"]]);
  });

  // #3650: a paragraph moved and rewritten in one save (anchor `maybe`) keeps its words and `{…}` in the note, but its row is
  // hidden, so the list has nothing to point at it again.
  itFailsBecause(/expected \[\] to include '雜湊表用鍵直接算出位置，碰撞要另外處理'/)("a paragraph that may have moved is still listed", async () => {
    const edited = "雜湊表用鍵直接算出位置，碰撞要另外處理";
    const id = await create(`${edited} {二}\n\n別的段落\n`);
    await save(id, "別的段落\n\n雜湊表把鍵算成位置，碰撞再另外處理 {二}\n");
    expect((await listed(id)).map((p) => p[0])).toContain(edited);
  });

  it("「重新指定」 refuses a blank line and a paragraph that is not there, changing nothing", async () => {
    const id = await create("第一段 {甲}\n\n第二段\n");
    const block = (await blocksOf(id))[0]!;
    const body = await bodyOf(id);
    const hash = sha256Hex(body);
    const before = await listNoteAnchors(workspaceId, id);
    const reassign = async (blockId: string, at: number) => (await send(`/nodes/${id}/paragraphs/${blockId}/reassign`, "POST", { at, body_hash: hash })).status;
    expect(await reassign(block.id, body.indexOf("\n\n") + 1)).toBe(422);
    expect(await reassign(randomUUID(), 0)).toBe(404);
    expect(await listNoteAnchors(workspaceId, id)).toEqual(before);
  });

  it("each note waits for its own background lookup, and a note that is gone ends it", async () => {
    const [a, b] = [await create("甲\n"), await create("乙\n")];
    const first = await withEventTransaction(workspaceId, () => enqueueAnchorRecovery(workspaceId, a));
    const second = await withEventTransaction(workspaceId, () => enqueueAnchorRecovery(workspaceId, b));
    expect(second).not.toBe(first);
    expect(await recoverAnchorsOnce(workspaceId, randomUUID())).toBe(0);
  });
});
