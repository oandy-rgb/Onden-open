// Cost of a ONE-grapheme search (no length floor): p50/p95 of services/nodeSearch.searchNodes for a Han character, a Latin letter,
// a digit and an emoji over a generated workspace with bodies, on each text engine this machine can run.
//   DATABASE_URL=postgres://…/onden_bench_test [NOTES=20000] [REPS=60] npx tsx scripts/measure-search-one-grapheme.mts
// Needs a database whose schema is loaded (db/schema.sql; for pgroonga a server with the extension). Writes only into one new workspace.
// Engines: portable (ILIKE) on the plain table, portable with the trigram index PGlite adds (db.ts), and pgroonga when the extension is installed
// — otherwise the line says "NOT RUN". Prints one table; nothing is asserted.
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { q, pool } from "../src/db.js";
import { searchNodes } from "../src/services/nodeSearch.js";
import { resetTextSearchEngineChoice } from "../src/services/textSearch.js";
import { persistActor } from "../src/test/helpers/persistActor.js";
import { setWorkspaceOwner } from "../src/test/helpers/setOwner.js";

const NOTES = Number(process.env.NOTES ?? 20_000);
const REPS = Number(process.env.REPS ?? 60);
// The last two are reference rows (two Han, a whole word): what a query that was always sent costs on the same data.
const QUERIES: Array<[string, string]> = [["Han", "筆"], ["Latin letter", "q"], ["digit", "7"], ["2 Latin", "qu"], ["2 Latin, none", "zz"], ["emoji", "😀"], ["ref: 2 Han", "筆記"], ["ref: word", "quick"]];

const ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('measure one grapheme', $1) RETURNING id::text`, [`measure-${randomUUID()}`])).rows[0]!.id;
const actor = await persistActor(ws, { id: "", name: "owner", type: "human", role: "editor" });
await setWorkspaceOwner(ws, actor.id);

// ~600-character bodies of mixed Han, Latin words, digits and the odd emoji, so every query matches a share of the notes.
const t0 = performance.now();
// Seeding is a measuring fixture, not a note write: straight into the table (q() refuses core writes outside a transaction).
await pool.query(`
  INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, order_key)
  SELECT gen_random_uuid(), $1, 'manual', 'content', 'note ' || g || CASE WHEN g % 5 = 0 THEN ' 筆記' ELSE '' END, 'm-' || g,
    (SELECT string_agg(CASE (floor(random() * 10))::int
        WHEN 0 THEN '筆' WHEN 1 THEN '記' WHEN 2 THEN '書' WHEN 3 THEN 'quick' WHEN 4 THEN 'brown' WHEN 5 THEN 'fox' WHEN 6 THEN (floor(random() * 100))::text
        WHEN 7 THEN '課程' WHEN 8 THEN 'notes' ELSE (CASE WHEN random() < 0.05 THEN '😀' ELSE 'the' END) END, ' ')
       FROM generate_series(1, 120 + (g % 7))),
    'a' || lpad(to_hex(g), 8, '0')
  FROM generate_series(1, $2) g`, [ws, NOTES]);
await q(`ANALYZE content_nodes`);
console.log(`seeded ${NOTES} notes in ${((performance.now() - t0) / 1000).toFixed(1)} s`);

const pgroonga = (await q(`SELECT 1 FROM pg_extension WHERE extname = 'pgroonga'`)).rows.length > 0;
const trgm = await pool.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`).then(() => true, () => false);
const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;

async function run(label: string, engine: "portable" | "pgroonga") {
  process.env.ONDEN_SEARCH_ENGINE = engine;
  resetTextSearchEngineChoice();
  for (const [name, query] of QUERIES) {
    await searchNodes(ws, query, actor, 30); // warm
    const times: number[] = [];
    let rows = 0;
    for (let i = 0; i < REPS; i++) {
      const start = performance.now();
      rows = (await searchNodes(ws, query, actor, 30)).length;
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(`${label.padEnd(34)} ${name.padEnd(13)} ${JSON.stringify(query).padEnd(5)} p50 ${pct(times, 0.5).toFixed(1).padStart(7)} ms   p95 ${pct(times, 0.95).toFixed(1).padStart(7)} ms   rows ${rows}`);
  }
}

await run("portable, no trigram index", "portable");
if (trgm) {
  await pool.query(`CREATE INDEX IF NOT EXISTS content_nodes_trgm_idx ON content_nodes USING gin (title gin_trgm_ops, markdown gin_trgm_ops)`);
  await pool.query(`ANALYZE content_nodes`);
  await run("portable, trigram index (as PGlite)", "portable");
} else console.log("portable with trigram index: NOT RUN (pg_trgm cannot be created here)");
if (pgroonga) await run("pgroonga", "pgroonga");
else console.log("pgroonga: NOT RUN (the extension is not installed on this machine)");
await pool.end();
