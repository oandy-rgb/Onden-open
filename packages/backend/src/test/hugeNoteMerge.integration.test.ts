// A save that needs the three-way merge on a note near the size limit (1.9 million characters, 237,000
// lines). The merge once spread arrays that grow with the note into call arguments, which overflows the
// stack at about 120,000: the save answered 500 and what the writer typed was not stored.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { apiOnError } from "../httpError.js";
import { getWorkspaceId, pool, q } from "../db.js";
import nodeRouter from "../routes/nodes.js";
import { mergeBody } from "../services/eventLog/index.js";
import { awaitNodeDispatcher } from "../services/dispatcherQueue.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const LINES = 237_000;

afterAll(() => pool.end());

/** `count` lines of 8 characters. `distinct` false repeats 1,000 of them, which keeps the line diff on
 *  (past 65,535 distinct lines the merge takes the whole body as one change). The distinct numbers are scattered:
 *  in rising order the full-text index alone needs minutes for the second save, on main too (the proposal in #3216). */
const body = (distinct: boolean, count = LINES) =>
  Array.from({ length: count }, (_, i) => `l${String(distinct ? (i * 7919) % 1_000_000 : i % 1000).padStart(6, "0")}\n`).join("");
const first = (text: string) => `typed first\n${text}`;
const last = (text: string) => `${text}typed last\n`;

/** What a save stores when both writers changed the note. The note has no blank line, so it is one paragraph; each writer added a line of their own to
 *  it, so both lines are there (services/noteMerge/lines.ts), whichever way the lines repeat. The merge once overflowed the stack here (120,000 lines). */
const storedBySave = (base: string) => first(last(base));

/** What the merge stores when both writers changed the note. With every line different there is no line diff
 *  (bodyMerge.ts lineHunks), so the whole body is one conflict: the later save is kept and the earlier one stays in
 *  version history. */
const expected = (base: string, distinct: boolean) => (distinct ? last(base) : first(last(base)));

describe("merging a very large body", () => {
  for (const distinct of [true, false]) {
    it(distinct ? "keeps the saver's text and offers the other back (every line different)" : "keeps both writers' lines (lines repeat)", () => {
      const base = body(distinct);
      const r = mergeBody(base, last(base), first(base));
      expect(r.clean).toBe(!distinct);
      expect(r.merged === expected(base, distinct)).toBe(true);
      expect(r.conflicts.map((c) => c.current === first(base))).toEqual(distinct ? [true] : []);
    }, 60_000);
  }

  // The paragraph merge (bodyMergeMoves.ts) followed a run of added paragraphs one call deeper each.
  it("keeps a long run of added paragraphs when both writers also moved one", () => {
    const old = Array.from({ length: 20 }, (_, i) => `paragraph ${i} has words.`);
    const added = Array.from({ length: 32_000 }, (_, i) => `added ${i}`);
    const note = (units: string[]) => `${units.join("\n\n")}\n`;
    const incoming = note([...old.slice(1, 6), old[0]!, ...old.slice(6), ...added]);
    const current = note([...old.slice(0, 10), ...old.slice(11, 15), old[10]!, ...old.slice(15)]);
    const r = mergeBody(note(old), incoming, current);
    expect(r.clean).toBe(true);
    expect(r.merged).toBe(note([...old.slice(1, 6), old[0]!, ...old.slice(6, 10), ...old.slice(11, 15), old[10]!, ...old.slice(15), ...added]));
  }, 60_000);
});

describe.skipIf(!isTestDb)("a save that needs the merge on a very large note", () => {
  let ws = "";
  let space = "";
  const stamp = Date.now();
  const owner: ActorCtx = { id: "", name: "Owner", role: "admin", type: "human" };
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", owner); await next(); });
  app.route("/api/nodes", nodeRouter);
  const send = (path: string, method: string, json: unknown) =>
    app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(json) });

  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test', 'default') ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name`);
    ws = await getWorkspaceId();
    Object.assign(owner, await persistActor(ws, owner));
    space = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;
  });
  afterAll(async () => {
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1 AND title LIKE $2`, [ws, `HUGE ${stamp}%`]);
  });

  for (const distinct of [true, false]) {
    it(`is stored (${distinct ? "every line different" : "lines repeat"})`, async () => {
      const base = body(distinct);
      const created = await send("/api/nodes", "POST", { title: `HUGE ${stamp} ${distinct}`, markdown: base, space_id: space });
      expect(created.status).toBe(201);
      const { id } = await created.json() as { id: string };
      await awaitNodeDispatcher(id);
      expect((await send(`/api/nodes/${id}`, "PATCH", { markdown: first(base), base_markdown: base })).status).toBe(200);
      await awaitNodeDispatcher(id);
      const merged = await send(`/api/nodes/${id}`, "PATCH", { markdown: last(base), base_markdown: base });
      expect(merged.status).toBe(200);
      await awaitNodeDispatcher(id);
      const stored = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
      expect(stored === storedBySave(base)).toBe(true);
      // The first writer's text is still a version of the note, whether or not the merged body holds it.
      const versions = await q<{ n: string }>(
        `SELECT count(*)::text AS n FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
          WHERE v.note_id = $1 AND starts_with(b.content, 'typed first')`, [id]);
      expect(Number(versions.rows[0]!.n)).toBeGreaterThan(0);
    }, 300_000);
  }
});
