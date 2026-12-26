// What moving a subtree of 1,000 notes to another space costs on the node that writes it (services/spaces.ts moveToSpace; transport proposal §4 item 21),
// and what one ordinary save costs beside it. A folder with 1,000 notes under it (seven levels; a third link to other notes by title; 50 of them want a slug a
// note of the target space holds, so the slug rule gives way 50 times) moves from space A to space B. Counted: the statements of the move's transaction, and
// of one save of a note's text with links (the median of MOVE_SCALE_SAVES, 15 by default). Times are printed for the PR (`[move scale]` lines), not asserted.
// The bound: the slugs and links of the moved notes are a set (spine/noteSlugs.ts settleSlugs, services/wikilinkEdges.ts syncWikilinkEdges): what is left a
// note is the event each moved note records (NODE_SPACE_CHANGED: the sync re-ships every note an event names).
// SAFETY: one database made from the migrated template (PGlite, or a new database on a `_test` server); nothing shared is touched.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { withRequestDevice } from "../requestContext.js";
import { moveToSpace } from "../services/spaces.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { stampTransaction } from "../spine/stamps.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, makeCaller, openNode } from "./helpers/stampedWorld.js";
import { transactionsOf, type Tx } from "./helpers/transactionsOf.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const NOTES = 1_000;
const DEPTH = 7;
const MEETING = 50;
/** How many saves the median is of (MOVE_SCALE_SAVES: more for a quieter number) */
const SAVES = Number(process.env.MOVE_SCALE_SAVES ?? 15);

/** The transaction of `fn` that ran the most statements. */
async function largest(fn: () => Promise<unknown>): Promise<Tx> {
  const { txs } = await transactionsOf(fn);
  return [...txs].sort((a, b) => b.statements - a.statements)[0]!;
}

describe.runIf(isTestDb)("a subtree of 1,000 notes moved to another space, on the node that writes it", () => {
  it("its slugs and links are a set: the move's statements grow by the event a note, and an ordinary save stays as it was", async () => {
    const node = await openNode("move-scale"); open.push(node);
    const world = await buildSourceWorld(node);
    await onNode(node, async () => {
      const folder = randomUUID();
      const stamped = (fn: () => Promise<void>) => withRequestDevice(randomUUID(), () => withTransaction(() => withEventTransaction(world.ws, async () => {
        await stampTransaction(world.ws, world.owner.id, { system: false, notAPerson: false }); await fn();
      })));
      await stamped(async () => {
        await q(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES ($1, $2, 'manual', 'content', 'folder', 'folder', '', $3)`,
          [folder, world.ws, world.spaceA]);
        // level by level: the notes of a level hang under the notes of the level above
        let above: string[] = [folder];
        for (let level = 0; level < DEPTH; level++) {
          const n = Math.floor(NOTES / DEPTH) + (level < NOTES % DEPTH ? 1 : 0);
          above = (await q<{ id: string }>(
            `INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id, parent_id)
             SELECT gen_random_uuid(), $1, 'manual', 'content', 'under ' || $4::int || ' ' || g, 'under-' || $4::int || '-' || g,
                    CASE WHEN g % 3 = 0 THEN 'see [[under ' || $4::int || ' ' || (g + 1) || ']] and [[far ' || (g % 20) || ']]' ELSE 'body ' || g END, $2, ($5::uuid[])[1 + g % cardinality($5::uuid[])]
               FROM generate_series(1, $3::int) g RETURNING id::text`,
            [world.ws, world.spaceA, n, level, above])).rows.map((r) => r.id);
        }
        // notes of B: some link to the moved ones, 50 hold a slug moved notes want
        await q(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id)
                 SELECT gen_random_uuid(), $1, 'manual', 'content', 'far ' || g, 'far-' || g, 'see [[under 0 ' || g || ']]', $2 FROM generate_series(0, 19) g`, [world.ws, world.spaceB]);
        await q(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id)
                 SELECT gen_random_uuid(), $1, 'manual', 'content', 'held ' || g, 'under-1-' || g, '', $2 FROM generate_series(1, $3::int) g`, [world.ws, world.spaceB, MEETING]);
      });
      await q(`ANALYZE`);
      const t0 = performance.now();
      const move = await largest(() => moveToSpace(world.owner, world.ws, folder, world.spaceB, null));
      const moveMs = performance.now() - t0;
      const gaveWay = Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND slug ~ '^under-1-[0-9]+-2$'`, [world.ws, world.spaceB])).rows[0]!.n);
      const edges = Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM node_edges WHERE workspace_id = $1 AND origin = 'wikilink'`, [world.ws])).rows[0]!.n);

      // an ordinary save of a note's text with links, in the moved tree (now in B)
      const call = makeCaller(world.owner);
      const saved = (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND title = 'under 3 3'`, [world.ws])).rows[0]!.id;
      const saves: Tx[] = [];
      for (let i = 0; i < SAVES; i++) {
        const s0 = performance.now();
        const tx = await largest(() => call("PATCH", `/api/nodes/${saved}`, { markdown: `version ${i}: see [[under 3 ${i + 4}]] and [[far ${i}]]` }));
        saves.push({ statements: tx.statements, ms: performance.now() - s0 });
      }
      const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
      const save = { statements: median(saves.map((s) => s.statements)), ms: median(saves.map((s) => s.ms)) };
      console.log(`[move scale] ${process.env.ONDEN_DB_DRIVER ?? "postgres"}: a folder with ${NOTES} notes (${DEPTH} levels) moved to another space: ${moveMs.toFixed(0)} ms, ` +
        `${move.statements} statements in its transaction (${move.ms.toFixed(0)} ms); ${gaveWay} moved notes gave way to a slug of the space, ${edges} link edges after. ` +
        `One save of a note's text with links: ${save.statements} statements, ${save.ms.toFixed(1)} ms (median of ${SAVES})`);
      expect(gaveWay, "the moved notes that want a slug a note of B holds take the next free one").toBe(MEETING);
      // the event each moved note records (a few statements: mutate's event row and what it reads), plus a fixed number for the slugs and links
      expect(move.statements, "the move of 1,000 notes").toBeLessThanOrEqual(5 * NOTES + 300);
    });
  }, 600_000);
});
