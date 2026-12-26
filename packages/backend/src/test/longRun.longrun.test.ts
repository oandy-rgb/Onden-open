// Long mode (issue #2758): one workspace on three nodes used for a long time. The other random tests are many seeds of short runs on a new workspace, which
// find wrong results; this one finds data that grows and is never given back. The same generator as theirs (helpers/stampedBundleWorld.ts, `hot`: a few
// notes get most of the writes) writes LONGRUN_OPS times, the nodes exchange after every round, and what grew is measured on node A.
//
// Not part of the test suite (vitest.longrun.config.ts): `npm run bench` runs it (weekly on CI, scripts/bench/run.mjs), and `npm run bench:check` holds each
// number to bench-budgets.json. The seed is fixed, so two runs of one product measure the same writes; LONGRUN_SEED draws others.
// SAFETY: PGlite databases in memory made from the migrated template.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { openPglite } from "../dbPglite.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { fixedCase, seedFrom } from "./helpers/propsConfig.js";
import { ALL_TABLES, bundleFor, expectSame, exchange, makeRng, resetRowTurns, settleOver, take, threePeers, writeFor, type Op, type Peer } from "./helpers/stampedBundleWorld.js";
import { capture, fillFrom, openNode } from "./helpers/stampedWorld.js";

const SEED = seedFrom("LONGRUN_SEED") === seedFrom("PROPS_SEED") && !process.env.LONGRUN_SEED ? fixedCase(2758, "the run the longrun.* budgets were measured on") : seedFrom("LONGRUN_SEED");
const OPS = Number(process.env.LONGRUN_OPS ?? 3000);
const ROUNDS = 10;
/** How a person uses it: mostly writing in notes there already are. */
const WEIGHTS: Partial<Record<Op, number>> = { ...ALL_TABLES, create: 8, title: 6, body: 45, move: 3, reorder: 3, trash: 3, undelete: 1, purge: 2, recreate: 1,
  attr: 6, unattr: 2, tagMake: 1, tagShared: 0, tagApart: 0, tag: 4, untag: 2, point: 2, unpoint: 1, schemaKey: 1, row: 6, touch: 3 };

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** What this node holds, by what can pile up. */
const held = (p: Peer) => onNode(p.node, async () => (await q<Record<string, string>>(
  `SELECT (SELECT count(*) FROM sync_stamps) AS sync_stamps,
          (SELECT count(*) FROM sync_stamp_heads) AS sync_stamp_heads,
          (SELECT count(*) FROM sync_stamps WHERE deleted) AS tombstones,
          (SELECT COALESCE(sum((SELECT count(*) FROM jsonb_object_keys(s.saw))), 0) FROM sync_stamps s) AS saw_sources,
          (SELECT COALESCE(sum((SELECT count(*) FROM jsonb_object_keys(COALESCE(s.meta -> 'seen', '{}'::jsonb)))), 0) FROM sync_stamps s) AS seen_entries,
          (SELECT COALESCE(sum(pg_column_size(s.*)), 0) FROM sync_stamps s) AS stamp_bytes,
          (SELECT count(*) FROM note_versions) AS versions,
          (SELECT COALESCE(sum(pg_column_size(v.*)), 0) FROM note_versions v) + (SELECT COALESCE(sum(pg_column_size(e.*)), 0) FROM note_body_edits e)
            + (SELECT COALESCE(sum(pg_column_size(b.*)), 0) FROM blobs b) AS history_bytes,
          (SELECT count(*) FROM block_anchors) AS anchors,
          (SELECT count(*) FROM content_nodes) AS notes`)).rows[0]!);

type Sample = { ops: number } & Record<string, number>;
const sample = async (p: Peer, ops: number): Promise<Sample> => ({ ops, ...Object.fromEntries(Object.entries(await held(p)).map(([k, v]) => [k, Number(v)])) });

const timed = async <T>(fn: () => Promise<T>): Promise<[T, number]> => { const at = performance.now(); const out = await fn(); return [out, performance.now() - at]; };

describe("long mode", () => {
  it(`seed ${SEED}, ${OPS} writes on three nodes: what grows is measured`, async () => {
    resetRowTurns();
    const peers = await threePeers(open);
    const [a, b, c] = [peers[0]!, peers[1]!, peers[2]!];
    const rng = makeRng(SEED);
    const samples: Sample[] = [await sample(a, 0)];
    const bundleMs: number[] = [], bundleBytes: number[] = [];
    const each = Math.round(OPS / ROUNDS / peers.length);
    for (let round = 1; round <= ROUNDS; round++) {
      for (const p of peers) await writeFor(p, rng, each, { weights: WEIGHTS, hot: true });
      // timed: what one round's writes cost to send, from the node that relays
      await exchange(b, a); await exchange(c, a);
      for (const to of [b, c]) {
        const [bundle, ms] = await timed(() => bundleFor(a, to));
        bundleMs.push(ms);
        bundleBytes.push(JSON.stringify(bundle).length);
        await take(to, bundle);
      }
      samples.push(await sample(a, round * each * peers.length));
    }

    // a new device joins what there is now; the browser edition opens a database of this size
    const world = { ws: a.ws, owner: a.owner };
    const [cap, snapshotMs] = await timed(() => capture(a.node, world, 1_000_000));
    const snapshotBytes = JSON.stringify([cap.pages, cap.history]).length;
    const joined = await openNode("d");
    open.push(joined);
    // A join that fails does not fail the run: it is written into the report and join_ms is left out, so bench:check reports that one metric as missing
    // (FAIL) and still compares every other budget. Throwing here would stop `npm run bench` before bench-results.json is written and skip the comparison.
    let joinFailed: unknown = null;
    const [, joinMs] = await timed(() => fillFrom(joined, world, cap).catch((error: unknown) => { joinFailed = error; }));
    const dump = await a.node!.lite.dumpDataDir("none");
    const [database, bootMs] = await timed(async () => {
      const db = await openPglite({ dataDir: "memory://", loadDataDir: async () => dump });
      await db.query("SELECT count(*) FROM content_nodes");
      return db;
    });
    await database.close();

    // Whether the nodes agree after settling is written into the report and does not fail the run: correctness is what the other random tests judge, and a
    // difference here must not leave the sizes unread week after week. A difference is a finding all the same (open an issue with the report).
    const differences: string[] = [];
    const agrees = async (what: string, fn: () => Promise<unknown>) => { try { await fn(); } catch (error) { differences.push(`${what}: ${(error as Error).message.slice(0, 600)}`); } };
    await agrees("settling", () => settleOver(peers, [[b, a], [c, a], [a, b], [a, c]], { judgeRounds: false }));
    await agrees("A and B", () => expectSame(a, b, "A and B"));
    await agrees("A and C", () => expectSame(a, c, "A and C"));

    const last = samples.at(-1)!, half = samples[Math.floor(samples.length / 2)]!;
    const per1k = (key: string) => Math.round(((last[key]! - half[key]!) / (last.ops - half.ops)) * 1000);
    const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)]!;
    const rows = (value: number) => ({ unit: "rows", value }), bytes = (value: number) => ({ unit: "bytes", value }), ms = (value: number) => ({ unit: "ms", value: Math.round(value) });
    const measured: Record<string, { unit: string; value: number }> = {
      sync_stamps: rows(last.sync_stamps!), sync_stamps_per_1k_writes: rows(per1k("sync_stamps")),
      sync_stamp_heads: rows(last.sync_stamp_heads!),
      tombstones: rows(last.tombstones!), tombstones_per_1k_writes: rows(per1k("tombstones")),
      saw_sources: rows(last.saw_sources!), seen_entries: rows(last.seen_entries!),
      stamp_bytes: bytes(last.stamp_bytes!),
      history_bytes: bytes(last.history_bytes!), versions: rows(last.versions!), anchors: rows(last.anchors!),
      round_bundle_ms: ms(median(bundleMs)), round_bundle_bytes: bytes(median(bundleBytes)),
      snapshot_bytes: bytes(snapshotBytes), snapshot_ms: ms(snapshotMs), ...(joinFailed ? {} : { join_ms: ms(joinMs) }), pglite_boot_ms: ms(bootMs),
    };
    const metrics = Object.fromEntries(Object.entries(measured).map(([name, m]) => [`longrun.${name}`, { unit: m.unit, median: m.value, p95: m.value, min: m.value, max: m.value, runs: [m.value] }]));
    const columns = Object.keys(samples[0]!);
    const report = [
      `## Long mode: seed ${SEED}, ${last.ops} writes on three nodes, ${last.notes} notes`,
      "", `| ${columns.join(" | ")} |`, `|${columns.map(() => "---").join("|")}|`, ...samples.map((s) => `| ${columns.map((k) => s[k]).join(" | ")} |`),
      "", "| metric | value |", "|---|---|", ...Object.entries(measured).map(([name, m]) => `| ${name} | ${m.value} ${m.unit} |`), "",
      differences.length ? `**The three nodes differ after settling** (a finding):\n\n${differences.map((d) => `- ${d}`).join("\n")}` : "The three nodes agree after settling.", "",
      ...(joinFailed ? [`**A new device could not join** the workspace the run left, so join_ms is missing: ${String((joinFailed as Error).message ?? joinFailed).slice(0, 600)}`, ""] : []),
    ].join("\n");
    const out = resolve(fileURLToPath(import.meta.url), "../../../../../.bench");
    mkdirSync(out, { recursive: true });
    writeFileSync(resolve(out, "longrun.json"), `${JSON.stringify({ part: "longrun", metrics }, null, 2)}\n`);
    writeFileSync(resolve(out, "longrun.md"), report);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
    console.log(report);
    expect(last.notes).toBeGreaterThan(samples[0]!.notes!);
  }, 3_600_000);
});
