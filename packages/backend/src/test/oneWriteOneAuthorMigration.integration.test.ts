// migration 309: a write (origin, seq) whose stamps and heads disagree only in that some name nobody gets its one named author and device on all of them; any
// other split write is left as it is. The migration's own preview (its header) says the same, write by write, before it runs.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { q, withTransaction } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { withRequestDevice } from "../requestContext.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { rerunMigration } from "./helpers/rerunMigration.js";
import { stampNumberClashes } from "./helpers/stampInvariant.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const MIGRATION = "309_one_write_one_author";
const sqlText = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../db/migrations", `${MIGRATION}.sql`), "utf8");

/** The preview query in the migration's header (comment lines `--   ...` after the `verdict` line, up to the next bare `--`). */
function previewQuery(): string {
  const lines = sqlText.split("\n");
  const from = lines.findIndex((l) => l.includes("against what the migration does.")) + 2;
  const out: string[] = [];
  for (let i = from; i < lines.length && lines[i] !== "--"; i++) out.push(lines[i]!.replace(/^--   ?/, ""));
  return out.join("\n");
}

const isTestDb = isTestDatabase();
const DEVICE = randomUUID();
let workspaceId = "";
let owner: ActorCtx = { id: "m309-owner", name: "Owner", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", owner); await withRequestDevice(DEVICE, next); });
app.route("/nodes", nodesRouter);
registerShippedModules();

type Write = { origin: string; seq: string };
type Part = { tbl: string; table_name: string; row_key: string; field: string; author: string | null; device: string | null; wall: string; counter: number; parts: number | null; gen: number };
/** Every stamp and head of `w`, all columns the migration may touch or must keep, in a fixed order. */
const partsOf = async (w: Write): Promise<Part[]> => (await q<Part>(
  `SELECT * FROM (SELECT 'stamp' AS tbl, table_name, row_key, field, author, device::text, hlc_wall::text AS wall, hlc_counter AS counter, parts, gen FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 AND seq = $3::bigint
   UNION ALL SELECT 'head', table_name, row_key, field, author, device::text, hlc_wall::text, hlc_counter, parts, gen FROM sync_stamp_heads WHERE workspace_id = $1 AND origin = $2 AND seq = $3::bigint) x
   ORDER BY tbl, table_name, row_key, field`, [workspaceId, w.origin, w.seq])).rows;
/** Change stamps the way the faulty data is, with the tables' triggers aside (a planted state, not a write). */
const plant = (text: string, params: unknown[]) => withTransaction(async () => {
  for (const t of ["sync_stamps", "sync_stamp_heads"]) await q(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  await q(text, params);
  for (const t of ["sync_stamps", "sync_stamp_heads"]) await q(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
});

/** A note with a task line: one write of several stamps (the note, its task, the paragraph row, the anchors). */
async function writeOfSeveralStamps(): Promise<Write & { note: string }> {
  const res = await app.request("/nodes", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: `m309 ${randomUUID().slice(0, 6)}`, markdown: "- [ ] 一 {task}\n" }) });
  expect(res.status).toBe(201);
  const note = ((await res.json()) as { id: string }).id;
  const w = (await q<Write>(`SELECT origin, seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [workspaceId, note])).rows[0]!;
  expect((await partsOf(w)).length).toBeGreaterThan(2);
  return { ...w, note };
}

describe.skipIf(!isTestDb)("migration 309: one write, one author", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('m309',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    owner = await persistActor(workspaceId, owner);
  });

  it("repairs a write some of whose stamps and heads name nobody, leaves every other split write and every whole write as it is, as its preview says", async () => {
    // the production case: the note's anchors row (`*`) and another part say nobody, the rest say the person; and a head of the same write says nobody
    const repair = await writeOfSeveralStamps();
    await plant(`UPDATE sync_stamps SET author = NULL, device = NULL WHERE workspace_id = $1 AND origin = $2 AND seq = $3::bigint AND table_name <> 'content_nodes'`, [workspaceId, repair.origin, repair.seq]);
    await plant(`INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta, parts, gen, gen_other)
                 SELECT workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, NULL, NULL, deleted, saw, meta, parts, gen, gen_other
                   FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [workspaceId, repair.note]);
    // two clock readings: a different fault, left
    const clocks = await writeOfSeveralStamps();
    await plant(`UPDATE sync_stamps SET author = NULL, device = NULL, hlc_counter = hlc_counter + 1 WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [workspaceId, clocks.note]);
    // two named authors: which one wrote is not ours to guess, left
    const named = await writeOfSeveralStamps();
    await plant(`UPDATE sync_stamps SET author = 'someone-else' WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [workspaceId, named.note]);
    await plant(`UPDATE sync_stamps SET author = NULL, device = NULL WHERE workspace_id = $1 AND origin = $2 AND seq = $3::bigint AND table_name = 'block_nodes'`, [workspaceId, named.origin, named.seq]);
    // an author without a device beside the same author with one (and a part that names nobody): which of the two is the write's is not ours to guess, left
    const noDevice = await writeOfSeveralStamps();
    await plant(`UPDATE sync_stamps SET device = NULL WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [workspaceId, noDevice.note]);
    await plant(`UPDATE sync_stamps SET author = NULL, device = NULL WHERE workspace_id = $1 AND origin = $2 AND seq = $3::bigint AND table_name = 'block_nodes'`, [workspaceId, noDevice.origin, noDevice.seq]);
    // a whole write that names nobody (a write outside the roots, alone): no split, untouched
    const nobody = await writeOfSeveralStamps();
    await plant(`UPDATE sync_stamps SET author = NULL, device = NULL WHERE workspace_id = $1 AND origin = $2 AND seq = $3::bigint`, [workspaceId, nobody.origin, nobody.seq]);
    const whole = await writeOfSeveralStamps();

    const key = (w: Write) => `${w.origin}:${w.seq}`;
    expect(new Set(await stampNumberClashes(workspaceId, 100))).toEqual(new Set([repair, clocks, named, noDevice].map(key)));
    const preview = (await q<{ workspace_id: string; origin: string; seq: string; verdict: string; author: string | null; device: string | null; nobody: string }>(previewQuery())).rows
      .filter((r) => r.workspace_id === workspaceId);
    expect(preview.map((r) => [`${r.origin}:${r.seq}`, r.verdict, r.author, r.device]).sort()).toEqual([
      [key(repair), "repair", owner.id, DEVICE],
      [key(clocks), "left: two clock readings", owner.id, DEVICE],
      [key(named), "left: two named authors or devices", expect.any(String), DEVICE],
      [key(noDevice), "left: two named authors or devices", owner.id, DEVICE],
    ].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)));
    expect(Number(preview.find((r) => `${r.origin}:${r.seq}` === key(repair))!.nobody)).toBeGreaterThan(1);

    const before = { repair: await partsOf(repair), clocks: await partsOf(clocks), named: await partsOf(named), noDevice: await partsOf(noDevice), nobody: await partsOf(nobody), whole: await partsOf(whole) };
    await rerunMigration(MIGRATION);
    // the repaired write: every part names the person and the device; nothing else of any part changed (count of parts, generation, clock)
    const after = await partsOf(repair);
    expect(after).toEqual(before.repair.map((p) => ({ ...p, author: owner.id, device: DEVICE })));
    // the others exactly as they were
    for (const w of ["clocks", "named", "noDevice", "nobody", "whole"] as const) expect(await partsOf({ clocks, named, noDevice, nobody, whole }[w]), w).toEqual(before[w]);
    expect(new Set(await stampNumberClashes(workspaceId, 100))).toEqual(new Set([clocks, named, noDevice].map(key)));
    // run again: nothing more to repair, nothing changes
    await rerunMigration(MIGRATION);
    expect(await partsOf(repair)).toEqual(after);
    // the triggers of the two tables are on again: a write still has its count of parts filled at commit
    const later = await writeOfSeveralStamps();
    expect((await partsOf(later)).every((p) => p.parts !== null && p.parts >= 1)).toBe(true);
  });
});
