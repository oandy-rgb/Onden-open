// Distributed sync step 2a, the shadow comparison: several COMPLETE backends, random activity through their real services, lossy
// network between them, then quiet. Every node's real tables must say what the engine derived, all nodes must agree, and what each
// person would be shipped by /api/sync's bootstrap must be the same on every node and be exactly what the engine says they can read.
// Seeds: the run's fresh seed (scripts/lib/testSeed.mjs, printed); the random runs take PROPS_SEED, PROPS_SEED+1, …, the star = mesh
// plan takes PROPS_SEED too, but it is on the known-class list (scripts/known-class-seeds-baseline.json): in a PR run it takes its listed
// seed, in the daily run (PROPS_ALL_FRESH=1) the run's. One seed alone: PROPS_ALL_FRESH=1 PROPS_SEED=<seed> DS_REAL_SEEDS=1 (the failure
// message prints the command).
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 300_000 });
import { randomUUID } from "node:crypto";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { q } from "../db.js";
import { createSharedSpace, setMember } from "../services/spaces.js";
import { createNote } from "../services/noteCreate.js";
import { createTag } from "../services/tagHierarchy.js";
import { buildBootstrap } from "../services/sync/index.js";
import type { ActorCtx } from "../types.js";
import { canRead } from "../distributedSync/materialize.js";
import { worldView } from "../distributedSync/bridge/index.js";
import { RealCluster } from "./helpers/distSim/realCluster.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { act, CONTENT_ACTIONS, uuidFrom, type Action, type Cast } from "./helpers/distSim/realWorkload.js";
import { PROPS_SEED, fixedCase, knownClassSeed } from "./helpers/propsConfig.js";

const enabled = process.env.ONDEN_DB_DRIVER === "pglite" && isTestDatabase();
const SEEDS = Number(process.env.DS_REAL_SEEDS ?? 3);
const STEPS = Number(process.env.DS_REAL_STEPS ?? 40);
const MESH_SEED = PROPS_SEED;
const PLAN_SEED = knownClassSeed("distributedSyncRealSim: star and mesh plan");
const replay = (seed: number) => `replay: PROPS_ALL_FRESH=1 PROPS_SEED=${seed} DS_REAL_SEEDS=1 DS_REAL_STEPS=${STEPS} ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test npm -w packages/backend exec vitest -- run src/test/distributedSyncRealSim.integration.test.ts`;
if (enabled) console.log(`[distributed sync, real backends] seeds ${MESH_SEED}..${MESH_SEED + SEEDS - 1}, star = mesh plan ${PLAN_SEED}`);

let cast: Cast;
async function seedWorld(): Promise<string> {
  const ws = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Sim',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  const person = async (name: string) => (await q<ActorCtx>("INSERT INTO actors(workspace_id,name,type) VALUES($1,$2,'human') RETURNING id,name,type", [ws, name])).rows[0]!;
  const alice = await person("alice"), bob = await person("bob"), carol = await person("carol");
  const space = (await createSharedSpace(alice, ws, "team")).id;
  await setMember(alice, ws, space, bob.id, "edit");
  await setMember(alice, ws, space, carol.id, "edit");
  const tags = [(await createTag({ actor: alice, workspaceId: ws, name: "red" })).id, (await createTag({ actor: alice, workspaceId: ws, name: "blue" })).id];
  for (let i = 0; i < 3; i++) await createNote({ actor: alice, workspaceId: ws, id: uuidFrom(`seed-${i}`), title: `seed ${i}`, markdown: "a\nb\nc", spaceId: space, event: { uiContext: "seed" } });
  cast = { workspaceId: ws, people: [alice, bob, carol], owner: alice, space, tags };
  return ws;
}

async function clientNodes(cluster: RealCluster, node: string, actor: ActorCtx) {
  return cluster.on(node, async () => {
    const boot = await buildBootstrap(actor, cast.workspaceId, { slimBodies: false });
    return (boot.nodes as Array<Record<string, unknown>>).filter((n) => n.node_type === "content")
      .map((n) => ({ id: n.id as string, title: n.title as string, markdown: n.markdown as string, parent: (n.parent_id ?? null) as string | null, tags: ((n.label_tag_ids ?? []) as string[]).slice().sort() }))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
  });
}

describe.skipIf(!enabled)("real backends under random activity", () => {
  let cluster: RealCluster | null = null;
  beforeAll(() => { process.env.ONDEN_DISTRIBUTED_SYNC = "1"; });
  afterEach(async () => { await cluster?.close(); cluster = null; });

  async function run(seed: number, topology: "mesh" | "star", actions: Action[], withMembers: boolean, steps = STEPS) {
    const rng = makeRng(seed);
    const ids = ["A", "B", "C"];
    cluster = await RealCluster.create(ids, seedWorld, { rng, faults: { drop: 0.1, duplicate: 0.1 } });
    const done: Record<string, number> = {};
    for (let step = 0; step < steps; step++) {
      const kind = withMembers && rng.chance(0.08) ? "member" : undefined;
      const did = await act(cluster, cast, rng.pick(ids), rng, step, kind ? [kind] : actions);
      done[did] = (done[did] ?? 0) + 1;
      if (rng.chance(0.3)) {
        const [a, b] = rng.pick(cluster.edges(topology));
        await cluster.gossip(a, b);
        for (let i = 0; i < rng.int(6) + 1; i++) await cluster.deliverOne();
      }
    }
    await cluster.quiesce(topology);
    return done;
  }

  for (let i = 0; i < SEEDS; i++) {
    const seed = MESH_SEED + i;
    it(`seed ${seed}: nodes converge, tables match the engine, /api/sync agrees (members change too)`, async () => {
      const done = await run(seed, "mesh", CONTENT_ACTIONS, true);
      const failures = await cluster!.checkConverged();
      if (failures.length && process.env.DS_DEBUG) {
        const fs = await import("node:fs");
        const id = /note ([0-9a-f-]{36})/.exec(failures[0]!)?.[1];
        const node = /\((?:tables|projection)\) (\w):/.exec(failures[0]!)?.[1] ?? "A";
        const ev = await cluster!.on(node, async () => (await q<{ id: string; event_type: string; actor_id: string; payload: unknown; tx_meta: unknown }>("SELECT id, event_type, actor_id, payload, tx_meta FROM domain_events WHERE target_id = $1 OR payload->>'parent_id' = $1 ORDER BY id", [id])).rows);
        const ops = (await cluster!.ops(node)).filter((o) => JSON.stringify(o.body).includes(id!));
        fs.writeFileSync(process.env.DS_DEBUG, JSON.stringify({ failures, ev, ops: ops.map((o) => [o.id, o.hlc, o.author.slice(0, 4), o.body]) }, null, 1));
      }
      expect(failures, `${replay(seed)}\n${JSON.stringify(done)}`).toEqual([]);
      const world = await cluster!.on("A", async () => cluster!.node("A").replica.node.world());
      for (const person of cast.people) {
        const [a, b, c] = [await clientNodes(cluster!, "A", person), await clientNodes(cluster!, "B", person), await clientNodes(cluster!, "C", person)];
        expect(b, `${person.name} B vs A; ${replay(seed)}`).toEqual(a);
        expect(c, `${person.name} C vs A; ${replay(seed)}`).toEqual(a);
        // In the trash = the note or a note above it is deleted (worldView, the same answer the tables are compared with): the engine's
        // own flag on a note is only its own delete, and a note under a deleted one is in the trash too.
        const expected = Object.entries(worldView(world).notes).filter(([, n]) => n.kind === "content" && !n.deleted && canRead(world, n.space, person.id)).map(([id]) => id).sort();
        expect(a.map((n) => n.id), `${person.name}: what /api/sync ships vs what the engine says is readable; ${replay(seed)}`).toEqual(expected);
      }
    });
  }

  // Found by a fresh seed (issue #2130, fixed): PROPS_SEED=1162341918, after 31 steps node B's tables held a live note the engine did not.
  // The steps: create 11, member 3, title 1, untag 2, body 5, trash 3, move 2, refused 3, restore 1.
  it("tables-live-engine-not: seed 1162341918, 31 steps: B's tables and the engine agree on every live note", async () => {
    await run(fixedCase(1162341918, "the run a fresh seed found for the issue, kept as a regression case"), "mesh", CONTENT_ACTIONS, true, 31);
    expect(await cluster!.checkConverged()).toEqual([]);
  });

  // Found by a fresh seed (issue #2142, fixed): PROPS_SEED=3187341, two more kinds at 40 steps (not shrunk).
  //   seed 3187342: "(tables) B: note …: deleted true vs false" (after a trash the tables and the engine disagreed);
  //   seed 3187341: "(projection) A: note.create Error: parent not found", "capture note.move: parent_deleted", "(projection) B: capture note.move: cycle".
  it("trash-tables-engine, projection-parent-not-found: seeds 3187342 and 3187341, 40 steps: tables, projection and engine agree", async () => {
    for (const seed of [3187342, 3187341]) {
      await run(fixedCase(seed, "the runs a fresh seed found for the issue, kept as regression cases"), "mesh", CONTENT_ACTIONS, true, 40);
      expect(await cluster!.checkConverged(), `seed ${seed}`).toEqual([]);
      await cluster!.close(); cluster = null;
    }
  });

  /** Rounds: every node acts alone for a few steps on what it holds, then everything is exchanged. The plan (who does what) comes from its
   *  own generator and every node holds the same state at the start of a round, so the two topologies run the very same plan. */
  async function runRounds(seed: number, topology: "mesh" | "star") {
    const plan = makeRng(seed);
    const ids = ["A", "B", "C"];
    cluster = await RealCluster.create(ids, seedWorld, { rng: makeRng(seed + 1000) });
    let serial = 0;
    for (let round = 0; round < Math.max(2, Math.floor(STEPS / 12)); round++) {
      for (const id of ids) for (let i = 0; i < 4; i++) await act(cluster, cast, id, plan, serial++, CONTENT_ACTIONS);
      await cluster.quiesce(topology);
    }
  }

  // Found by a fresh seed (issue #2142, fixed): with plan 3187341 the star run alone did not converge: "(tables) A: note …: tags [one tag] vs []".
  it("star-plan-tags: plan 3187341 in the star converges (a note's tags)", async () => {
    await runRounds(fixedCase(3187341, "the plan a fresh seed found for the issue, kept as a regression case"), "star");
    expect(await cluster!.checkConverged()).toEqual([]);
  });

  /** Runs plan `seed` in the star and in the mesh; both must converge and end in the same state (modulo the ids each run minted). */
  async function starMatchesMesh(seed: number) {
    const results: string[] = [];
    for (const topology of ["star", "mesh"] as const) {
      await runRounds(seed, topology);
      expect(await cluster!.checkConverged(), `${topology}; ${replay(seed)}`).toEqual([]);
      // The two runs minted their own workspace, space, people and tag ids: compare modulo those.
      const view = (await cluster!.views()).A!;
      let text = JSON.stringify({ team: view.spaces[cast.space], notes: view.notes });
      const names: Array<[string, string]> = [[cast.workspaceId, "WS"], [cast.space, "SPACE"], ...cast.people.map((p, i) => [p.id, `P${i}`] as [string, string]), ...cast.tags.map((t, i) => [t, `T${i}`] as [string, string])];
      for (const [id, name] of names) text = text.split(id).join(name);
      const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v;
      // A deleted note's text is not kept in step (it cannot be edited in the trash): compare only that it is deleted.
      // worldView sorts a note's tags by id; the two runs minted different tag ids, so sort again by the names given above.
      const parsed = JSON.parse(text) as { notes: Record<string, { deleted: boolean; title?: unknown; body?: unknown; parent?: unknown; tags?: string[] }> };
      for (const n of Object.values(parsed.notes)) {
        if (n.deleted) { delete n.title; delete n.body; delete n.parent; delete n.tags; }
        else if (n.tags) n.tags = [...n.tags].sort();
      }
      results.push(JSON.stringify(canon(parsed)));
      await cluster!.close(); cluster = null;
    }
    const [star, mesh] = results.map((r) => JSON.parse(r) as { notes: Record<string, unknown> });
    const differing = Object.keys({ ...star!.notes, ...mesh!.notes }).filter((id) => JSON.stringify(star!.notes[id]) !== JSON.stringify(mesh!.notes[id]))
      .map((id) => ({ id, star: star!.notes[id], mesh: mesh!.notes[id] }));
    expect(differing, replay(seed)).toEqual([]);
    expect(results[0], replay(seed)).toBe(results[1]);
  }

  it("star and mesh end in the same state for one plan (the server is not special)", () => starMatchesMesh(PLAN_SEED));

  // FINDING (issue #2252), found by a fresh seed (PROPS_SEED=1866761841): with that plan the star and the mesh both converge but end apart:
  // one note has another parent, and one note the mesh holds live is not in the star at all. Not shrunk (the plan is drawn round by round).
  // Turns red when the two topologies agree: then make it an `it` and drop the known-class entry.
  it.fails("FINDING star-mesh-parent-differs: plan 1866761841 ends with a note under another parent in the star than in the mesh", () =>
    starMatchesMesh(fixedCase(1866761841, "the plan a fresh seed found, kept as the finding's case")));
});
