// A route kicks one outbox row's drain after answering (`void drainOutbox({ id })`: a new feed's first fetch, an
// approved effect), and the database closes while it runs. Closing waits for that drain (outbox.ts registers it with
// dbClose.ts), so its done-mark lands before the pool ends instead of failing on an ended pool.
// This file ends the pool: one scenario per file.

import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { pool, q } from "../db.js";
import { drainOutbox } from "../services/outbox.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

describe.skipIf(!isTestDatabase())("closing the database while a directly kicked drain runs", () => {
  it("the drain finishes, done-mark included, before the pool ends", async () => {
    const workspaceId = (await q<{ id: string }>(
      `INSERT INTO workspaces (name, slug) VALUES ('Close direct drain', $1) RETURNING id::text`, [`close-direct-${randomUUID()}`])).rows[0]!.id;
    const id = (await q<{ id: string }>(
      `INSERT INTO outbox (workspace_id, effect_kind, dedup_key, payload)
       VALUES ($1, 'git_commit', $2, jsonb_build_object('node_id', gen_random_uuid()::text, 'markdown', 'x', 'message', 'm'))
       RETURNING id::text`, [workspaceId, `direct:${randomUUID()}`])).rows[0]!.id;
    let started!: () => void;
    const performing = new Promise<void>((resolve) => { started = resolve; });
    // The effect outlasts the moment the pool is asked to close.
    const pass = drainOutbox({ id, perform: async () => { started(); await new Promise((r) => setTimeout(r, 300)); } });
    await performing;

    await pool.end();

    await expect(pass).resolves.toEqual({ done: 1, retried: 0, dead: 0 });
  });
});
