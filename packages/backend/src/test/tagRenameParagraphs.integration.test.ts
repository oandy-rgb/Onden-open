// A paragraph keeps its tag after the tag is renamed, though its `{…}` still says the old name (services/blockNodes.ts).
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import tagsRouter from "../routes/tags.js";
import { restoreEvent } from "../services/eventRestore/index.js";
import tasksRouter, { addTaskUnderNote } from "../modules/tasks/routes.js";
import { withIdempotencyKey } from "../spine/mutate.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "block-tasks-admin", name: "Tasks", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => {
  c.set("actor", actor);
  const key = c.req.header("Idempotency-Key");
  if (key) await withIdempotencyKey(key, next);
  else await next();
});
app.route("/nodes", nodesRouter);
app.route("/tasks", tasksRouter);
app.route("/tags", tagsRouter);
app.post("/nodes/:id/tasks", addTaskUnderNote);
registerShippedModules();
const send = (url: string, method: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  app.request(url, { method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const bodyOf = async (id: string) => (await q<{ markdown: string }>("SELECT markdown FROM content_nodes WHERE id = $1", [id])).rows[0]!.markdown;
type Task = { id: string; title: string; status: string; due: string | null; deleted: boolean; parent_id: string };
const tasksOf = async (noteId: string): Promise<Task[]> => (await q<Task>(
  `SELECT t.id::text, t.title, s.value AS status, d.value AS due, t.deleted_at IS NOT NULL AS deleted, t.parent_id::text
     FROM content_nodes t
     JOIN node_attributes s ON s.node_id = t.id AND s.key = '_task_status'
     LEFT JOIN node_attributes d ON d.node_id = t.id AND d.key = '_task_when'
    WHERE t.parent_id = $1 ORDER BY t.created_at`, [noteId])).rows;
const save = (id: string, markdown: string) => send(`/nodes/${id}`, "PATCH", { markdown });

describe.skipIf(!isTestDb)("paragraphs of a renamed tag", () => {
  const start = async (markdown: string) => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('renamed',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, { ...actor, id: `renamed-${randomUUID()}` });
    const res = await send("/nodes", "POST", { title: `renamed ${randomUUID()}`, markdown });
    expect(res.status).toBe(201);
    return (await res.json() as { id: string }).id;
  };
  const tagId = async (title: string) => (await q<{ id: string }>(
    "SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND deleted_at IS NULL AND title = $2", [workspaceId, title])).rows[0]?.id ?? null;
  const paragraphTags = async (noteId: string) => (await q<{ title: string }>(
    `SELECT t.title FROM block_nodes b JOIN block_node_tags bt ON bt.block_node_id = b.id JOIN content_nodes t ON t.id = bt.tag_id
      WHERE b.note_id = $1 AND b.hidden_at IS NULL ORDER BY t.title`, [noteId])).rows.map((r) => r.title);
  const rename = async (from: string, to: string) => {
    const res = await send(`/tags/${await tagId(from)}`, "PATCH", { name: to });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const append = async (id: string, text: string) => expect((await save(id, `${await bodyOf(id)}\n\n${text}`)).status).toBe(200);

  it("keeps the paragraph on the renamed tag through later saves, without making the old tag again", async () => {
    const id = await start("一段文字 {書}\n\n另一段");
    await rename("書", "書籍");
    await append(id, "新的一段");
    await append(id, "再一段");
    expect(await paragraphTags(id)).toEqual(["書籍"]);
    expect(await tagId("書")).toBeNull();
  });
  it("follows the rename of a parent in a written path", async () => {
    const id = await start("一段文字 {書/小說}");
    await rename("書", "書籍");
    await append(id, "新的一段");
    expect(await paragraphTags(id)).toEqual(["小說"]);
    expect(await tagId("書")).toBeNull();
  });
  it("keeps the paragraph where it is when a new tag takes the old name", async () => {
    const id = await start("一段文字 {書}");
    await rename("書", "書籍");
    await append(id, "新的書 {書}");
    await append(id, "再一段");
    expect(await paragraphTags(id)).toEqual(["書", "書籍"]);
  });
  it("retags the paragraph when the person writes another name", async () => {
    const id = await start("一段文字 {書}");
    await rename("書", "書籍");
    expect((await save(id, "一段文字 {雜誌}")).status).toBe(200);
    expect(await paragraphTags(id)).toEqual(["雜誌"]);
  });
  it("keeps both tags of a paragraph that writes the old name and the new one, when another tag has the old name", async () => {
    const id = await start("甲 {書}");
    await rename("書", "閱讀");
    await append(id, "新的 {書}");
    await append(id, "乙 {書, 閱讀}");
    const ofB = async () => (await q<{ title: string }>(
      `SELECT t.title FROM block_nodes b JOIN block_node_tags bt ON bt.block_node_id = b.id JOIN content_nodes t ON t.id = bt.tag_id
        WHERE b.note_id = $1 AND b.text_cache LIKE '乙%' ORDER BY t.title`, [id])).rows.map((r) => r.title);
    expect(await ofB()).toEqual(["書", "閱讀"]);
    await append(id, "丙");
    expect(await ofB()).toEqual(["書", "閱讀"]);
  });
  it("keeps the renamed tag when the person adds another name to the paragraph", async () => {
    const id = await start("一段文字 {書}");
    await rename("書", "書籍");
    expect((await save(id, "一段文字 {書, 重要}")).status).toBe(200);
    expect(await paragraphTags(id)).toEqual(["書籍", "重要"]);
    expect(await tagId("書")).toBeNull();
    expect((await save(id, "一段文字 {書}")).status).toBe(200);
    expect(await paragraphTags(id)).toEqual(["書籍"]);
    expect(await tagId("書")).toBeNull();
  });
  it("makes the tag again for a paragraph whose tag was deleted", async () => {
    const id = await start("一段文字 {書}");
    const old = await tagId("書");
    expect((await send(`/nodes/${old}`, "DELETE")).status).toBe(200);
    await append(id, "新的一段");
    expect(await tagId("書")).not.toBeNull();
    expect((await q<{ n: string }>(
      `SELECT count(*)::text AS n FROM block_node_tags bt JOIN block_nodes b ON b.id = bt.block_node_id WHERE b.note_id = $1 AND bt.tag_id = $2`, [id, await tagId("書")])).rows[0]!.n).toBe("1");
  });
  it("drops a tag the paragraph's words do not account for", async () => {
    const id = await start("一段文字 {書}");
    const { id: stray } = await (await send("/tags", "POST", { name: "雜誌" })).json() as { id: string };
    await q(`INSERT INTO block_node_tags (block_node_id, tag_id, workspace_id) SELECT id, $2, workspace_id FROM block_nodes WHERE note_id = $1`, [id, stray]);
    await append(id, "新的一段");
    expect(await paragraphTags(id)).toEqual(["書"]);
  });

  // A paragraph saved before block_nodes.tags_matched existed has none: the rename or merge writes it while the written names still mean the tags.
  const write = (sql: string, params: unknown[]) => withEventTransaction(workspaceId, () => q(sql, params));
  const fromBeforeRecords = () => write("UPDATE block_nodes SET tags_matched = NULL WHERE workspace_id = $1", [workspaceId]);
  // the paragraphs' rows but for the record, their tags, their sync stamps and their update times
  const stamps = async () => [(await q(
    "SELECT to_jsonb(s) AS stamp FROM sync_stamps s WHERE workspace_id = $1 AND table_name IN ('block_nodes','block_node_tags') ORDER BY table_name, row_key, field", [workspaceId])).rows, (await q(
    "SELECT id::text, updated_at::text, coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.tag_id) FROM block_node_tags t WHERE t.block_node_id = b.id), '[]') AS tags, to_jsonb(b) - 'tags_matched' AS rest FROM block_nodes b WHERE workspace_id = $1 ORDER BY id", [workspaceId])).rows];

  it.each([
    ["書", "一段文字 {書}", "書籍"],
    ["書", "一段文字 {書/小說}", "小說"],
  ])("keeps a paragraph from before the records on the tag when %s is renamed (%s)", async (from, markdown, kept) => {
    const id = await start(`${markdown}\n\n另一段`);
    await fromBeforeRecords();
    const before = await stamps();
    expect(before[0]!.length).toBeGreaterThan(0);
    await rename(from, "書籍");
    expect(await stamps()).toEqual(before);
    await append(id, "新的一段");
    expect(await paragraphTags(id)).toEqual([kept]);
    expect(await tagId(from)).toBeNull();
  });
  it("keeps such a paragraph on a sub-tag that a merge moves", async () => {
    const id = await start("一段文字 {書/小說}\n\n別的 {閱讀}");
    await fromBeforeRecords();
    const res = await send(`/tags/${await tagId("書")}/merge`, "POST", { target_id: await tagId("閱讀") });
    expect(res.status, await res.clone().text()).toBe(200);
    await append(id, "新的一段");
    expect(await paragraphTags(id)).toEqual(["小說", "閱讀"]);
    expect(await tagId("書")).toBeNull();
  });
  const move = async (id: string, parent: string | null) => {
    const res = await send(`/nodes/${id}`, "PATCH", { parent_id: parent });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const newTag = async (name: string) => (await (await send("/tags", "POST", { name })).json() as { id: string }).id;

  it("keeps a paragraph from before the records on the tag when it is moved under another tag", async () => {
    const id = await start("一段文字 {書}\n\n另一段");
    const [book, under] = [(await tagId("書"))!, await newTag("類")];
    await fromBeforeRecords();
    await move(book, under);
    await append(id, "新的一段");
    expect(await paragraphTags(id)).toEqual(["書"]);
    expect(await tagId("書"), "the old tag is not made again").toBe(book);
  });
  it("keeps such a paragraph on the tag when the move is undone", async () => {
    await start("先有 {書}");
    const [book, under] = [(await tagId("書"))!, await newTag("類")];
    await move(book, under);
    const id = (await (await send("/nodes", "POST", { title: "後寫的", markdown: "一段文字 {類/書}" })).json() as { id: string }).id;
    await fromBeforeRecords();
    const event = (await q<{ id: string }>("SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id DESC LIMIT 1", [book])).rows[0]!.id;
    expect(await restoreEvent(event, { actor, workspaceId, cascade: false })).toMatchObject({ restored: true });
    await append(id, "新的一段");
    expect(await paragraphTags(id)).toEqual(["書"]);
    expect(await tagId("書")).toBe(book);
    expect((await q("SELECT 1 FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND deleted_at IS NULL AND title = '書'", [workspaceId])).rows).toHaveLength(1);
  });
  it("leaves a record that is there, and writes none for words that do not answer the tags", async () => {
    await start("一段文字 {書}\n\n二 {書, 重要}");
    const records = async () => (await q<{ text_cache: string; tags_matched: unknown }>(
      "SELECT text_cache, tags_matched FROM block_nodes WHERE workspace_id = $1 ORDER BY text_cache", [workspaceId])).rows;
    await fromBeforeRecords();
    const had = { words: ["書"], tags: [randomUUID()] };
    await write("UPDATE block_nodes SET tags_matched = $2::jsonb WHERE workspace_id = $1 AND text_cache LIKE '一段%'", [workspaceId, JSON.stringify(had)]);
    await write("DELETE FROM block_node_tags WHERE tag_id = $1", [await tagId("重要")]);
    await rename("書", "書籍");
    expect((await records()).map((r) => r.tags_matched)).toEqual([had, null]);
  });
});
