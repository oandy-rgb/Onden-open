// As many saves of one workspace at once as the database pool has connections, and more. Each save holds a
// connection for its transaction, so they queue on the workspace write lock holding every one of them. The
// save that gets the lock must then finish on what it has: it once asked the same pool for a second
// connection (blobs.putBlob), got none, and the whole queue was refused with 503 workspace_busy.
//
// SAFETY: only runs against a *_test database; skips otherwise. On PGlite there is one connection and no
// outside holder of the lock, so the saves are only sent together.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { apiOnError } from "../httpError.js";
import { getWorkspaceId, pool, q } from "../db.js";
import nodeRouter from "../routes/nodes.js";
import { awaitNodeDispatcher } from "../services/dispatcherQueue.js";
import { EVENT_APPEND_LOCK_SQL, eventAppendLockKey } from "../spine/eventLock.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { waitForEventLockWaiter } from "./helpers/eventLockWait.js";
import { needsSecondConnection } from "./helpers/pgliteSkips.js";
import { seedQ } from "./helpers/seedQ.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const POOL = pool.options?.max ?? 20;
// three paragraphs, so what the two writers add stands in different ones: one paragraph both changed would be a conflict, not the merge measured here
const BASE = "one\n\ntwo\n\nthree\n";

describe.skipIf(!isTestDb)("more saves at once than the pool has connections", () => {
  let ws = "";
  let space = "";
  const stamp = Date.now();
  let serial = 0;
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
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1 AND title LIKE $2`, [ws, `MANY ${stamp}%`]);
    await pool.end();
  });

  /** A note another writer has saved since BASE was loaded, so the next save from BASE has to merge. */
  async function note(): Promise<string> {
    const created = await send("/api/nodes", "POST", { title: `MANY ${stamp} ${serial++}`, markdown: BASE, space_id: space });
    const { id } = await created.json() as { id: string };
    expect((await send(`/api/nodes/${id}`, "PATCH", { markdown: `server\n\n${BASE}`, base_markdown: BASE })).status).toBe(200);
    await awaitNodeDispatcher(id);
    return id;
  }

  /** `run` starts while an outside connection holds the workspace write lock; it is let go once `waiters`
   *  saves are queued on it. */
  async function behindTheLock<T>(waiters: number, run: () => Promise<T>): Promise<T> {
    if (needsSecondConnection) return run();
    // Its own connection, not one of the pool's: the saves are meant to have all of those.
    const { default: pg } = await import("pg");
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query(EVENT_APPEND_LOCK_SQL, [eventAppendLockKey(ws)]);
      const running = run();
      await waitForEventLockWaiter(holder as never, ws, 500, waiters);
      await holder.query("COMMIT");
      return await running;
    } finally {
      await holder.end();
    }
  }

  for (const [what, extra] of [["saves that merge", { base_markdown: BASE }], ["ordinary saves", {}]] as const) {
    it(`stores every one of ${POOL * 2} ${what}`, async () => {
      const ids: string[] = [];
      for (let i = 0; i < POOL * 2; i++) ids.push(await note());
      const statuses = await behindTheLock(Math.min(POOL, ids.length), () =>
        Promise.all(ids.map(async (id) => (await send(`/api/nodes/${id}`, "PATCH", { markdown: `${BASE}\nmine\n`, ...extra })).status)));
      expect(statuses).toEqual(ids.map(() => 200));
      const stored = await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = ANY($1::uuid[])`, [ids]);
      const want = "base_markdown" in extra ? `server\n\n${BASE}\nmine\n` : `${BASE}\nmine\n`;
      expect(stored.rows.map((r) => r.markdown)).toEqual(ids.map(() => want));
      await Promise.all(ids.map((id) => awaitNodeDispatcher(id)));
    }, 60_000);
  }
});
