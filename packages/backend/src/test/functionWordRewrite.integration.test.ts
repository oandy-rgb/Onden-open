// `{task}` in old notes becomes `{{task}}`, once per workspace (services/functionWordRewrite.ts): the tasks, their
// dates and done state, card progress, paragraphs and tags stay exactly as they were, the text differs only inside the
// braces, `updated_at` stays, and what is written afterwards is left alone.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import tagsRouter from "../routes/tags.js";
import { leaveOpenNotes, rewriteOldFunctionWords } from "../services/functionWordRewrite.js";
import { systemActorFor } from "../spine/systemJobs.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { giveFunction } from "./helpers/seedClassTag.js";
import { seedQ } from "./helpers/seedQ.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "function-rewrite-admin", name: "Rewrite", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/tags", tagsRouter);
registerShippedModules();
const send = (url: string, method: string, body: unknown = {}) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function fresh() {
  workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Rewrite',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  actor = await persistActor(workspaceId, { id: "function-rewrite-admin", name: "Rewrite", role: "admin", type: "human" });
}
async function note(markdown: string) {
  const res = await send("/nodes", "POST", { title: `fw ${randomUUID().slice(0, 8)}`, markdown });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
const rows = async (sql: string) => (await q(sql, [workspaceId])).rows;
const row = async (id: string) => (await q<{ markdown: string; updated: string }>("SELECT markdown, updated_at::text AS updated FROM content_nodes WHERE id = $1", [id])).rows[0]!;
const events = async () => Number((await q<{ n: string }>("SELECT count(*) AS n FROM domain_events WHERE workspace_id = $1", [workspaceId])).rows[0]!.n);
const run = (quietMs = 0) => rewriteOldFunctionWords(systemActorFor("block-marker-repair"), { workspaceId }, quietMs);

/** Everything a rewrite must leave as it was. */
const state = async () => ({
  tasks: await rows("SELECT id::text, title, parent_id::text, deleted_at, updated_at::text FROM content_nodes WHERE workspace_id = $1 AND node_type <> 'content' ORDER BY id"),
  attributes: await rows("SELECT node_id::text, key, value, updated_at::text FROM node_attributes WHERE workspace_id = $1 ORDER BY node_id, key"),
  paragraphs: await rows("SELECT id::text, note_id::text, anchor_id, block_ref, kind, hidden_at FROM block_nodes WHERE workspace_id = $1 ORDER BY id"),
  paragraphTags: await rows("SELECT block_node_id::text, tag_id::text FROM block_node_tags WHERE workspace_id = $1 ORDER BY 1, 2"),
  functions: await rows("SELECT id::text, holder_node_id::text, holder_block_id::text, function_id FROM function_refs WHERE workspace_id = $1 ORDER BY id"),
  links: await rows("SELECT note_id::text, link_text, anchor_id FROM block_link_bindings WHERE workspace_id = $1 ORDER BY 1, 2"),
  reviews: await rows("SELECT block_id::text, node_id::text, actor_id, state, updated_at::text FROM review_states WHERE workspace_id = $1 ORDER BY 1, 2, 3"),
});

const OLD = "- [ ] 15:00 開會 {task}\n- [x] 交報告 {task}\n- [ ] 買牛奶 {考點, task}\n\n唸單字 {review}\n\n第九章 {複習, 考點}\n\n沒框 {task}\n\n> 引用 {review}\n\n```\n- [ ] 程式 {task}\n```\n\n{{date}} $\\{task\\}$\n";
const NEW = "- [ ] 15:00 開會 {{task}}\n- [x] 交報告 {{task}}\n- [ ] 買牛奶 {考點} {{task}}\n\n唸單字 {{review}}\n\n第九章 {考點} {{review}}\n\n沒框 {task}\n\n> 引用 {review}\n\n```\n- [ ] 程式 {task}\n```\n\n{{date}} $\\{task\\}$\n";

describe.skipIf(!isTestDb)("old `{task}` words are rewritten (DB)", () => {
  it("keeps tasks, dates, done state, card progress, paragraphs and tags; only the braces change; once", async () => {
    await fresh();
    const id = await note(OLD);
    const tasks = await rows("SELECT id::text, title FROM content_nodes t WHERE workspace_id = $1 AND EXISTS (SELECT 1 FROM function_refs r WHERE r.holder_node_id = t.id AND r.function_id = 'tasks') ORDER BY id");
    expect(tasks).toHaveLength(3);
    await note(`見 [[fw/唸單字]]。\n`);
    await seedQ("INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'_task_due','2027-03-01','date')", [workspaceId, (tasks[0] as { id: string }).id]);
    const card = (await rows("SELECT holder_block_id::text AS id FROM function_refs WHERE workspace_id = $1 AND function_id = 'review' AND holder_block_id IS NOT NULL LIMIT 1"))[0] as { id: string };
    await seedQ("INSERT INTO review_states (workspace_id, block_id, actor_id, state) VALUES ($1,$2,$3,'{\"reps\":3}')", [workspaceId, card.id, actor.id]);

    const before = await state();
    const was = await row(id);
    expect(before.paragraphs.length).toBeGreaterThan(3);
    await run();
    expect(await row(id)).toEqual({ markdown: NEW, updated: was.updated });
    expect(await state()).toEqual(before);
    // the version before is kept
    expect((await rows("SELECT 1 FROM note_versions WHERE workspace_id = $1")).length).toBeGreaterThanOrEqual(2);
    expect((await rows("SELECT DISTINCT event_type, actor_type FROM domain_events WHERE workspace_id = $1 AND tx_meta->>'ui_context' = 'system.function_word_rewrite'")))
      .toEqual([{ event_type: "NODE_UPDATED", actor_type: "system" }]);

    // once: nothing more is written, and what is made afterwards is left as typed
    const later = await note("- [ ] 之後打的 {task}\n");
    const count = await events();
    await run();
    expect(await events()).toBe(count);
    expect((await row(later)).markdown).toBe("- [ ] 之後打的 {task}\n");
  });

  it("a note open in a room, just changed or in the trash waits, and is done on a later pass", async () => {
    await fresh();
    const open = await note("- [ ] a {task}\n");
    const trashed = await note("- [ ] b {task}\n");
    expect((await send(`/nodes/${trashed}`, "DELETE")).status).toBeLessThan(300);
    const versions = (await rows("SELECT 1 FROM note_versions WHERE workspace_id = $1")).length;
    await run(60_000); // both were just made
    expect((await row(open)).markdown).toBe("- [ ] a {task}\n");
    leaveOpenNotes((_w, noteId) => noteId === open);
    await run();
    expect((await row(open)).markdown).toBe("- [ ] a {task}\n");
    leaveOpenNotes(() => false);
    await run();
    expect((await row(open)).markdown).toBe("- [ ] a {{task}}\n");
    expect((await row(trashed)).markdown).toBe("- [ ] b {task}\n");
    expect((await rows("SELECT 1 FROM note_versions WHERE workspace_id = $1")).length).toBe(versions + 1);
  });

  it("a skill stays as its author saved it, in a space of one person too", async () => {
    await fresh();
    const space = (await q<{ id: string }>("SELECT id FROM spaces WHERE workspace_id = $1 AND kind = 'personal' LIMIT 1", [workspaceId])).rows[0];
    const text = "每週整理 {{skill}}\n\n- [ ] 收信 {task}\n";
    const skill = await note(text);
    const tag = (await seedQ<{ id: string }>("INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, tag_schema) VALUES ($1,'manual','class_tag','技能',$2,'{\"module\":\"skills\"}'::jsonb) RETURNING id::text", [workspaceId, `skill-${randomUUID().slice(0, 8)}`])).rows[0]!.id;
    await giveFunction(workspaceId, tag, "skills");
    const tagged = await note("- [ ] 掛標籤的技能 {task}\n");
    await seedQ("INSERT INTO node_tags (node_id, tag_id) VALUES ($1,$2)", [tagged, tag]);
    const plain = await note("- [ ] 收信 {task}\n");
    expect(space).toBeDefined();
    await seedQ("UPDATE content_nodes SET space_id = $2 WHERE workspace_id = $1 AND id = ANY($3::uuid[])", [workspaceId, space!.id, [skill, tagged, plain]]);
    await run();
    expect((await row(skill)).markdown).toBe(text);
    expect((await row(tagged)).markdown).toBe("- [ ] 掛標籤的技能 {task}\n");
    expect((await row(plain)).markdown).toBe("- [ ] 收信 {{task}}\n");
  });

  it("a device that joined leaves the notes to where they came from", async () => {
    await fresh();
    const id = await note("- [ ] a {task}\n");
    await seedQ("INSERT INTO sync_join (workspace_id, source_node, cut_seq, state) VALUES ($1, 'the-server', 0, 'done')", [workspaceId]);
    await run();
    expect((await row(id)).markdown).toBe("- [ ] a {task}\n");
  });

  it("a word that does not count stays: the module off, or a person's own tag of that name", async () => {
    await fresh();
    const own = await send("/tags", "POST", { name: "task" });
    expect(own.status, await own.clone().text()).toBeLessThan(300);
    const mine = await note("- [ ] a {task}\n");
    const card = await note("b {review}\n");
    await q("UPDATE workspaces SET modules_off = '[\"review\"]' WHERE id = $1", [workspaceId]);
    await run();
    expect((await row(mine)).markdown).toBe("- [ ] a {task}\n");
    expect((await row(card)).markdown).toBe("b {review}\n");
  });
});
