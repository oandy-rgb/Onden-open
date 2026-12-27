// How long GET /api/bootstrap takes at 10,000 notes on PGlite, and which query the time goes to.
//
//   tsx scripts/bench/bootstrap10k.ts seed <dir>      build a 10k-note workspace in <dir> (a PGlite data directory)
//   tsx scripts/bench/bootstrap10k.ts measure <dir>   time each bootstrap shape, three runs each, with the slowest queries
//
// The workspace has the shape of scripts/bench/seed.ts at half size (10k notes, 150 tags, 20k tag pairs, 30k attributes,
// 30k links, 75k events), written straight into the tables. The owner and one member (the editor, a member of the
// default space) are both measured: the events' visibility rule differs between them. Not part of any test run.
import { setEnvironment } from "../../src/config.js";

const [mode, dir] = process.argv.slice(2);
if ((mode !== "seed" && mode !== "measure") || !dir) {
  console.error("usage: bootstrap10k.ts seed|measure <pglite-dir>");
  process.exit(2);
}
setEnvironment({
  NODE_ENV: "production",
  ONDEN_DB_DRIVER: "pglite",
  ONDEN_PGLITE_DIR: dir,
  BETTER_AUTH_SECRET: "bench-only-never-used-to-sign-a-session",
  BETTER_AUTH_URL: "http://localhost",
  LOG_LEVEL: "warn",
});

const { migrate, pglite, pool } = await import("../../src/db.js");
const { makeRng } = await import("./common.js");

const SHAPE = { notes: 10_000, tags: 150, nodeTags: 20_000, attributes: 30_000, edges: 30_000, events: 75_000 } as const;
const BASE_TIME = Date.UTC(2025, 5, 1);
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

async function insertUnnest(table: string, cols: Record<string, { type: string; values: unknown[] }>, batch = 2_000) {
  const names = Object.keys(cols);
  const total = cols[names[0]!]!.values.length;
  const casts = names.map((n, i) => `$${i + 1}::${cols[n]!.type}[]`).join(", ");
  for (let from = 0; from < total; from += batch) {
    await pool.query(`INSERT INTO ${table} (${names.join(", ")}) SELECT * FROM unnest(${casts})`, names.map((n) => cols[n]!.values.slice(from, from + batch)));
  }
}

async function seed() {
  await migrate({ seedNativeActor: false });
  const rng = makeRng(20261211);
  const workspaceId = (await pool.query<{ id: string }>("SELECT id FROM workspaces ORDER BY created_at LIMIT 1")).rows[0]!.id;
  const ownerId = rng.uuid();
  const editorId = rng.uuid();
  await pool.query(
    `INSERT INTO actors (id, workspace_id, name, type, external_id, created_at) VALUES
       ($1, $3, 'Bench Owner', 'human', 'bench-owner', $4), ($2, $3, 'Bench Editor', 'human', 'bench-editor', $4)`,
    [ownerId, editorId, workspaceId, iso(BASE_TIME)]);
  await pool.query(
    `INSERT INTO space_members (space_id, actor_id, permission)
     SELECT s.id, a.id, 'edit' FROM spaces s, actors a WHERE s.workspace_id = $1 AND s.is_default AND a.id IN ($2, $3)
     ON CONFLICT (space_id, actor_id) DO NOTHING`, [workspaceId, ownerId, editorId]);
  await pool.query("UPDATE workspaces SET owner_actor_id = $2 WHERE id = $1", [workspaceId, ownerId]);
  await pool.query("ALTER TABLE domain_events DISABLE TRIGGER domain_events_actor_ref");

  const tagIds: string[] = [];
  const tags = { id: { type: "uuid", values: [] as unknown[] }, title: { type: "text", values: [] as unknown[] }, parent_id: { type: "uuid", values: [] as unknown[] } };
  for (let i = 0; i < SHAPE.tags; i++) {
    const id = rng.uuid();
    tagIds.push(id);
    tags.id.values.push(id); tags.title.values.push(`標籤${i}`); tags.parent_id.values.push(i < 15 ? null : tagIds[rng.int(15)]);
  }
  await pool.query(
    `INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, parent_id, created_at, updated_at)
     SELECT id, $1, 'manual', 'class_tag', title, 'tag-' || ord, parent_id, $5, $5
       FROM unnest($2::uuid[], $3::text[], $4::uuid[]) WITH ORDINALITY AS t(id, title, parent_id, ord)
      ORDER BY (parent_id IS NOT NULL)`,
    [workspaceId, tags.id.values, tags.title.values, tags.parent_id.values, iso(BASE_TIME)]);

  const noteIds: string[] = [];
  const notes = {
    id: { type: "uuid", values: [] as unknown[] }, title: { type: "text", values: [] as unknown[] }, markdown: { type: "text", values: [] as unknown[] },
    parent_id: { type: "uuid", values: [] as unknown[] }, sort_order: { type: "int", values: [] as unknown[] }, created_at: { type: "timestamptz", values: [] as unknown[] },
  };
  const children = new Map<string, number>();
  for (let i = 0; i < SHAPE.notes; i++) {
    const id = rng.uuid();
    noteIds.push(id);
    const parent = i < 200 ? null : noteIds[rng.int(Math.min(i, 1_500))]!;
    const siblings = children.get(parent ?? "root") ?? 0;
    children.set(parent ?? "root", siblings + 1);
    notes.id.values.push(id); notes.title.values.push(`筆記 ${i}`);
    notes.markdown.values.push(`# 筆記 ${i}\n\n${"今天整理了這週的進度，需要再確認一次資料來源。".repeat(20)}\n`);
    notes.parent_id.values.push(parent); notes.sort_order.values.push(siblings);
    notes.created_at.values.push(iso(BASE_TIME + Math.floor((i / SHAPE.notes) * 300 * DAY)));
  }
  for (let from = 0; from < SHAPE.notes; from += 1_000) {
    const slice = Object.values(notes).map((col) => col.values.slice(from, from + 1_000));
    await pool.query(
      `INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, parent_id, sort_order, created_at, updated_at)
       SELECT id, $1, 'manual', 'content', title, 'note-' || id, markdown, parent_id, sort_order, created_at, created_at
         FROM unnest($2::uuid[], $3::text[], $4::text[], $5::uuid[], $6::int[], $7::timestamptz[]) AS t(id, title, markdown, parent_id, sort_order, created_at)`,
      [workspaceId, ...slice]);
  }

  const pairs = new Set<string>();
  const nodeTags = { node_id: { type: "uuid", values: [] as unknown[] }, tag_id: { type: "uuid", values: [] as unknown[] } };
  for (let i = 0; pairs.size < SHAPE.nodeTags; i = (i + 1) % SHAPE.notes) {
    const node = noteIds[i]!; const tag = tagIds[rng.int(SHAPE.tags)]!;
    if (pairs.has(node + tag)) continue;
    pairs.add(node + tag);
    nodeTags.node_id.values.push(node); nodeTags.tag_id.values.push(tag);
  }
  await insertUnnest("node_tags", nodeTags);

  const attrs = {
    id: { type: "uuid", values: [] as unknown[] }, workspace_id: { type: "uuid", values: [] as unknown[] }, node_id: { type: "uuid", values: [] as unknown[] },
    key: { type: "text", values: [] as unknown[] }, value: { type: "text", values: [] as unknown[] }, value_type: { type: "text", values: [] as unknown[] },
  };
  for (let i = 0; attrs.id.values.length < SHAPE.attributes; i++) {
    const round = Math.floor(i / SHAPE.notes);
    attrs.id.values.push(rng.uuid()); attrs.workspace_id.values.push(workspaceId); attrs.node_id.values.push(noteIds[i % SHAPE.notes]);
    attrs.key.values.push(["status", "priority", "due"][round]); attrs.value.values.push(round === 1 ? String(1 + rng.int(5)) : round === 0 ? "todo" : "2026-01-01");
    attrs.value_type.values.push(["text", "number", "date"][round]);
  }
  await insertUnnest("node_attributes", attrs);

  const seen = new Set<string>();
  const edges = {
    id: { type: "uuid", values: [] as unknown[] }, workspace_id: { type: "uuid", values: [] as unknown[] }, source_node_id: { type: "uuid", values: [] as unknown[] },
    target_node_id: { type: "uuid", values: [] as unknown[] }, edge_type: { type: "text", values: [] as unknown[] }, status: { type: "text", values: [] as unknown[] },
  };
  while (edges.id.values.length < SHAPE.edges) {
    const a = noteIds[rng.int(SHAPE.notes)]!; const b = noteIds[rng.int(SHAPE.notes)]!;
    if (a === b || seen.has(a + b)) continue;
    seen.add(a + b);
    edges.id.values.push(rng.uuid()); edges.workspace_id.values.push(workspaceId); edges.source_node_id.values.push(a);
    edges.target_node_id.values.push(b); edges.edge_type.values.push("link"); edges.status.values.push("active");
  }
  await insertUnnest("node_edges", edges);

  const events = {
    workspace_id: { type: "uuid", values: [] as unknown[] }, actor_type: { type: "text", values: [] as unknown[] }, actor_id: { type: "text", values: [] as unknown[] },
    event_type: { type: "text", values: [] as unknown[] }, target_type: { type: "text", values: [] as unknown[] }, target_id: { type: "text", values: [] as unknown[] },
    payload: { type: "jsonb", values: [] as unknown[] }, created_at: { type: "timestamptz", values: [] as unknown[] },
  };
  for (let i = 0; i < SHAPE.events; i++) {
    const target = i < SHAPE.notes ? i : rng.int(SHAPE.notes);
    events.workspace_id.values.push(workspaceId); events.actor_type.values.push("user");
    events.actor_id.values.push(rng.next() < 0.7 ? ownerId : editorId);
    events.event_type.values.push(i < SHAPE.notes ? "NODE_CREATED" : "NODE_UPDATED");
    events.target_type.values.push("node"); events.target_id.values.push(noteIds[target]);
    events.payload.values.push(JSON.stringify({ node_id: noteIds[target], title: `筆記 ${target}` }));
    events.created_at.values.push(iso(BASE_TIME + Math.floor((i / SHAPE.events) * 400 * DAY)));
  }
  await insertUnnest("domain_events", events, 5_000);
  await pool.query("ALTER TABLE domain_events ENABLE TRIGGER domain_events_actor_ref");
  await pool.query("UPDATE workspaces SET membership_epoch = membership_epoch + 1 WHERE id = $1", [workspaceId]);
  await pool.query("VACUUM ANALYZE");
  const counts = await pool.query(`SELECT (SELECT count(*) FROM content_nodes)::int AS nodes, (SELECT count(*) FROM domain_events)::int AS events`);
  console.log(`seeded ${dir}: ${JSON.stringify(counts.rows[0])}`);
}

type Timed = { sql: string; ms: number };

async function measure() {
  const { buildBootstrap } = await import("../../src/services/sync/index.js");
  const { resolveCurrentActor } = await import("../../src/spine/currentActor.js");
  const database = await pglite!.database();
  const timed: Timed[] = [];
  const original = database.query.bind(database);
  (database as { query: typeof database.query }).query = (async (sql: string, params?: unknown[], options?: unknown) => {
    const started = performance.now();
    try { return await (original as (s: string, p?: unknown[], o?: unknown) => Promise<unknown>)(sql, params, options); }
    finally { timed.push({ sql, ms: performance.now() - started }); }
  }) as typeof database.query;

  const ws = (await pool.query<{ id: string; owner_actor_id: string }>("SELECT id, owner_actor_id FROM workspaces ORDER BY created_at LIMIT 1")).rows[0]!;
  const editor = (await pool.query<{ id: string }>("SELECT id FROM actors WHERE external_id = 'bench-editor'")).rows[0]!.id;
  const shapes = [
    { name: "meta-only (?nodes=none, lean2)", opts: { slimBodies: true, metaOnly: true, lean: true, compact: true } },
    { name: "slim (?bodies=none, lean2)", opts: { slimBodies: true, lean: true, compact: true } },
    { name: "full (lean2)", opts: { slimBodies: false, lean: true, compact: true } },
  ];
  const only = process.env.BENCH_SHAPE;
  for (const [who, id] of [["owner", ws.owner_actor_id], ["member", editor]] as const) {
    const actor = await resolveCurrentActor({ id, tokenScope: undefined }, ws.id);
    for (const shape of shapes) {
      if (only && !shape.name.startsWith(only)) continue;
      const runs: number[] = [];
      let slowest: Timed[] = [];
      let bytes = 0;
      for (let run = 0; run < 3; run++) {
        timed.length = 0;
        const started = performance.now();
        const payload = await buildBootstrap(actor, ws.id, shape.opts);
        runs.push(performance.now() - started);
        bytes = JSON.stringify(payload).length;
        slowest = [...timed].sort((a, b) => b.ms - a.ms).slice(0, 5);
      }
      console.log(`\n${who} · ${shape.name}: ${runs.map((ms) => `${(ms / 1000).toFixed(2)} s`).join(" / ")} · ${(bytes / 1024).toFixed(0)} KB`);
      for (const t of slowest) console.log(`  ${t.ms.toFixed(0).padStart(6)} ms  ${t.sql.replace(/\s+/g, " ").slice(0, 150)}`);
    }
  }
}

try {
  if (mode === "seed") await seed(); else await measure();
} finally {
  await pool.end();
}
process.exit(0);
