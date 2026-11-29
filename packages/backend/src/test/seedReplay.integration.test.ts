// A seeded generator must be replayable: one seed, run twice on fresh databases, draws the same writes on the same rows. Otherwise a red seed found by
// the fresh-seed runs can neither be replayed nor pinned as a fixed case (docs/agents/testing.md, the seed rule). The rows a generator picks from are
// read back from a database whose ids the server or randomUUID made, so every seeded pick orders them by a name the run gave them
// (helpers/distSim/rng.ts inSeedOrder). This file runs the generator twice per seed and compares what it did, written in those names, never in ids.
// A new seed each run unless PROPS_SEED names one; it is printed.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { ALL_TABLES, admit, exchange, makeRng, markWorld, peerOf, resetRowTurns, writeEachOp, writeEachRowKind, writeFor, type Peer } from "./helpers/stampedBundleWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

const SEED = process.env.PROPS_SEED ? PROPS_SEED : 1 + Math.floor(Math.random() * 2 ** 30);
console.log(`[seedReplay] seed ${SEED} (replay: PROPS_SEED=${SEED})`);

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** What a peer holds of what people wrote, each row named by titles, names and keys (the ids differ between two runs; the names do not). */
async function namedState(p: Peer): Promise<Record<string, string[]>> {
  return onNode(p.node, async () => {
    const rows = async (sql: string) => (await q<{ r: string }>(sql, [p.ws])).rows.map((x) => x.r).sort();
    return {
      notes: await rows(`SELECT n.title || ' under ' || COALESCE(par.title, '-') || CASE WHEN n.deleted_at IS NULL THEN '' ELSE ' (trash)' END || ': ' || COALESCE(n.markdown, '') AS r
                           FROM content_nodes n LEFT JOIN content_nodes par ON par.id = n.parent_id WHERE n.workspace_id = $1 AND n.node_type = 'content' AND n.source_type = 'manual'`),
      tags: await rows(`SELECT n.title || ' # ' || t.title AS r FROM node_tags nt JOIN content_nodes n ON n.id = nt.node_id JOIN content_nodes t ON t.id = nt.tag_id WHERE n.workspace_id = $1`),
      attributes: await rows(`SELECT n.title || ' . ' || a.key || ' = ' || a.value::text AS r FROM node_attributes a JOIN content_nodes n ON n.id = a.node_id WHERE a.workspace_id = $1`),
      pointers: await rows(`SELECT COALESCE(p.display_prefix, '') || ': ' || t.title || ' under ' || COALESCE(par.title, '-') AS r
                              FROM note_pointers p JOIN content_nodes t ON t.id = p.target_id LEFT JOIN content_nodes par ON par.id = p.parent_id WHERE p.workspace_id = $1`),
      feeds: await rows(`SELECT title AS r FROM rss_subscriptions WHERE workspace_id = $1`),
      mutes: await rows(`SELECT keyword AS r FROM rss_mutes WHERE workspace_id = $1`),
      calendars: await rows(`SELECT name || ' ' || enabled::text AS r FROM external_calendars WHERE workspace_id = $1`),
      // the tables batch 5 carries (migrations 236, 237), each named by what the run gave it
      prefs: await rows(`SELECT p.key || ' = ' || p.value::text AS r FROM actor_prefs p WHERE p.workspace_id = $1`),
      reviews: await rows(`SELECT n.title || ': ' || r.state AS r FROM review_states r JOIN content_nodes n ON n.id = r.node_id WHERE r.workspace_id = $1`),
      focus: await rows(`SELECT COALESCE(f.note, '') || ' on ' || COALESCE(t.title, '-') || CASE WHEN f.ended_at IS NULL THEN ' (running)' ELSE '' END AS r
                           FROM focus_sessions f LEFT JOIN content_nodes t ON t.id = f.task_id WHERE f.workspace_id = $1`),
      suggestions: await rows(`SELECT s.proposal_hash || '/' || i.seq || ' on ' || n.title || ': ' || i.status AS r FROM ai_edit_suggestion_items i JOIN ai_edit_suggestions s ON s.id = i.suggestion_id
                                 JOIN content_nodes n ON n.id = s.node_id WHERE s.workspace_id = $1`),
      bindings: await rows(`SELECT n.title || ' "' || b.link_text || '" -> ' || b.anchor_id AS r FROM block_link_bindings b JOIN content_nodes n ON n.id = b.note_id WHERE b.workspace_id = $1`),
      operators: await rows(`SELECT a.name || ' ' || a.write_mode || ' as ' || COALESCE(string_agg(m.permission, ',' ORDER BY m.permission), '-') AS r FROM actors a
                               LEFT JOIN space_members m ON m.actor_id = a.id WHERE a.workspace_id = $1 AND a.type = 'agent' GROUP BY a.id, a.name, a.write_mode`),
    };
  });
}

/** One run of the generator from `seed`: A holds the world, B joins it by snapshot; A writes, B takes it and writes over A's rows too, A takes that and writes
 *  again, then each op and each row kind once (so every pick over rows with server-made ids is reached whatever the seed). Returns the trace and A's state. */
async function runOnce(seed: number): Promise<{ trace: string[]; state: Record<string, string[]> }> {
  resetRowTurns();
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  const cap = await capture(na, world, 12_000);
  await fillFrom(nb, world, cap);
  const b = peerOf("B", nb, world);
  await admit(a, b);
  await admit(b, a);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  const trace: string[] = [];
  const rng = makeRng(seed);
  await writeFor(a, rng, 30, { weights: ALL_TABLES, trace });
  await exchange(a, b);
  await writeFor(b, rng, 30, { weights: ALL_TABLES, trace });
  await exchange(b, a);
  await writeFor(a, rng, 20, { weights: ALL_TABLES, trace });
  await writeEachOp(a, rng, ["tagMake", "tag", "untag", "point", "unpoint", "attr", "unattr", "trash", "purge", "recreate"], trace);
  await writeEachRowKind(a, rng, trace);
  const state = await namedState(a);
  for (const n of open.splice(0)) await n.close();
  return { trace, state };
}

describe.skipIf(!isTestDb)("a seed decides what the generator picks (helpers/stampedBundleWorld.ts writeFor)", () => {
  it("two runs of one seed on fresh nodes make the same writes on the same rows, and leave the same rows", async () => {
    const first = await runOnce(SEED);
    const second = await runOnce(SEED);
    expect(second.trace).toEqual(first.trace);
    expect(second.state).toEqual(first.state);
    // the run reached picks among rows whose ids the server made (pointers, attributes, feeds, mutes, calendars, tags, actors): a pass is not an empty one.
    // These are reached whatever the seed (the last writes do each once); untag and recreate are counted, a seed may draw none that writes.
    const reached = (what: string) => first.trace.filter((line) => line.includes(`: ${what} `) && !line.endsWith("refused")).length;
    for (const what of ["unpoint", "unattr", "row feed", "row mute", "row calendar", "row moduleSettings", "row config", "row member",
      "row pref", "row review", "row focus", "row suggestion", "row binding", "row operator"]) {
      expect(reached(what), `no ${what} in\n${first.trace.join("\n")}`).toBeGreaterThan(0);
    }
    console.info(`[seedReplay] ${first.trace.length} writes; untag ${reached("untag")}, recreate ${reached("recreate")}, tag ${reached("tag")}`);
  }, 600_000);
});
