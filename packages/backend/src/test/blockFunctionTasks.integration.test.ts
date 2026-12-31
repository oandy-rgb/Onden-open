// A task written `{task}` and rewritten `{{task}}` (or back) is the same task: its row, its date and its done state
// stay, nothing goes to the trash and no second one is made. Random notes, random places swapped; and two devices,
// one rewriting the mark while the other edits the words of the same line.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import tagsRouter from "../routes/tags.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "function-mark-admin", name: "Function mark", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/tags", tagsRouter);
registerShippedModules();
const send = (url: string, method: string, body: unknown = {}) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const MARKS = ["{task}", "{{task}}", "{{任務}}", "｛｛task｝｝"] as const;
type Line = { done: boolean; topic: boolean; words: string };
const write = (lines: readonly Line[], marks: readonly string[]) =>
  lines.map((l, i) => `- [${l.done ? "x" : " "}] ${l.words} ${i} ${l.topic ? "{考點} " : ""}${l.topic && marks[i] === "{task}" ? "{{task}}" : marks[i]}`).join("\n") + "\n";

describe.skipIf(!isTestDb)("`{task}` and `{{task}}` name the same task", () => {
  const fresh = async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Function mark',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, { id: "function-mark-admin", name: "Function mark", role: "admin", type: "human" });
  };
  const note = async (markdown: string) => {
    const res = await send("/nodes", "POST", { title: `fm ${randomUUID().slice(0, 8)}`, markdown });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const save = async (id: string, markdown: string, base?: string) => {
    const res = await send(`/nodes/${id}`, "PATCH", { markdown, ...(base === undefined ? {} : { base_markdown: base }) });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const tasksOf = async (noteId: string) => (await q<{ id: string; title: string; deleted: boolean }>(
    `SELECT t.id::text, t.title, t.deleted_at IS NOT NULL AS deleted FROM content_nodes t
      WHERE t.parent_id = $1 AND EXISTS (SELECT 1 FROM function_refs r WHERE r.holder_node_id = t.id AND r.function_id = 'tasks') ORDER BY t.id`, [noteId])).rows;
  const tagCount = async () => (await q<{ n: number }>(
    "SELECT count(*)::int AS n FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title IN ('task', '任務')", [workspaceId])).rows[0]!.n;

  it("property: swapping the way the mark is written keeps every task, and makes no tag", async () => {
    await fresh();
    const line = fc.record({ done: fc.boolean(), topic: fc.boolean(), words: fc.constantFrom("a", "buy milk", "15:00 交報告", "讀第 9 章") });
    const mark = fc.constantFrom(...MARKS);
    await fc.assert(fc.asyncProperty(
      fc.array(line, { minLength: 1, maxLength: 4 }), fc.array(fc.array(mark, { minLength: 4, maxLength: 4 }), { minLength: 2, maxLength: 4 }),
      async (lines, writes) => {
        const id = await note(write(lines, writes[0]!));
        const made = await tasksOf(id);
        expect(made).toHaveLength(lines.length);
        for (const marks of writes.slice(1)) {
          await save(id, write(lines, marks));
          expect(await tasksOf(id)).toEqual(made);
        }
        expect(await tagCount()).toBe(0);
      }), { numRuns: 12 });
  }, 120_000);

  // The `{…}` is found by where it starts, by the merge's reading and by the edit: a function before it must not move that place.
  it("merging a tag moves the paragraph to the other one, with `{{task}}` or `{{review}}` before the `{…}` or after it", async () => {
    await fresh();
    const tagNamed = async (name: string) => {
      const res = await send("/tags", "POST", { name });
      expect(res.status, await res.clone().text()).toBeLessThan(300);
      return ((await res.json()) as { id: string }).id;
    };
    for (const line of ["- [ ] 甲 {{task}} {舊}", "- [ ] 甲 {舊} {{task}}", "乙 {{review}} {舊}", "乙 {舊} {{review}}"]) {
      const [from, into] = [await tagNamed(`舊${randomUUID().slice(0, 6)}`), await tagNamed(`新${randomUUID().slice(0, 6)}`)];
      const fromName = (await q<{ title: string }>("SELECT title FROM content_nodes WHERE id = $1", [from])).rows[0]!.title;
      const intoName = (await q<{ title: string }>("SELECT title FROM content_nodes WHERE id = $1", [into])).rows[0]!.title;
      const id = await note(`${line.replace("舊", fromName)}
`);
      const merged = await send(`/tags/${from}/merge`, "POST", { target_id: into });
      expect(merged.status, await merged.clone().text()).toBeLessThan(300);
      const body = (await q<{ markdown: string }>("SELECT markdown FROM content_nodes WHERE id = $1", [id])).rows[0]!.markdown;
      expect(body, line).toBe(`${line.replace("舊", intoName)}
`);
      const tagged = async () => (await q<{ tag_id: string }>(
        "SELECT t.tag_id::text FROM block_node_tags t JOIN block_nodes b ON b.id = t.block_node_id WHERE b.note_id = $1", [id])).rows.map((r) => r.tag_id);
      expect(await tagged(), line).toEqual([into]);
      // saved again, the merge holds: the old tag stays in the trash
      await save(id, `${body}
後面。
`);
      expect(await tagged(), line).toEqual([into]);
      expect((await q<{ gone: boolean }>("SELECT deleted_at IS NOT NULL AS gone FROM content_nodes WHERE id = $1", [from])).rows[0]!.gone, line).toBe(true);
    }
  });

  // Which words stay when both devices changed one line is the body merge's rule (services/noteMerge), the same for any
  // two edits; what this holds is that neither order makes a second task or loses the one there was.
  it("one device rewrites the mark while another edits the words of the line: one task, in either order", async () => {
    await fresh();
    const base = "- [ ] 交期末報告 {task}\n\n後面的段落。\n";
    const rewritten = base.replace("{task}", "{{task}}"), reworded = base.replace("交期末", "週五交期末");
    for (const order of [[rewritten, reworded], [reworded, rewritten]]) {
      const id = await note(base);
      const [made] = await tasksOf(id);
      for (const next of order) await save(id, next, base);
      expect((await tasksOf(id)).map((t) => [t.id, t.deleted])).toEqual([[made!.id, false]]);
    }
  });
});
