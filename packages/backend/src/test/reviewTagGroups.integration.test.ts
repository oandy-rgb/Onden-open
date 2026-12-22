// Two things the user docs and the editor hint state about review cards (docs/architecture/block-nodes.md 「寫法」,
// issue #2626): of several `{…}` at a line's end only the last is the block's tags, and review settings are read from
// the review module's own tag only.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import reviewRouter from "../modules/review/routes.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedClassTag } from "./helpers/seedClassTag.js";
import { seedQ } from "./helpers/seedQ.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "tag-groups-admin", name: "Tag groups", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
registerShippedModules();
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/review", reviewRouter);
const send = (url: string, method: string, body: unknown) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const makeNote = async (markdown: string): Promise<string> => {
  const res = await send("/nodes", "POST", { title: `Groups ${randomUUID().slice(0, 8)}`, markdown });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
};
const blocksOf = async (noteId: string) => (await q<{ id: string; tags: string[]; card: boolean }>(
  `SELECT b.id::text AS id,
          coalesce(array_agg(t.title ORDER BY t.title) FILTER (WHERE t.title IS NOT NULL), '{}') AS tags,
          EXISTS (SELECT 1 FROM function_refs f WHERE f.holder_block_id = b.id AND f.function_id = 'review') AS card
     FROM block_nodes b
     LEFT JOIN block_node_tags bt ON bt.block_node_id = b.id
     LEFT JOIN content_nodes t ON t.id = bt.tag_id
    WHERE b.note_id = $1 GROUP BY b.id`, [noteId])).rows;

describe.skipIf(!isTestDb)("review: tag groups and tag settings (DB)", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Tag groups',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });

  it("`{child} {複習}` makes the card, and only the last group counts as tags", async () => {
    const body = "樣本問題 {子標籤} {複習}";
    const noteId = await makeNote(body);
    expect(await blocksOf(noteId)).toMatchObject([{ tags: [], card: true }]); // 複習 is the module's word, not a tag
    expect((await q<{ markdown: string }>("SELECT markdown FROM content_nodes WHERE id=$1", [noteId])).rows[0]!.markdown).toBe(body);
    expect((await q("SELECT 1 FROM content_nodes WHERE workspace_id=$1 AND title='子標籤'", [workspaceId])).rows).toHaveLength(0);
  });

  it("one group `{a, b}` tags with `a` and still makes the card", async () => {
    const noteId = await makeNote("另一個樣本問題 {子標籤甲, 複習}");
    expect(await blocksOf(noteId)).toMatchObject([{ tags: ["子標籤甲"], card: true }]);
  });

  it("review settings written on an ordinary tag do nothing", async () => {
    const tag = await seedClassTag(workspaceId, { name: `一般-${randomUUID().slice(0, 6)}` });
    await seedQ(`UPDATE content_nodes SET tag_schema = tag_schema || '{"behaviour":{"review":{"maximum_interval_days":1}}}'::jsonb WHERE id=$1`, [tag.tagId]);
    const title = (await q<{ title: string }>("SELECT title FROM content_nodes WHERE id=$1", [tag.tagId])).rows[0]!.title;
    const noteId = await makeNote(`設定樣本 {${title}, 複習}`);
    const [block] = await blocksOf(noteId);
    expect(block).toMatchObject({ card: true });
    expect(block!.tags).toContain(title);
    const now = "2026-05-01T08:00:00.000Z";
    const res = await send(`/review/blocks/${block!.id}/grade`, "POST", { rating: 3, now });
    expect(res.status).toBe(200);
    const { state } = await res.json() as { state: { due: string } };
    // The tag's one-day ceiling would put the card due the next day; the default schedule is further out.
    expect(new Date(state.due).getTime() - new Date(now).getTime()).toBeGreaterThan(24 * 60 * 60 * 1000);
  });
});
