// A change bundle carries a note's versions (history-replication proposal §3.2–§3.4, batch 4; spine/historyLayer.ts readBundleHistory / writeBundleHistory,
// spine/stampedBundle.ts, spine/stampedImport.ts applyChangeBundle / applyHistoryChunks): the proofs of the batch table, row 4.
//   * two nodes, two orders of arrival: the same version set;
//   * a whole bundle taken again (and a full resend) stores nothing;
//   * §3.3: a node whose history is not complete relays rows, never history numbers: the node it relays to does not lose versions;
//   * a version whose content has not arrived (a drawing's chunks, fetched by hash) holds the history number below it;
//   * §2.5's counterexample: a version that travels from two positions keeps both, so a range of either brings it;
//   * a node that joined before this batch starts its history numbers at 0 (not at its rows' numbers);
//   * a join from the centre whose history part stopped half way gets the rest by bundle once handed to them (services/peerJoin.ts joinHub), never stays arriving;
//     handed over before any page came, the browser version keeps the text history only;
//   * a property: any order of exchanges with re-sends, then settling: every node holds the union;
//   * every check of what is received refuses on its own, the database unchanged;
//   * THE EDITS (Eg-walker step 1 batch 3): a text version carries how it was made; every node ends with the same edits, a bad replay discards only the edit.
// The cut with two connections is bundleHistoryCut.integration.test.ts.
import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as mutation from "../spine/mutate.js";
import { NODE_MARKDOWN_MAX } from "@onden/markdown";
import { q, withTransaction } from "../db.js";
import { INK_CHUNK_THRESHOLD } from "../services/inkChunks.js";
import { historyChunksWanted as wantedHistoryChunks, readChangeBundle, readHistoryChunks, takeHistoryChunks as applyHistoryChunks } from "../services/stampedBundle.js";
import { HISTORY_LABEL, type HistoryItem } from "../spine/historyLayer.js";
import { SYNC_DATA_SHAPE_VERSION } from "../spine/syncDataShape.js";
type WireVersion = Extract<HistoryItem, { kind: "version" }>["version"];
import { bundleOf, readHave, type Have } from "../spine/stampedBundle.js";
import { applyChangeBundle } from "../spine/stampedImport.js";
import { applyBodyEditOps, type BodyEditOp } from "../spine/bodyEditOps.js";
import { applyJoinPage, databaseJoinReadiness, historyByBundles, joinProgress } from "../services/stampedJoin.js";
import { setEnvironment } from "../config.js";
import { snapshotSourceNode } from "../services/stampedSnapshot.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { ChangeBundle } from "../spine/snapshotSql.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { AcceptedTexts } from "./helpers/historyKeeps.js";
import { admit, bundleFor, markWorld, nodeIdOf, peerOf, resendAll, take, type Peer, settleOver, everyPair } from "./helpers/stampedBundleWorld.js";
import { buildSourceWorld, capture, captureHistory, fillFrom, fillHistoryFrom, openNode } from "./helpers/stampedWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? ""); // both engines: a node is a PGlite, or a database of the real server (helpers/distSim/postgresNodes.ts)
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

type World = Awaited<ReturnType<typeof buildSourceWorld>>;
/** A, the root of the workspace's history (its first node), and `joined` nodes that joined from A's snapshot with its history part (each holds A's versions up to its
 *  cut: markHistoryDone wrote the history number), every pair admitted, every module on. */
async function peers(joined: string[]): Promise<{ a: Peer; others: Peer[]; world: World }> {
  const na = await openNode("a");
  open.push(na);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  const cap = await capture(na, world);
  const others: Peer[] = [];
  for (const name of joined) {
    const node = await openNode(name.toLowerCase());
    open.push(node);
    await fillFrom(node, world, cap);
    others.push(peerOf(name, node, world));
  }
  const all = [a, ...others];
  for (const x of all) for (const y of all) if (x !== y) await admit(x, y);
  for (const p of all) await onNode(p.node, () => setModulesOn(p.ws, null));
  return { a, others, world };
}

/** A route call as `p`'s owner, on `p`'s node. */
const callOn = (p: Peer, method: string, path: string, body?: unknown) => onNode(p.node, () => p.call(method, path, body));

/** A note made by `p` and its text saved `saves` more times: each save is a version minted on `p`. */
async function noteWithSaves(p: Peer, title: string, saves: number, kept?: AcceptedTexts): Promise<string> {
  const id = randomUUID();
  const save = async (method: string, path: string, markdown: string, more: Record<string, unknown> = {}) => {
    await callOn(p, method, path, { ...more, markdown });
    kept?.accept(id, markdown, `${p.name} (${title})`);
  };
  await save("POST", "/api/nodes", `${title} 0`, { id, title, space_id: p.space });
  for (let i = 1; i <= saves; i++) await save("PATCH", `/api/nodes/${id}`, `${title} ${i}`);
  return id;
}

type Row = { note_id: string; unit: string; version_key: string; identity: string; positions: string[] };
/** Every version of the workspace on `p` with its identity fields (§2.5) and its positions, in a fixed order. */
const versionsOf = (p: Peer): Promise<Row[]> => onNode(p.node, async () => (await q<Row>(
  `SELECT v.note_id::text, v.unit, v.version_key,
          concat_ws('|', v.kind, v.title, v.content_hash, CASE WHEN v.version_key LIKE 'b:%' THEN NULL ELSE v.at END, v.clock_wall, v.clock_counter, v.ordinal, v.author_kind, v.author_id, v.restored_from, v.source_name) AS identity,
          COALESCE((SELECT array_agg(p.origin || ':' || p.seq ORDER BY p.origin, p.seq) FROM note_version_positions p
                     WHERE p.note_id = v.note_id AND p.unit = v.unit AND p.version_key = v.version_key), '{}') AS positions
     FROM note_versions v WHERE v.workspace_id = $1 ORDER BY v.note_id, v.unit COLLATE "C", v.version_key COLLATE "C"`, [p.ws])).rows);
const keysOf = async (p: Peer): Promise<string[]> => (await versionsOf(p)).map((v) => `${v.note_id}/${v.unit}/${v.version_key}`);
const identitiesOf = async (p: Peer): Promise<string[]> => (await versionsOf(p)).map((v) => `${v.note_id}/${v.unit}/${v.version_key}/${v.identity}`);
/** The history number `p` holds of `origin` (what it asks with). */
const historyHeld = async (p: Peer, origin: string): Promise<number> => (await onNode(p.node, () => readHave(p.ws)))[HISTORY_LABEL]?.[origin] ?? 0;

/** Every row a bundle's history writes on `p` and what it says it holds: "nothing stored" is these being EQUAL (not their counts). Blobs: those a version names (the
 *  text a received row derives is stored on a connection of its own before the bundle commits, services/blobs.ts, so a refused bundle can leave that blob: content
 *  by hash that nothing names, which the cleanup takes; no version names it). */
const everything = (p: Peer): Promise<string[]> => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT 'v ' || to_jsonb(v)::text AS r FROM note_versions v WHERE workspace_id = $1
   UNION ALL SELECT 'p ' || to_jsonb(x)::text FROM note_version_positions x WHERE workspace_id = $1
   UNION ALL SELECT 'w ' || to_jsonb(w)::text FROM note_versions_waiting w WHERE workspace_id = $1
   UNION ALL SELECT 'e ' || to_jsonb(e)::text FROM note_body_edits e WHERE workspace_id = $1
   UNION ALL SELECT 'b ' || hash || '/' || md5(content) FROM blobs WHERE hash IN (SELECT content_hash FROM note_versions WHERE workspace_id = $1)
   UNION ALL SELECT 'c ' || node_id || '/' || hash FROM ink_chunks WHERE workspace_id = $1
   UNION ALL SELECT 'm ' || node_id || '/' || hash FROM ink_manifests WHERE workspace_id = $1
   UNION ALL SELECT 'o ' || origin || ' ' || have::text FROM sync_origins WHERE workspace_id = $1
   ORDER BY 1`, [p.ws])).rows.map((r) => r.r));

/** Every edit of the workspace on `p` (note_body_edits), each as one text, in a fixed order: what two nodes compare. */
const editsOf = (p: Peer): Promise<string[]> => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT concat_ws('|', e.note_id, e.version_key, e.gen, array_to_string(e.parent_keys, ','), e.parent_by, e.source, e.lands, e.ops::text, e.moves::text) AS r
     FROM note_body_edits e WHERE e.workspace_id = $1 ORDER BY 1`, [p.ws])).rows.map((r) => r.r));
/** The edits on `p` that do NOT make their version's text from their parent's (each `exact` one must; a `merged` one must at least fit): empty on a sound node. */
const editsThatDoNotReplay = (p: Peer): Promise<string[]> => onNode(p.node, async () => (await q<{ k: string; lands: string; ops: BodyEditOp[]; parent: string | null; made: string }>(
  `SELECT e.note_id || '/' || e.version_key AS k, e.lands, e.ops,
          (SELECT b.content FROM note_versions pv JOIN blobs b ON b.hash = pv.content_hash WHERE pv.note_id = e.note_id AND pv.unit = 'body' AND pv.version_key = e.parent_keys[1]) AS parent,
          (SELECT b.content FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key) AS made
     FROM note_body_edits e WHERE e.workspace_id = $1`, [p.ws])).rows
  .filter((r) => { const out = r.parent === null ? null : applyBodyEditOps(r.parent, r.ops); return out === null || (r.lands === "exact" && out !== r.made); }).map((r) => r.k));

/** A test's seam throws it: the process died there. */
class Killed extends Error {}
const chunksWanted = (w: readonly unknown[]): number => w.length;
const codeOf = async (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: { code?: string }) => e.code ?? String(e));
const through = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const versionItems = (b: ChangeBundle) => b.history.flatMap((i) => (i.kind === "version" ? [i.version] : []));

describe.skipIf(!isTestDb)("a change bundle carries the earlier versions (history batch 4)", () => {
  it("a base missing from a rows-only join can also be stored as the text the new body replaces", async () => {
    const { a, world } = await peers([]);
    const id = await noteWithSaves(a, "Rows only", 0);
    const node = await openNode("b");
    open.push(node);
    await fillFrom(node, world, await capture(a.node, world), { rowsOnly: true });
    const b = peerOf("B", node, world);
    await admit(a, b);
    await admit(b, a);
    const base = "Rows only 0";
    await callOn(a, "PATCH", `/api/nodes/${id}`, { base_markdown: base, markdown: "New body" });
    const bundle = await bundleFor(a, b);
    const bases = bundle.history.filter(item => item.kind === "blob" && item.base && item.content === base);
    expect(bases).toHaveLength(1);
    const held = () => onNode(node, async () => (await q("SELECT 1 FROM blobs WHERE content = $1", [base])).rows.length);
    expect(await held()).toBe(0);
    // PostgreSQL uses a separate connection when recording the replaced text.
    // It must not wait for a base inserted by the receiving transaction.
    await take(b, bundle);
    expect(await held()).toBe(1);
    expect(await callOn(b, "GET", `/api/nodes/${id}`)).toMatchObject({ markdown: "New body" });
  }, 180_000);

  it("two nodes write, two receivers take their bundles in the two orders: the same version set, and it is the union", async () => {
    const { others: [b, c, d, e] } = await peers(["B", "C", "D", "E"]);
    await noteWithSaves(b!, "B note", 3);
    await noteWithSaves(c!, "C note", 2);
    // D takes B then C, E takes C then B (each bundle read for what its receiver holds at that moment)
    await take(d!, await bundleFor(b!, d!)); await take(d!, await bundleFor(c!, d!));
    await take(e!, await bundleFor(c!, e!)); await take(e!, await bundleFor(b!, e!));
    const union = [...new Set([...await identitiesOf(b!), ...await identitiesOf(c!)])].sort();
    expect((await identitiesOf(d!)).sort()).toEqual(union);
    expect((await identitiesOf(e!)).sort()).toEqual(union);
    // and the positions each version travels from are the same set on both
    expect(await versionsOf(d!)).toEqual(await versionsOf(e!));
    // a negative control of the comparison itself: one version less on D is seen
    await onNode(d!.node, () => q(`DELETE FROM note_versions WHERE workspace_id = $1 AND version_key = (SELECT max(version_key) FROM note_versions WHERE workspace_id = $1 AND version_key LIKE 's:%')`, [d!.ws]));
    expect((await identitiesOf(d!)).sort()).not.toEqual(union);
    await take(d!, through(await onNode(c!.node, () => readChangeBundle(c!.owner, c!.ws, {}, { realign: [], to: null, before: null })).then(bundleOf))); // a full resend brings it back
    await take(d!, through(await onNode(b!.node, () => readChangeBundle(b!.owner, b!.ws, {}, { realign: [], to: null, before: null })).then(bundleOf)));
    expect((await identitiesOf(d!)).sort()).toEqual(union);
  }, 240_000);

  it("a whole bundle taken again stores nothing, and so does a full resend", async () => {
    const { a, others: [b] } = await peers(["B"]);
    await noteWithSaves(a, "A note", 3);
    const bundle = await bundleFor(a, b!);
    expect(versionItems(bundle).length).toBeGreaterThanOrEqual(4);
    const first = await take(b!, bundle);
    expect(first.history.versions).toBeGreaterThanOrEqual(4);
    const after = await everything(b!);
    const again = await take(b!, through(bundle));
    expect(again.history).toEqual({ versions: 0, positions: 0, edits: 0, waiting: 0, skipped: 0, broken: 0 });
    expect(await everything(b!)).toEqual(after);
    const resent = await resendAll(a, b!);
    expect(resent.history).toEqual({ versions: 0, positions: 0, edits: 0, waiting: 0, skipped: 0, broken: 0 });
    expect(await everything(b!)).toEqual(after);
  }, 180_000);

  it("§3.3: C joined from A and its history is still arriving; what C relays to D moves D's rows on, never D's history number, so D still gets A's versions once C has them", async () => {
    const { a, others: [d], world } = await peers(["D"]);
    const aId = await nodeIdOf(a);
    const afterD = await historyHeld(d!, aId);
    // A saves after D joined: versions D does not have
    const late = await noteWithSaves(a, "late", 3);
    const lateKeys = (await keysOf(a)).filter((k) => k.startsWith(late));
    expect(lateKeys.length).toBe(4);
    // C joins from A now, its notes only: its history part is left arriving
    const nc = await openNode("c"); open.push(nc);
    const cap = await capture(a.node, world);
    await fillFrom(nc, world, cap, { rowsOnly: true });
    const c = peerOf("C", nc, world);
    await onNode(c.node, () => setModulesOn(c.ws, null));
    await admit(d!, c); await admit(c, d!);
    expect(await historyHeld(c, aId)).toBe(0); // arriving: C says it holds none of A's versions
    // C relays to D: D now holds A's rows up to C's cut of A, and its history number of A stays where it was
    const relayed = await bundleFor(c, d!);
    expect(relayed.upTo[HISTORY_LABEL]?.[aId] ?? 0).toBe(0);
    await take(d!, relayed);
    expect(await historyHeld(d!, aId)).toBe(afterD);
    expect((await keysOf(d!)).filter((k) => k.startsWith(late))).toEqual([]);
    // the negative control: had C's history number been its rows' number (one number for both), D would never ask for A's late versions again
    const rowsNumber = (await onNode(d!.node, () => readHave(d!.ws))).content_nodes![aId]!;
    expect(rowsNumber).toBeGreaterThan(afterD);
    const oneNumber = await onNode(c.node, () => readChangeBundle(c.owner, c.ws, { [HISTORY_LABEL]: { [aId]: rowsNumber } }, { realign: [], to: null, before: null }));
    expect(oneNumber.flatMap((p) => p.history).filter((i) => i.kind === "version" && i.version.noteId === late)).toEqual([]);
    // A is gone from here on. C's history part arrives (the same file), C now holds A's versions up to its cut, and the next relay brings them to D
    await fillHistoryFrom(c.node, world, cap.history!);
    expect(await historyHeld(c, aId)).toBe(cap.summary.cut);
    await take(d!, await bundleFor(c, d!));
    expect((await keysOf(d!)).filter((k) => k.startsWith(late)).sort()).toEqual(lateKeys.sort());
    expect(await historyHeld(d!, aId)).toBe(cap.summary.cut);
  }, 240_000);

  it("a join from the centre whose history part stopped half way: left arriving it takes no version from any bundle; handed to the bundles (joinHub) the next one brings every version it lacks", async () => {
    // the chaos run of 2026-12-15 (peerKillChaos, CHAOS_SEED=1315857100): a device killed right after its notes were in came back `join_history_arriving`, and
    // the next press told the centre and joined with the history part arriving for good (services/peerJoin.ts joinHub took no snapshot again, rightly)
    const { a, world } = await peers([]);
    const aId = await nodeIdOf(a);
    for (const n of [1, 2, 3]) await noteWithSaves(a, `A note ${n}`, 3);
    const cap = await capture(a.node, world, 1_000); // small pages, so the history part stops between two that bring versions
    expect(cap.history!.pages.length, "a history part of more than one page").toBeGreaterThan(1);
    const nc = await openNode("c"); open.push(nc);
    await fillFrom(nc, world, cap, { rowsOnly: true });
    const c = peerOf("C", nc, world);
    // the stream stopped in the history part, after the first page that brought a version and before the last
    const all = (await keysOf(a)).length;
    for (const page of cap.history!.pages) {
      if ((await keysOf(c)).length > 0) break;
      await onNode(nc, () => applyJoinPage(page));
    }
    expect((await keysOf(c)).length, "some versions arrived, not all").toBeGreaterThan(0);
    expect((await keysOf(c)).length).toBeLessThan(all);
    await onNode(c.node, () => setModulesOn(c.ws, null));
    await admit(a, c); await admit(c, a);
    const readiness = () => onNode(nc, () => databaseJoinReadiness()).then((r) => r.ready ? "ready" : r.code);
    expect(await readiness()).toBe("join_history_arriving");
    const arrived = await keysOf(c);
    // the negative control: arriving, a bundle of A stores no version (and the press after the restart takes no snapshot again: nothing else would ever bring them)
    await take(c, await bundleFor(a, c));
    expect(await keysOf(c)).toEqual(arrived);
    expect(await historyHeld(c, aId)).toBe(0);
    // handed to the bundles: once only, what arrived stays, and the next bundle brings the rest; then C holds A's version set exactly and may make a file
    expect(await onNode(nc, () => historyByBundles(world.ws))).toBe(true);
    expect(await onNode(nc, () => historyByBundles(world.ws))).toBe(false);
    expect(await readiness()).toBe("join_already_done");
    expect(await keysOf(c)).toEqual(arrived);
    await take(c, await bundleFor(a, c));
    expect(await versionsOf(c)).toEqual(await versionsOf(a));
    expect(await historyHeld(c, aId)).toBe(await historyHeld(a, aId));
    await onNode(nc, () => snapshotSourceNode(world.ws));
    // and nothing again: a whole bundle taken again stores nothing
    const after = await everything(c);
    expect((await take(c, await bundleFor(a, c))).history).toEqual({ versions: 0, positions: 0, edits: 0, waiting: 0, skipped: 0, broken: 0 });
    expect(await everything(c)).toEqual(after);
  }, 240_000);

  it("handed to the bundles before any page of the history part came: the browser version keeps the text history only (the drawings' size is not known), a server all of it", async () => {
    // review of #2771: the browser version runs joinHub too (a tab closed right after the notes were in); left `all`, the first exchange would store every
    // drawing's history in its memory, past BROWSER_INK_HISTORY_LIMIT_BYTES
    const { a, world } = await peers([]);
    const sketch = await noteWithSaves(a, "sketch", 0);
    for (const n of [1, 2]) await callOn(a, "PUT", `/api/nodes/${sketch}/attributes/ink_data`, { value: JSON.stringify({ v: 1, strokes: [{ id: `s${n}`, points: [[n, n], [n + 1, n + 2]] }] }) });
    await noteWithSaves(a, "text", 2);
    expect((await versionsOf(a)).some((v) => v.unit !== "body"), "the source holds a drawing's earlier versions").toBe(true);
    const cap = await capture(a.node, world, 12_000);
    const joinedAs = async (name: string, browser: boolean, pages: number) => {
      const node = await openNode(name); open.push(node);
      await fillFrom(node, world, cap, { rowsOnly: true });
      const p = peerOf(name.toUpperCase(), node, world);
      await onNode(node, () => setModulesOn(p.ws, null));
      await admit(a, p); await admit(p, a);
      setEnvironment({ ONDEN_BROWSER_APP: browser ? "1" : "" });
      try {
        for (const page of cap.history!.pages.slice(0, pages)) await onNode(node, () => applyJoinPage(page));
        expect(await onNode(node, () => historyByBundles(world.ws))).toBe(true);
        await take(p, await bundleFor(a, p));
      } finally { setEnvironment({ ONDEN_BROWSER_APP: "" }); }
      return { scope: (await onNode(node, () => joinProgress(world.ws)))!.historyScope, units: [...new Set((await versionsOf(p)).map((v) => v.unit))].sort() };
    };
    const browserNoPage = await joinedAs("browser-none", true, 0);
    expect(browserNoPage.scope).toBe("body");
    expect(browserNoPage.units).toEqual(["body"]);
    // a server keeps all of it; a browser whose first page came (under the threshold) keeps what that page decided
    expect(await joinedAs("server-none", false, 0)).toEqual({ scope: "all", units: [...new Set((await versionsOf(a)).map((v) => v.unit))].sort() });
    expect((await joinedAs("browser-page", true, 1)).scope).toBe("all");
  }, 300_000);

  it("a drawing's earlier value travels as its manifest, its chunks by hash: until they are here the version waits and the history number stays below it", async () => {
    const { a, others: [b, c] } = await peers(["B", "C"]);
    const aId = await nodeIdOf(a);
    const sketch = await noteWithSaves(a, "sketch", 0);
    const stroke = (i: number) => ({ id: `s${i}`, points: [[i, i], [i + 1, i + 2]] });
    const big = (n: number) => JSON.stringify({ v: 1, strokes: Array.from({ length: n }, (_, i) => stroke(i)) });
    const drawing = big(Math.ceil(INK_CHUNK_THRESHOLD / 20) + 40);
    await callOn(a, "PUT", `/api/nodes/${sketch}/attributes/ink_data`, { value: drawing });
    const inkVersion = (await versionsOf(a)).find((v) => v.note_id === sketch && v.unit === "ink_data")!;
    // drawn over: the big value is an EARLIER version now (the current one travels with the row and is never waited for)
    await callOn(a, "PUT", `/api/nodes/${sketch}/attributes/ink_data`, { value: JSON.stringify({ v: 1, strokes: [stroke(0)] }) });
    const seq = Number(inkVersion.version_key.split(":")[2]);
    const sizes = await onNode(a.node, async () => (await q<{ chunks: string; chunk_bytes: string; manifest_bytes: string; value_bytes: string }>(
      `SELECT count(*)::text AS chunks, sum(c.size_bytes)::text AS chunk_bytes, (SELECT length(m.chunks) FROM ink_manifests m WHERE m.node_id = $1)::text AS manifest_bytes,
              (SELECT size_bytes FROM ink_manifests m WHERE m.node_id = $1)::text AS value_bytes FROM ink_chunks c WHERE c.node_id = $1`, [sketch])).rows[0]!);
    const bundle = await bundleFor(a, b!);
    const historyBytes = Buffer.byteLength(JSON.stringify(bundle.history));
    // the measure the PR quotes: a drawing of ~10,000 strokes, its value, its chunks, its manifest, and what the bundle carries of it
    console.log(`[bundle history size] drawing value ${sizes.value_bytes} B in ${sizes.chunks} chunks (${sizes.chunk_bytes} B), manifest ${sizes.manifest_bytes} B; bundle history part ${historyBytes} B`);
    expect(bundle.history.some((i) => i.kind === "ink_chunk")).toBe(false);
    expect(bundle.history.some((i) => i.kind === "ink_manifest" && i.noteId === sketch)).toBe(true);
    expect(historyBytes).toBeLessThan(Number(sizes.chunk_bytes)); // the bundle does not carry the value
    const took = await take(b!, bundle);
    expect(took.history.waiting).toBe(1);
    // waiting: not a version yet, and the number of A stops below it on B, whatever the bundle said
    expect((await keysOf(b!)).some((k) => k.endsWith(inkVersion.version_key))).toBe(false);
    expect(bundle.upTo[HISTORY_LABEL]![aId]).toBeGreaterThanOrEqual(seq);
    expect(await historyHeld(b!, aId)).toBe(seq - 1);
    // what B relays to C does not move C past it either
    const relay = await bundleFor(b!, c!);
    expect(relay.holds[HISTORY_LABEL]![aId]).toBe(seq - 1);
    expect(versionItems(relay).some((v) => v.key === inkVersion.version_key)).toBe(false);
    await take(c!, relay);
    expect(await historyHeld(c!, aId)).toBeLessThan(seq);
    // B asks A for the chunks it lacks, by hash; a fetch cut off half way and asked again asks only for the rest
    const wanted = await onNode(b!.node, () => wantedHistoryChunks(b!.ws));
    expect(wanted.length).toBe(Number(sizes.chunks));
    const chunks = await onNode(a.node, () => readHistoryChunks(a.owner, a.ws, wanted, { before: null }));
    const half = await onNode(b!.node, () => applyHistoryChunks(b!.ws, through(chunks.slice(0, 1))));
    expect(half).toEqual({ stored: 1, unwanted: 0, promoted: 0, broken: 0 });
    expect(await historyHeld(b!, aId)).toBe(seq - 1);
    expect((await onNode(b!.node, () => wantedHistoryChunks(b!.ws))).length).toBe(wanted.length - 1);
    const rest = await onNode(b!.node, () => applyHistoryChunks(b!.ws, through(chunks)));
    expect(rest).toEqual({ stored: wanted.length - 1, unwanted: 1, promoted: 1, broken: 0 });
    expect((await keysOf(b!)).some((k) => k.endsWith(inkVersion.version_key))).toBe(true);
    expect(await historyHeld(b!, aId)).toBe(bundle.upTo[HISTORY_LABEL]![aId]);
    // the same chunks again store nothing
    expect(await onNode(b!.node, () => applyHistoryChunks(b!.ws, through(chunks)))).toEqual({ stored: 0, unwanted: wanted.length, promoted: 0, broken: 0 });
    // C now gets it from B (manifest, then the chunks from B)
    await take(c!, await bundleFor(b!, c!));
    const fromB = await onNode(b!.node, () => readHistoryChunks(b!.owner, b!.ws, wanted, { before: null }));
    await onNode(c!.node, async () => applyHistoryChunks(c!.ws, through(await onNode(c!.node, () => wantedHistoryChunks(c!.ws)).then(() => fromB))));
    expect((await keysOf(c!)).some((k) => k.endsWith(inkVersion.version_key))).toBe(true);
    expect(await historyHeld(c!, aId)).toBeGreaterThanOrEqual(seq);
  }, 240_000);

  it("§2.5: a version that travels from two positions keeps both, so the range of either brings it (the counterexample of one position)", async () => {
    const { a, others: [b, c, d] } = await peers(["B", "C", "D"]);
    const note = await noteWithSaves(a, "shared", 0);
    for (const p of [b!, c!, d!]) await take(p, await bundleFor(a, p));
    // the same `g:` version on B and on C, each with its own position: two copies of one database (pg_dump), each migrated with its own s0 (§2.5)
    const text = "an old save, recorded on two copies";
    const hash = createHash("sha256").update(text).digest("hex");
    const { legacyVersionKey } = await import("../spine/versionIdentity.js");
    const at = "2026-01-02T03:04:05.123456Z";
    const key = legacyVersionKey(note, "body", "updated", hash, "shared", at);
    const s0 = async (p: Peer) => onNode(p.node, () => withTransaction(() => withEventTransaction(p.ws, async () => {
      const own = await nodeIdOf(p);
      const n = Number((await q<{ n: string }>(`UPDATE sync_clock SET next_seq = next_seq + 1 WHERE workspace_id = $1 RETURNING (next_seq - 1)::text AS n`, [p.ws])).rows[0]!.n);
      await q(`INSERT INTO blobs (hash, content, size_bytes) VALUES ($1, $2, octet_length($2)) ON CONFLICT DO NOTHING`, [hash, text]);
      await q(`INSERT INTO note_versions (workspace_id, note_id, unit, version_key, kind, title, content_hash, at, ordinal, recorded_by, author_kind)
               VALUES ($1, $2, 'body', $3, 'updated', 'shared', $4, $5, 1, $6, 'person')`, [p.ws, note, key, hash, at, own]);
      await q(`INSERT INTO note_version_positions (workspace_id, note_id, unit, version_key, origin, seq) VALUES ($1, $2, 'body', $3, $4, $5)`, [p.ws, note, key, own, n]);
      return { origin: own, seq: n };
    })));
    const atB = await s0(b!), atC = await s0(c!);
    // A takes C's range (g with position C), then B's range: g again, with position B added. D the other way round.
    await take(a, await bundleFor(c!, a)); await take(a, await bundleFor(b!, a));
    await take(d!, await bundleFor(b!, d!)); await take(d!, await bundleFor(c!, d!));
    for (const p of [a, d!]) {
      expect((await versionsOf(p)).find((v) => v.version_key === key)!.positions.sort()).toEqual([`${atB.origin}:${atB.seq}`, `${atC.origin}:${atC.seq}`].sort());
    }
    // a receiver R that took B's range from someone else (past g) asks A only for C's range, and D only for B's range: each brings g
    // every row label as R holds them (none of the rows is new to it: a note new to a receiver brings all its versions), the history label as the case says
    const rowsHave = await onNode(a.node, () => readHave(a.ws));
    const onlyRange = (origin: string, other: string): Have => ({ ...rowsHave, [HISTORY_LABEL]: { ...rowsHave[HISTORY_LABEL], [other]: 1e9, [origin]: 0 } });
    const fromA = await onNode(a.node, () => readChangeBundle(a.owner, a.ws, onlyRange(atC.origin, atB.origin), { realign: [], to: null, before: null }));
    const fromD = await onNode(d!.node, () => readChangeBundle(d!.owner, d!.ws, onlyRange(atB.origin, atC.origin), { realign: [], to: null, before: null }));
    expect(fromA.flatMap((p) => p.history).some((i) => i.kind === "version" && i.version.key === key)).toBe(true);
    expect(fromD.flatMap((p) => p.history).some((i) => i.kind === "version" && i.version.key === key)).toBe(true);
    // the negative control: had A kept only the first position it received (C), asking A for B's range would not bring g, though A's number of B is past it
    await onNode(a.node, () => q(`DELETE FROM note_version_positions WHERE note_id = $1 AND version_key = $2 AND origin = $3`, [note, key, atB.origin]));
    const firstOnly = await onNode(a.node, () => readChangeBundle(a.owner, a.ws, onlyRange(atB.origin, atC.origin), { realign: [], to: null, before: null }));
    expect(firstOnly.flatMap((p) => p.history).some((i) => i.kind === "version" && i.version.key === key)).toBe(false);
    expect(await historyHeld(a, atB.origin)).toBeGreaterThanOrEqual(atB.seq);
    // put it back as it was (the ending compares every node)
    await onNode(a.node, () => q(`INSERT INTO note_version_positions (workspace_id, note_id, unit, version_key, origin, seq) VALUES ($1, $2, 'body', $3, $4, $5)`, [a.ws, note, key, atB.origin, atB.seq]));
  }, 240_000);

  it("a node that joined before this batch starts its history numbers at 0, not at its rows' numbers: the versions written since its join come in its next bundle", async () => {
    const { a, others: [b] } = await peers(["B"]);
    const aId = await nodeIdOf(a);
    const since = await noteWithSaves(a, "since", 2);
    const sinceKeys = (await keysOf(a)).filter((k) => k.startsWith(since)).sort();
    // what a bundle of data shape 11 did: the rows came, no version (the receiver held no history label)
    await take(b!, await bundleFor(a, b!));
    await onNode(b!.node, () => withTransaction(async () => {
      await q(`DELETE FROM note_versions WHERE workspace_id = $1 AND note_id = $2`, [b!.ws, since]);
      await q(`UPDATE sync_origins SET have = have - $2 WHERE workspace_id = $1`, [b!.ws, HISTORY_LABEL]);
    }));
    expect((await keysOf(b!)).filter((k) => k.startsWith(since))).toEqual([]);
    const have = await onNode(b!.node, () => readHave(b!.ws));
    expect(have[HISTORY_LABEL]![aId]).toBe(0);
    expect(have.content_nodes![aId]).toBeGreaterThan(0);
    // the negative control: a number copied from the rows' would never ask for them
    const copied = await onNode(a.node, () => readChangeBundle(a.owner, a.ws, { ...have, [HISTORY_LABEL]: { ...have[HISTORY_LABEL], [aId]: have.content_nodes![aId]! } }, { realign: [], to: null, before: null }));
    expect(copied.flatMap((p) => p.history).filter((i) => i.kind === "version" && i.version.noteId === since)).toEqual([]);
    await take(b!, await bundleFor(a, b!));
    expect((await keysOf(b!)).filter((k) => k.startsWith(since)).sort()).toEqual(sinceKeys);
  }, 180_000);

  it("one device deletes a note while another still writes it, then brings it back: both, and a device that joins afterwards, hold every text", async () => {
    const { a, others: [b], world } = await peers(["B"]);
    const kept = new AcceptedTexts();
    const id = await noteWithSaves(a, "both", 0, kept);
    await take(b!, await bundleFor(a, b!));
    await callOn(b!, "DELETE", `/api/nodes/${id}`);
    for (const markdown of ["written on A, which has not heard of the delete", "and once more"]) {
      await callOn(a, "PATCH", `/api/nodes/${id}`, { markdown });
      kept.accept(id, markdown, "A");
    }
    await take(b!, await bundleFor(a, b!)); await take(a, await bundleFor(b!, a));
    for (const p of [a, b!]) expect(await onNode(p.node, () => kept.unreadable()), p.name).toEqual([]);
    await callOn(b!, "POST", `/api/nodes/${id}/undelete`);
    await take(a, await bundleFor(b!, a));
    const nc = await openNode("c"); open.push(nc);
    await fillFrom(nc, world, await capture(a.node, world));
    for (const node of [a.node, b!.node, nc]) expect(await onNode(node, () => kept.unreadable())).toEqual([]);
  }, 240_000);

  it("property: any order of exchanges, with bundles taken again and full resends, then settling: every node holds the union of what every node minted", async () => {
    const seeds = process.env.PROPS_SEED ? [Number(process.env.PROPS_SEED)] : [11, 2026, 90210];
    for (const seed of seeds) {
      const rng = makeRng(seed);
      const { a, others } = await peers(["B", "C"]);
      const all = [a, ...others];
      const notes = new Map<Peer, string[]>(all.map((p) => [p, []]));
      const taken: { to: Peer; bundle: ChangeBundle }[] = [];
      const kept = new AcceptedTexts(); // every body any node answered "saved" to: history keeps every word
      for (let step = 0; step < 24; step++) {
        const p = rng.pick(all);
        const r = rng.next();
        if (r < 0.35) notes.get(p)!.push(await noteWithSaves(p, `${p.name} ${seed}/${step}`, rng.int(3), kept));
        else if (r < 0.55) {
          const mine = [...notes.values()].flat();
          if (mine.length) {
            const id = rng.pick(mine);
            const markdown = `${p.name} edit ${seed}/${step}`;
            // a note p does not hold yet (or holds deleted): refused, part of the run. Half the saves grew from an older text, so the node merges.
            const base = rng.chance(0.5) ? { base_markdown: `${p.name} older ${seed}/${step}` } : {};
            await callOn(p, "PATCH", `/api/nodes/${id}`, { markdown, ...base }).then(() => kept.accept(id, markdown, `${p.name} step ${step}`), () => undefined);
          }
        } else if (r < 0.85) {
          const q2 = rng.pick(all.filter((x) => x !== p));
          const bundle = await bundleFor(p, q2);
          await take(q2, bundle);
          taken.push({ to: q2, bundle });
        } else if (taken.length) {
          const again = rng.pick(taken); // a bundle that arrives a second time, late
          await take(again.to, through(again.bundle)).catch((e: { code?: string }) => { if (e.code !== "bundle_gap" && e.code !== "bundle_sender_restored") throw e; });
        } else await resendAll(rng.pick(all.filter((x) => x !== p)), p); // never to itself: a node refuses its own bundle
      }
      // what each node minted itself (recorded_by = its own id), before anything settles
      const minted = new Set<string>();
      for (const p of all) {
        const own = await nodeIdOf(p);
        for (const v of await onNode(p.node, async () => (await q<{ k: string }>(`SELECT note_id || '/' || unit || '/' || version_key AS k FROM note_versions WHERE workspace_id = $1 AND recorded_by = $2`, [p.ws, own])).rows)) minted.add(v.k);
      }
      await settleOver(everyPair(all));
      const sets = await Promise.all(all.map(identitiesOf));
      for (const s of sets) expect(s, `seed ${seed}`).toEqual(sets[0]);
      for (const p of all) expect(await onNode(p.node, () => kept.unreadable()), `seed ${seed}: history on ${p.name}`).toEqual([]);
      const keys = new Set(await keysOf(a));
      expect([...minted].filter((k) => !keys.has(k)), `seed ${seed}: a version some node minted is missing`).toEqual([]);
      // THE EDITS: the same on every node (they came inside their versions, in whatever order), and each replays on every node
      const edits = await Promise.all(all.map(editsOf));
      for (const e of edits) expect(e, `seed ${seed}: the edits`).toEqual(edits[0]);
      for (const p of all) expect(await editsThatDoNotReplay(p), `seed ${seed}: edits on ${p.name} that do not replay`).toEqual([]);
      for (const n of open.splice(0)) await n.close().catch(() => undefined);
    }
  }, 900_000);
});

describe.skipIf(!isTestDb)("a text version carries how it was made (THE EDITS; Eg-walker step 1 batch 3)", () => {
  it("two writers, two receivers in the two orders: each holds the edits of both, the same rows the writers recorded, and every one replays there", async () => {
    const { others: [b, c, d, e] } = await peers(["B", "C", "D", "E"]);
    const joinedWith = (await editsOf(b!)).length; // what the world's own saves made on A, which B and C joined with
    expect(await editsOf(d!)).toEqual(await editsOf(b!));
    await noteWithSaves(b!, "B edited", 3);
    await noteWithSaves(c!, "C edited", 2);
    const minted = [...new Set([...await editsOf(b!), ...await editsOf(c!)])].sort();
    expect(minted).toHaveLength(joinedWith + 5); // one per save after each note's first version
    await take(d!, await bundleFor(b!, d!)); await take(d!, await bundleFor(c!, d!));
    await take(e!, await bundleFor(c!, e!)); await take(e!, await bundleFor(b!, e!));
    expect(await editsOf(d!)).toEqual(minted);
    expect(await editsOf(e!)).toEqual(minted);
    expect(await editsThatDoNotReplay(d!)).toEqual([]);
    // taken again, and a full resend: nothing written
    const held = await everything(d!);
    await take(d!, through(await bundleFor(b!, d!)));
    await resendAll(b!, d!);
    expect((await everything(d!)).filter((r) => !r.startsWith("o "))).toEqual(held.filter((r) => !r.startsWith("o ")));
    // a negative control of the comparison: one edit less on D is seen, and a full resend brings it back (a version held without its edit gains it)
    await onNode(d!.node, () => q(`DELETE FROM note_body_edits WHERE workspace_id = $1 AND version_key = (SELECT max(version_key) FROM note_body_edits WHERE workspace_id = $1)`, [d!.ws]));
    expect(await editsOf(d!)).not.toEqual(minted);
    await take(d!, through(await onNode(b!.node, () => readChangeBundle(b!.owner, b!.ws, {}, { realign: [], to: null, before: null })).then(bundleOf)));
    await take(d!, through(await onNode(c!.node, () => readChangeBundle(c!.owner, c!.ws, {}, { realign: [], to: null, before: null })).then(bundleOf)));
    expect(await editsOf(d!)).toEqual(minted);
  }, 300_000);

  it("an edit's move records travel with it; a record not of the format is refused, and so is a bundle of the data shape before them", async () => {
    const { a, others: [b] } = await peers(["B"]);
    const base = "alpha\n\nbravo";
    const id = await noteWithSaves(a, "Moves", 0);
    await callOn(a, "PATCH", `/api/nodes/${id}`, { markdown: base, base_markdown: "Moves 0" });
    const moved = { from: 7, len: 5, at: 0, kind: "block", movedAt: 1000 };
    await callOn(a, "PATCH", `/api/nodes/${id}`, { markdown: "bravo\n\nalpha", base_markdown: base, body_change: { changes: null, moves: [moved] } });
    const bundle = await bundleFor(a, b!);
    const carrying = (x: ChangeBundle) => versionItems(x).filter((v) => v.edit?.moves);
    expect(carrying(bundle).map((v) => v.edit!.moves)).toEqual([[moved]]);
    expect(await codeOf(take(b!, { ...bundle, dataShape: SYNC_DATA_SHAPE_VERSION - 1 }))).toBe("bundle_data_shape");
    const spoiled = through(bundle);
    Object.assign(carrying(spoiled)[0]!.edit!.moves![0]!, { note: "x" });
    expect(await codeOf(take(b!, spoiled))).toBe("bundle_history_shape");
    await take(b!, bundle);
    expect(await editsOf(b!)).toEqual(await editsOf(a));
    expect((await editsOf(b!)).some((e) => e.includes('"movedAt": 1000'))).toBe(true);
    await take(b!, bundle); // again: the same records are no clash
    expect(await editsOf(b!)).toEqual(await editsOf(a));
  }, 240_000);

  it("a snapshot's history part carries them: a node that joins holds the edits its source held", async () => {
    const na = await openNode("a");
    open.push(na);
    const world = await buildSourceWorld(na);
    const a = peerOf("A", na, world);
    await markWorld(a);
    await onNode(a.node, () => setModulesOn(a.ws, null));
    await noteWithSaves(a, "before the join", 3);
    const atSource = await editsOf(a);
    expect(atSource.length).toBeGreaterThanOrEqual(3);
    const nb = await openNode("b");
    open.push(nb);
    const cap = await capture(na, world);
    await fillFrom(nb, world, cap);
    const b = peerOf("B", nb, world);
    expect(await editsOf(b)).toEqual(atSource);
    expect(await editsThatDoNotReplay(b)).toEqual([]);
    // A bad edit does not cost the joining node the version itself.
    const nc = await openNode("c");
    open.push(nc);
    const tampered = { ...cap, history: { ...cap.history!, pages: cap.history!.pages.map((p) => ({ ...p, items: p.items.map((i) => (i.kind === "version" && i.version.edit
      ? { kind: "version" as const, version: { ...i.version, edit: { ...i.version.edit, ops: [[0, 0, "not what was written "]] as BodyEditOp[] } } } : i)) })) } };
    await fillFrom(nc, world, tampered);
    const c = peerOf("C", nc, world);
    expect(await identitiesOf(c)).toEqual(await identitiesOf(a));
    expect(await editsOf(c)).toEqual([]);
    const repaired = await resendAll(a, c);
    expect(repaired.history.edits).toBe(atSource.length);
    expect(await editsOf(c)).toEqual(atSource);
    expect((await resendAll(a, c)).history.edits).toBe(0);
  }, 300_000);

  it("malformed edits refuse the bundle; bad replays leave versions and other edits intact", async () => {
    const { a, others: [b] } = await peers(["B"]);
    const note = await noteWithSaves(a, "checked edit", 2);
    const good = await bundleFor(a, b!);
    const versions = versionItems(good).filter((v) => v.noteId === note);
    const version = versions.find((v) => v.edit !== undefined)!;
    const created = versions.find((v) => v.kind === "created")!;
    expect(version.edit).toMatchObject({ by: "hash", source: "derived", lands: "exact" });
    expect(created.edit).toBeUndefined(); // a note's first version holds its whole text: no edit
    type Edit = NonNullable<WireVersion["edit"]>;
    const withEdit = (key: string, edit: unknown): ChangeBundle => ({ ...through(good), history: good.history.map((i) => (i.kind === "version" && i.version.key === key ? { kind: "version", version: { ...i.version, edit: edit as Edit } } : i)) });
    const edit = version.edit!;
    const cases: [string, string, ChangeBundle][] = [
      ["an edit with a field the format does not have", "bundle_history_shape", withEdit(version.key, { ...edit, note: "x" })],
      ["an edit that is null", "bundle_history_shape", withEdit(version.key, null)],
      ["an edit made on two versions", "bundle_history_shape", withEdit(version.key, { ...edit, parents: [edit.parents[0], created.key] })],
      ["an edit made on its own version", "bundle_history_shape", withEdit(version.key, { ...edit, parents: [version.key] })],
      ["an edit made on something that is no key", "bundle_history_shape", withEdit(version.key, { ...edit, parents: ["the one before"] })],
      ["a way of finding the parent that is none", "bundle_history_shape", withEdit(version.key, { ...edit, by: "guess" })],
      ["a source that is none", "bundle_history_shape", withEdit(version.key, { ...edit, source: "pasted" })],
      ["a landing that is none", "bundle_history_shape", withEdit(version.key, { ...edit, lands: "nearly" })],
      ["ops out of order", "bundle_history_shape", withEdit(version.key, { ...edit, ops: [[5, 1, "x"], [2, 1, "y"]] })],
      ["an op that inserts half a character", "bundle_history_shape", withEdit(version.key, { ...edit, ops: [[0, 0, "\ud83d"]] })],
      ["an op that does nothing", "bundle_history_shape", withEdit(version.key, { ...edit, ops: [[0, 0, ""]] })],
      ["an edit on a version that was not written over another (the note's first)", "bundle_history_shape", withEdit(created.key, edit)],
    ];
    const before = await everything(b!);
    for (const [what, code, bad] of cases) {
      expect(await codeOf(onNode(b!.node, () => applyChangeBundle(b!.ws, bad))), what).toBe(code);
      expect(await everything(b!), what).toEqual(before);
    }
    // Both a range error and a wrong exact result lose only the offending edit, including on resend.
    for (const ops of [[[100_000, 1, "x"]], [[0, 0, "not what was written "]]]) {
      await take(b!, withEdit(version.key, { ...edit, ops }));
      expect(await identitiesOf(b!)).toEqual(await identitiesOf(a));
      expect(await editsOf(b!)).toHaveLength((await editsOf(a)).length - 1);
      expect(await editsThatDoNotReplay(b!)).toEqual([]);
    }
    // a held version again with another edit: B holds it first
    await take(b!, good);
    expect(await editsOf(b!)).toEqual(await editsOf(a));
    await take(b!, withEdit(version.key, { ...edit, ops: [[0, 0, "wrong"]] }));
    expect(await editsOf(b!)).toEqual(await editsOf(a));
    const held = await everything(b!);
    expect(await codeOf(onNode(b!.node, () => applyChangeBundle(b!.ws, withEdit(version.key, { ...edit, lands: "merged", ops: [[0, 0, "another edit "]] }))))).toBe("bundle_history_clash");
    expect(await everything(b!)).toEqual(held);
  }, 300_000);

  it("a forwarded bad edit cannot block the next bundle; a late parent removes only that edit", async () => {
    const { a, others: [b, c] } = await peers(["B", "C"]);
    const note = await noteWithSaves(a, "relay", 0);
    await take(c!, await bundleFor(a, c!)); // C has the parent, B will get it later
    await callOn(a, "PATCH", `/api/nodes/${note}`, { markdown: "relay 1" });
    const sent = through(await bundleFor(a, b!));
    const child = versionItems(sent).find((v) => v.noteId === note && v.edit)!;
    const parent = child.edit!.parents[0]!;
    child.edit!.ops = [[0, 0, "wrong"]];
    await take(b!, { ...sent, history: sent.history.filter((i) => i.kind !== "version" || i.version.key !== parent) });
    expect(await editsThatDoNotReplay(b!)).toEqual([`${note}/${child.key}`]);
    const forwarded = await bundleFor(b!, c!);
    expect(versionItems(forwarded).find((v) => v.key === child.key)?.edit).toEqual(child.edit);
    const before = await editsOf(c!);
    await take(c!, forwarded);
    expect(await editsOf(c!)).toEqual(before);
    expect(await keysOf(c!)).toContain(`${note}/body/${child.key}`);
    expect(versionItems(await bundleFor(b!, c!)).some((v) => v.key === child.key)).toBe(false);
    const later = await noteWithSaves(b!, "next bundle", 1);
    await take(c!, await bundleFor(b!, c!));
    expect((await keysOf(c!)).some((k) => k.startsWith(`${later}/body/`))).toBe(true);
    expect(await editsThatDoNotReplay(c!)).toEqual([]);
    const parentOnly = sent.history.filter((i) => i.kind !== "version" || i.version.key === parent);
    // Node transfers normally have no actor. Even if nested under a temporary session, cleanup must not remove the edit.
    const root = vi.spyOn(mutation, "currentCascadeActor").mockReturnValue({ ...b!.owner, type: "session" });
    try {
      await expect(take(b!, { ...sent, history: parentOnly })).rejects.toMatchObject({ reason: "session_irreversible" });
    } finally {
      root.mockRestore();
    }
    expect(await editsThatDoNotReplay(b!)).toEqual([`${note}/${child.key}`]);
    await take(b!, { ...sent, history: parentOnly });
    expect(await editsOf(b!)).toEqual(await editsOf(c!));
    await resendAll(a, b!);
    await resendAll(a, c!);
    expect(await editsOf(b!)).toEqual(await editsOf(c!));
    expect(await editsThatDoNotReplay(b!)).toEqual([]);
  }, 300_000);

  it("an edit whose parent's text is not on the receiver is stored as it came", async () => {
    const { a, others: [b] } = await peers(["B"]);
    const note = await noteWithSaves(a, "parent elsewhere", 2);
    const good = await bundleFor(a, b!);
    const version = versionItems(good).filter((v) => v.noteId === note && v.edit !== undefined).at(-1)!;
    const aId = await nodeIdOf(a);
    const elsewhere = `s:${aId}:1:1`; // a key of the format that is no version of this note
    const sent: ChangeBundle = { ...through(good), history: good.history.map((i) => (i.kind === "version" && i.version.key === version.key ? { kind: "version", version: { ...i.version, edit: { ...i.version.edit!, parents: [elsewhere] } } } : i)) };
    expect(await codeOf(onNode(b!.node, () => applyChangeBundle(b!.ws, sent)))).toBe("ok");
    const stored = (await onNode(b!.node, () => q<{ parent_keys: string[]; ops: BodyEditOp[] }>(`SELECT parent_keys, ops FROM note_body_edits WHERE note_id = $1 AND version_key = $2`, [note, version.key]))).rows;
    expect(stored).toEqual([{ parent_keys: [elsewhere], ops: version.edit!.ops }]);
    expect(await editsThatDoNotReplay(b!)).toEqual([`${note}/${version.key}`]); // and the reader's check sees it
    // the edit its writer recorded, sent to a node that holds another one for the version: two nodes disagree about one write, refused like a version's identity
    expect(await codeOf(onNode(b!.node, () => applyChangeBundle(b!.ws, through(good))))).toBe("bundle_history_clash");
    // without the edit it took in, the version takes the one its writer recorded (a version held without its edit gains it)
    await onNode(b!.node, () => q(`DELETE FROM note_body_edits WHERE note_id = $1 AND version_key = $2`, [note, version.key]));
    await resendAll(a, b!);
    expect(await editsOf(b!)).toEqual(await editsOf(a));
  }, 300_000);
});

describe.skipIf(!isTestDb)("what a receiver checks of a bundle's versions: each refuses the bundle on its own, and the database is unchanged", () => {
  it("each check", async () => {
    const { a, others: [b] } = await peers(["B"]);
    const aId = await nodeIdOf(a), bId = await nodeIdOf(b!);
    const note = await noteWithSaves(a, "checked", 2);
    const good = await bundleFor(a, b!);
    const version = versionItems(good).find((v) => v.noteId === note && v.kind === "updated")!;
    const blob = good.history.find((i): i is Extract<HistoryItem, { kind: "blob" }> => i.kind === "blob" && i.hash === version.contentHash)!;
    const withVersion = (change: Partial<WireVersion>): ChangeBundle => ({ ...through(good), history: good.history.map((i) => (i.kind === "version" && i.version.key === version.key ? { kind: "version", version: { ...i.version, ...change } } : i)) });
    const withItems = (history: HistoryItem[]): ChangeBundle => ({ ...through(good), history });
    const elsewhere = `# Salary review\n\nonly another workspace holds this ${randomUUID()}\n`;
    const elsewhereHash = createHash("sha256").update(elsewhere).digest("hex");
    const agent = await onNode(b!.node, async () => (await q<{ id: string }>(`SELECT id::text FROM actors WHERE workspace_id = $1 AND type <> 'human' LIMIT 1`, [b!.ws])).rows[0]?.id);
    expect(agent).toBeTruthy();
    const unknownNote = randomUUID();
    const s = version.key.split(":");
    const cases: [string, string, ChangeBundle][] = [
      ["a blob that is not what its hash says", "bundle_history_hash", withItems(good.history.map((i) => (i === blob ? { ...blob, content: `${blob.content}!` } : i)))],
      ["a manifest that is not a list of 32-byte hashes", "bundle_history_shape", withItems([...good.history, { kind: "ink_manifest", noteId: note, hash: "a".repeat(64), chunks: "abc" }])],
      ["a chunk in the bundle (chunks are fetched by hash)", "bundle_history_shape", withItems([{ kind: "ink_chunk", noteId: note, hash: createHash("sha256").update("c").digest("hex"), content: "c" }, ...good.history])],
      ["a version of a note this node never had", "bundle_history_unknown_note", withVersion({ noteId: unknownNote })],
      ["a time that is no time", "bundle_history_shape", withVersion({ at: "2026-02-31T00:00:00.000000Z" })],
      ["a clock far ahead", "stamp_clock_ahead", withVersion({ wall: Date.now() + 365 * 24 * 3600 * 1000 })],
      ["an author kind that is none", "bundle_history_shape", withVersion({ authorKind: "robot" })],
      ["a writer who is no person of this workspace", "bundle_history_shape", withVersion({ authorKind: "person", authorId: agent! })],
      ["a key that is not the key of what the version is", "bundle_history_shape", withVersion({ ordinal: version.ordinal + 1 })],
      ["a restored_from that is no key", "bundle_history_shape", withVersion({ restoredFrom: "not a key" })],
      ["a position beyond what the sender holds", "bundle_history_shape", withVersion({ positions: [[s[1]!, Number(s[2])], [aId, good.holds[HISTORY_LABEL]![aId]! + 5]] })],
      ["a position of an origin the sender does not hold", "bundle_history_shape", withVersion({ positions: [[s[1]!, Number(s[2])], [randomUUID(), 1]] })],
      ["a text version without its text", "bundle_history_shape", withItems(good.history.filter((i) => i !== blob))],
      // CONTENT CAME WITH IT (spine/historyLayer.ts): a version whose content is a text this node holds for someone else (blobs is one table for the server), sent
      // without the text: refused, not stored as this note's (it would be sent on as the note's version and base)
      ["a text version whose content is only another workspace's text here", "bundle_history_shape", withVersion({ contentHash: elsewhereHash })],
      ["a drawing version with neither its content nor its manifest", "bundle_history_shape", withVersion({ unit: "ink_data", title: null, contentHash: "b".repeat(64) })],
      ["a sender that says it holds versions of its own beyond its cut", "bundle_malformed", { ...through(good), holds: { ...good.holds, [HISTORY_LABEL]: { ...good.holds[HISTORY_LABEL], [aId]: good.cut + 1 } } }],
    ];
    await onNode(b!.node, () => q(`INSERT INTO blobs (hash, content, size_bytes) VALUES ($1, $2, $3) ON CONFLICT (hash) DO NOTHING`, [elsewhereHash, elsewhere, Buffer.byteLength(elsewhere)]));
    const before = await everything(b!);
    for (const [what, code, bad] of cases) {
      expect(await codeOf(onNode(b!.node, () => applyChangeBundle(b!.ws, bad))), what).toBe(code);
      expect(await everything(b!), what).toEqual(before);
    }
    // a held version again with another identity: B holds it first
    await take(b!, good);
    const held = await everything(b!);
    expect(await codeOf(onNode(b!.node, () => applyChangeBundle(b!.ws, withVersion({ title: "another title" }))))).toBe("bundle_history_clash");
    expect(await everything(b!)).toEqual(held);
    // a version of a note this node deleted for good: not refused, not stored
    await callOn(b!, "DELETE", `/api/nodes/${note}`);
    const preview = await callOn(b!, "GET", `/api/nodes/${note}/purge-preview`);
    await callOn(b!, "POST", `/api/nodes/${note}/purge`, { expected_ids: (preview.ids ?? preview.notes?.map((x: { id: string }) => x.id) ?? [note]) as string[] });
    expect((await onNode(b!.node, () => q(`SELECT 1 FROM content_nodes WHERE id = $1`, [note]))).rows).toEqual([]);
    {
      const report = await onNode(b!.node, () => applyChangeBundle(b!.ws, through(good)));
      expect(report.history.skipped).toBeGreaterThan(0);
      expect((await keysOf(b!)).some((k) => k.startsWith(note))).toBe(false);
    }
    // the chunks fetched by hash: one that is not what its hash says, and chunks that do not make the value their manifest names
    const note2 = await noteWithSaves(a, "second", 0);
    const sketch = await noteWithSaves(a, "sketch", 0);
    await callOn(a, "PUT", `/api/nodes/${sketch}/attributes/ink_data`, { value: JSON.stringify({ v: 1, strokes: Array.from({ length: Math.ceil(INK_CHUNK_THRESHOLD / 20) + 40 }, (_, i) => ({ id: `s${i}`, points: [[i, i]] })) }) });
    await callOn(a, "PUT", `/api/nodes/${sketch}/attributes/ink_data`, { value: JSON.stringify({ v: 1, strokes: [] }) }); // the big value is an earlier version now
    await take(b!, await bundleFor(a, b!));
    expect(chunksWanted(await onNode(b!.node, () => wantedHistoryChunks(b!.ws)))).toBeGreaterThan(1);
    const wanted = await onNode(b!.node, () => wantedHistoryChunks(b!.ws));
    const chunks = await onNode(a.node, () => readHistoryChunks(a.owner, a.ws, wanted, { before: null })) as Extract<HistoryItem, { kind: "ink_chunk" }>[];
    const waitingBefore = await everything(b!);
    expect(await codeOf(onNode(b!.node, () => applyHistoryChunks(b!.ws, [{ ...chunks[0]!, content: `${chunks[0]!.content}!` }])))).toBe("bundle_history_hash");
    expect(await everything(b!)).toEqual(waitingBefore);
    // a manifest that lies: the chunks are right, the value they make is not the one it names (B's waiting manifest swapped for one of two chunks in the other order).
    // It is marked broken, never thrown: the chunks can arrive by any way (a fetch, this node's own drawing, a received row's current value), and a throw would refuse
    // every later bundle of this node for ever
    const manifest = (await onNode(b!.node, () => q<{ c: string }>(`SELECT encode(chunks, 'hex') AS c FROM note_versions_waiting WHERE note_id = $1`, [sketch]))).rows[0]!.c;
    await onNode(b!.node, () => q(`UPDATE note_versions_waiting SET chunks = decode($2, 'hex') WHERE note_id = $1`, [sketch, `${manifest.slice(64, 128)}${manifest.slice(0, 64)}${manifest.slice(128)}`]));
    const fetched = await onNode(b!.node, () => applyHistoryChunks(b!.ws, through(chunks)));
    expect(fetched).toMatchObject({ promoted: 0, broken: 1 });
    expect((await onNode(b!.node, () => q<{ broken: boolean }>(`SELECT broken FROM note_versions_waiting WHERE note_id = $1`, [sketch]))).rows).toEqual([{ broken: true }]);
    expect(await onNode(b!.node, () => wantedHistoryChunks(b!.ws))).toEqual([]); // not asked for again
    // the next bundle is taken as usual, and the broken version holds no number back
    await callOn(a, "PATCH", `/api/nodes/${note2}`, { markdown: "after the broken manifest" });
    const next = await bundleFor(a, b!);
    expect(await codeOf(onNode(b!.node, () => applyChangeBundle(b!.ws, through(next))))).toBe("ok");
    expect(await historyHeld(b!, aId)).toBe(next.upTo[HISTORY_LABEL]![aId]);
    // a bundle that brings the manifest again (a full resend) tries again: the version is stored whole, the broken copy goes
    await resendAll(a, b!);
    expect((await onNode(b!.node, () => q(`SELECT 1 FROM note_versions_waiting WHERE note_id = $1`, [sketch]))).rows).toEqual([]);
    expect((await keysOf(b!)).filter((k) => k.startsWith(`${sketch}/ink_data/`)).length).toBeGreaterThan(0);
    void bId;
  }, 300_000);

  // An earlier text longer than a note may be is held by honest nodes (a merged view of two long heads, an editor's base_markdown, a note older than the bound) and
  // the database does not refuse it: a receiver takes it (docs/decisions/sync-trust-line.md, the first layer); MAX_HISTORY_VALUE_CHARS bounds it as any value.
  it("an earlier text longer than a note may be is taken, with its text", async () => {
    const { a, others: [b] } = await peers(["B"]);
    const note = await noteWithSaves(a, "long", 1);
    // A holds an earlier text longer than a note may be (as a note older than the bound has it): its version names it
    const longText = "x".repeat(NODE_MARKDOWN_MAX + 1);
    const longHash = createHash("sha256").update(longText).digest("hex");
    await onNode(a.node, async () => {
      await q(`INSERT INTO blobs (hash, content, size_bytes) VALUES ($1, $2, $3) ON CONFLICT (hash) DO NOTHING`, [longHash, longText, longText.length]);
      await q(`UPDATE note_versions SET content_hash = $2 WHERE note_id = $1 AND unit = 'body' AND kind = 'updated'`, [note, longHash]);
      // such a version was made before the edit log: it has no edit (the one this save recorded is of the text the row named before the line above)
      await q(`DELETE FROM note_body_edits WHERE note_id = $1`, [note]);
    });
    await take(b!, await bundleFor(a, b!));
    expect((await onNode(b!.node, () => q(`SELECT 1 FROM note_versions WHERE note_id = $1 AND content_hash = $2`, [note, longHash]))).rows.length).toBe(1);
  }, 240_000);

  // The forged version of the review, taken in segments: the version and the content are on different pages of an honest bundle, so the rule reads the content of
  // every page (the inbox header's `brought`); the forged one, whose content no page brings, refuses the bundle and nothing of it is stored.
  it.each(["in one piece", "in segments"] as const)("a version whose content is a text this node holds for someone else, sent without it, is refused (%s); an honest paged bundle is taken", async (how) => {
    const { receiveChangeBundle } = await import("../spine/stampedImport.js");
    const { a, others: [b] } = await peers(["B"]);
    for (let i = 0; i < 4; i++) await noteWithSaves(a, `paged ${i}`, 2);
    const note = await noteWithSaves(a, "shared", 2);
    const elsewhere = `# Salary review\n\nonly another workspace holds this ${randomUUID()}\n`;
    const elsewhereHash = createHash("sha256").update(elsewhere).digest("hex");
    await onNode(b!.node, () => q(`INSERT INTO blobs (hash, content, size_bytes) VALUES ($1, $2, $3) ON CONFLICT (hash) DO NOTHING`, [elsewhereHash, elsewhere, Buffer.byteLength(elsewhere)]));
    const have = await onNode(b!.node, () => readHave(b!.ws));
    const pages = through(await onNode(a.node, () => readChangeBundle(a.owner, a.ws, have, { pageBytes: 2_000, realign: [], to: null, before: null })));
    expect(pages.filter((p) => p.history.length > 0).length).toBeGreaterThan(1);
    const target = versionItems(bundleOf(pages)).find((v) => v.noteId === note && v.kind === "updated")!;
    const forged = pages.map((p) => ({ ...p, history: p.history.map((i) => (i.kind === "version" && i.version.key === target.key && i.version.noteId === note ? { kind: "version" as const, version: { ...i.version, contentHash: elsewhereHash } } : i)) }));
    const take = (ps: typeof pages) => (how === "in one piece"
      ? onNode(b!.node, () => applyChangeBundle(b!.ws, bundleOf(ps)))
      : onNode(b!.node, () => receiveChangeBundle(b!.ws, ps, { limits: { rows: 4, bytes: 4 * 1024 * 1024 } })));
    expect(await codeOf(take(forged))).toBe("bundle_history_shape");
    expect((await onNode(b!.node, () => q(`SELECT 1 FROM note_versions WHERE content_hash = $1`, [elsewhereHash]))).rows).toEqual([]);
    // the same bundle as sent (content and versions on different pages) is taken whole
    expect(await codeOf(take(pages))).toBe("ok");
    expect((await keysOf(b!)).filter((k) => k.startsWith(`${note}/body/`)).length).toBeGreaterThan(2);
  }, 240_000);
});

// A version belongs to the generation of its note it was made in (permanent-delete redesign §2.9, §5 the row of #2300): a note deleted for good, or made again under
// its id, never takes a version of an earlier generation (it would show as an earlier version of the new note, a text it never had).
describe.skipIf(!isTestDb)("a version of an earlier generation of its note is never stored", () => {
  /** B deletes `note` for good (in the trash first, then purged through the routes). */
  const purgeOn = async (p: Peer, note: string) => {
    await callOn(p, "DELETE", `/api/nodes/${note}`);
    const preview = await callOn(p, "GET", `/api/nodes/${note}/purge-preview`);
    await callOn(p, "POST", `/api/nodes/${note}/purge`, { expected_ids: (preview.ids ?? preview.notes?.map((x: { id: string }) => x.id) ?? [note]) as string[] });
  };

  it("dead: a version made on a node that had not heard of the delete is skipped on the node that deleted it", async () => {
    const { a, others: [b] } = await peers(["B"]);
    const note = await noteWithSaves(a, "doomed", 1);
    await take(b!, await bundleFor(a, b!));
    await purgeOn(b!, note);
    await callOn(a, "PATCH", `/api/nodes/${note}`, { markdown: "written before A heard of the delete" });
    const bundle = await bundleFor(a, b!);
    expect(versionItems(bundle).some((v) => v.noteId === note && v.gen === 1)).toBe(true);
    const report = await take(b!, bundle);
    expect(report.history.skipped).toBeGreaterThan(0);
    expect((await keysOf(b!)).filter((k) => k.startsWith(note))).toEqual([]);
  }, 180_000);

  it("back as a new generation: a version of the earlier one is skipped though the note lives again under its id; the generation is what keeps it out", async () => {
    const { a, others: [b] } = await peers(["B"]);
    const note = await noteWithSaves(a, "again", 1);
    await take(b!, await bundleFor(a, b!));
    await purgeOn(b!, note);
    // made again under the same id on B: its second generation, with a version of its own
    await callOn(b!, "POST", "/api/nodes", { id: note, title: "again, anew", markdown: "the new note", space_id: b!.space });
    const genHere = (await onNode(b!.node, () => q<{ g: number }>(`SELECT sync_note_gen($1, $2) AS g`, [b!.ws, note]))).rows[0]!.g;
    expect(genHere).toBe(2);
    const before = await keysOf(b!);
    // A has not heard of either: its next save of the note is of the first generation
    await callOn(a, "PATCH", `/api/nodes/${note}`, { markdown: "first generation, saved late" });
    const bundle = await bundleFor(a, b!);
    const old = versionItems(bundle).filter((v) => v.noteId === note);
    expect(old.length).toBeGreaterThan(0);
    expect(old.every((v) => v.gen === 1)).toBe(true);
    const report = await take(b!, bundle);
    expect(report.history.skipped).toBe(old.length);
    expect((await keysOf(b!)).filter((k) => k.startsWith(note))).toEqual(before.filter((k) => k.startsWith(note)));
    // a version that does not say its generation is refused whole: taken as the generation its note is in here, an earlier generation's version would be
    // stored as one of the new note
    const unmarked = { ...through(bundle), history: bundle.history.map((i) => (i.kind === "version" ? { kind: "version" as const, version: (({ gen: _gen, ...v }) => v as unknown as typeof i.version)(i.version) } : i)) };
    const keysBefore = await keysOf(b!);
    expect(await onNode(b!.node, () => applyChangeBundle(b!.ws, unmarked).then(() => "taken", (e: { code?: string }) => e.code))).toBe("bundle_history_shape");
    expect(await keysOf(b!)).toEqual(keysBefore);
  }, 180_000);
});

// A bundle taken in segments through the inbox (spine/stampedImport.ts receiveChangeBundle) carries its versions the same way: each page keeps them beside its rows, they
// are taken after every segment of rows, and what the node holds moves only once they are written (review of PR #2327, must-fix 1).
describe.skipIf(!isTestDb)("a bundle taken in segments carries its versions, and a process that dies half way goes on", () => {
  it("several pages of versions, killed after the first history row: the history number has not moved; resumed: every version is in and the number moves", async () => {
    const { receiveChangeBundle, resumeChangeBundles } = await import("../spine/stampedImport.js");
    const { a, others: [b] } = await peers(["B"]);
    const aId = await nodeIdOf(a);
    for (let i = 0; i < 6; i++) await noteWithSaves(a, `paged ${i}`, 2);
    const have = await onNode(b!.node, () => readHave(b!.ws));
    const pages = through(await onNode(a.node, () => readChangeBundle(a.owner, a.ws, have, { pageBytes: 2_000, realign: [], to: null, before: null })));
    expect(pages.filter((p) => p.history.length > 0).length).toBeGreaterThan(1); // the versions are on several pages, each with its own header list
    const bundle = bundleOf(pages);
    const expected = versionItems(bundle).map((v) => `${v.noteId}/${v.unit}/${v.key}`).sort();
    const heldBefore = await historyHeld(b!, aId);
    await onNode(b!.node, () => receiveChangeBundle(b!.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 }, afterHistory: async () => { throw new Killed("killed"); } }))
      .then(() => { throw new Error("the receive was not killed"); }, (e) => { if (!(e instanceof Killed)) throw e; });
    // one history row is in, the others wait in the inbox; the number has not moved past what B held before
    expect(await historyHeld(b!, aId)).toBe(heldBefore);
    // (the first history row may hold only content: content comes before the versions it names)
    expect((await keysOf(b!)).filter((k) => expected.includes(k)).length).toBeLessThan(expected.length);
    expect((await onNode(b!.node, () => q(`SELECT 1 FROM sync_inbox WHERE workspace_id = $1 AND kind = 'history'`, [b!.ws]))).rows.length).toBeGreaterThan(0);
    expect((await onNode(b!.node, () => resumeChangeBundles({ startup: true }))).map((r) => r.outcome)).toEqual(["taken"]);
    expect((await keysOf(b!)).filter((k) => expected.includes(k)).sort()).toEqual(expected);
    expect(await historyHeld(b!, aId)).toBe(bundle.upTo[HISTORY_LABEL]![aId]);
  }, 240_000);

  it("the versions taken in segments are the versions taken in one piece", async () => {
    const { receiveChangeBundle } = await import("../spine/stampedImport.js");
    const { a, others: [b, c] } = await peers(["B", "C"]);
    for (let i = 0; i < 4; i++) await noteWithSaves(a, `either ${i}`, 2);
    await take(b!, await bundleFor(a, b!));
    const have = await onNode(c!.node, () => readHave(c!.ws));
    const pages = through(await onNode(a.node, () => readChangeBundle(a.owner, a.ws, have, { pageBytes: 2_000, realign: [], to: null, before: null })));
    await onNode(c!.node, () => receiveChangeBundle(c!.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 } }));
    expect(await versionsOf(c!)).toEqual(await versionsOf(b!));
    expect(await historyHeld(c!, await nodeIdOf(a))).toBe(await historyHeld(b!, await nodeIdOf(a)));
    // and so are their edits (THE EDITS): a page of the inbox keeps each version whole, its edit with it
    expect((await editsOf(c!)).length).toBeGreaterThanOrEqual(4);
    expect(await editsOf(c!)).toEqual(await editsOf(b!));
    expect(await editsThatDoNotReplay(c!)).toEqual([]);
  }, 240_000);

  it("planned while the history part is still arriving, taken after it is done: the drawings' earlier versions are kept, as the history number says", async () => {
    const { receiveChangeBundle } = await import("../spine/stampedImport.js");
    const { historyTaken } = await import("../spine/stampedBundle.js");
    const { a, world } = await peers([]);
    const aId = await nodeIdOf(a);
    const sketch = await noteWithSaves(a, "sketch", 0);
    for (const n of [1, 2, 3]) await callOn(a, "PUT", `/api/nodes/${sketch}/attributes/ink_data`, { value: JSON.stringify({ v: 1, strokes: [{ id: `s${n}`, points: [[n, n], [n + 1, n + 2]] }] }) });
    await noteWithSaves(a, "text", 2);
    const inkOn = async (p: Peer) => (await keysOf(p)).filter((k) => k.includes("/ink_data/")).sort();
    expect((await inkOn(a)).length).toBeGreaterThan(0);
    const cap = await capture(a.node, world);
    const node = await openNode("b"); open.push(node);
    await fillFrom(node, world, cap, { rowsOnly: true });
    const b = peerOf("B", node, world);
    await onNode(node, () => setModulesOn(b.ws, null));
    await admit(a, b); await admit(b, a);
    expect(await onNode(node, () => withTransaction(() => historyTaken(b.ws)))).toBeNull(); // the history part is arriving: no version is taken yet
    const have = await onNode(node, () => readHave(b.ws));
    const pages = through(await onNode(a.node, () => readChangeBundle(a.owner, a.ws, have, { pageBytes: 2_000, realign: [], to: null, before: null })));
    const bundle = bundleOf(pages);
    // the history part is done (markHistoryDone: the whole history) once the plan is written, before its rows are taken
    const doneAfterPlanning = async (step: string) => {
      if (step.startsWith("history")) await q(`UPDATE sync_join SET history_state = 'done', history_scope = 'all' WHERE workspace_id = $1`, [b.ws]);
    };
    await onNode(node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 }, afterPlanStep: doneAfterPlanning }));
    expect(await historyHeld(b, aId)).toBe(bundle.upTo[HISTORY_LABEL]![aId]);
    expect(await inkOn(b)).toEqual(await inkOn(a));
    expect(await keysOf(b)).toEqual(await keysOf(a));
  }, 240_000);
});

// A node restored from a backup takes a new id (migration 213); what it minted under its former id it still holds, and sends (review of PR #2327, must-fix 4).
// The browser version over the drawings' threshold keeps the text history only (history_scope `body`): what it has taken and left out it does not ask for again
describe.skipIf(!isTestDb)("a device that keeps the text history only is not sent every version again", () => {
  /** A with a text note and a drawing, each with earlier versions; B (and `others`) joined with the notes only, B as the browser version keeps the text history only. */
  async function textOnlyWorld(others: string[] = []) {
    const { a, world } = await peers([]);
    const sketch = await noteWithSaves(a, "sketch", 0);
    for (const n of [1, 2, 3]) await callOn(a, "PUT", `/api/nodes/${sketch}/attributes/ink_data`, { value: JSON.stringify({ v: 1, strokes: [{ id: `s${n}`, points: [[n, n], [n + 1, n + 2]] }] }) });
    await noteWithSaves(a, "text", 3);
    const cap = await capture(a.node, world);
    const join = async (name: string) => {
      const node = await openNode(name.toLowerCase()); open.push(node);
      await fillFrom(node, world, cap, { rowsOnly: true });
      const p = peerOf(name, node, world);
      await onNode(node, () => setModulesOn(p.ws, null));
      return p;
    };
    const b = await join("B");
    setEnvironment({ ONDEN_BROWSER_APP: "1" });
    try { expect(await onNode(b.node, () => historyByBundles(world.ws))).toBe(true); } finally { setEnvironment({ ONDEN_BROWSER_APP: "" }); }
    expect((await onNode(b.node, () => joinProgress(world.ws)))!.historyScope).toBe("body");
    const rest: Peer[] = [];
    for (const name of others) {
      const p = await join(name);
      expect(await onNode(p.node, () => historyByBundles(world.ws))).toBe(true);
      rest.push(p);
    }
    const all = [a, b, ...rest];
    for (const x of all) for (const y of all) if (x !== y) await admit(x, y);
    return { a, b, others: rest, aId: await nodeIdOf(a) };
  }
  const sizeOfHistory = (b: ChangeBundle) => ({ items: b.history.length, bytes: Buffer.byteLength(JSON.stringify(b.history)) });
  const inkKeys = async (p: Peer) => (await keysOf(p)).filter((k) => k.includes("/ink_data/")).sort();
  const textKeys = async (p: Peer) => (await keysOf(p)).filter((k) => k.includes("/body/")).sort();

  it("the second exchange sends no version again (items and bytes), and new writes still come", async () => {
    const { a, b } = await textOnlyWorld();
    const first = await bundleFor(a, b);
    await take(b, first);
    expect(await textKeys(b)).toEqual(await textKeys(a));
    expect(await inkKeys(b)).toEqual([]);
    const second = await bundleFor(a, b);
    console.log(`[text-only exchange] first ${JSON.stringify(sizeOfHistory(first))}, second ${JSON.stringify(sizeOfHistory(second))}`);
    expect(sizeOfHistory(second)).toEqual({ items: 0, bytes: 2 });
    await take(b, second);
    await noteWithSaves(a, "later", 1);
    const third = await bundleFor(a, b);
    expect(versionItems(third).length).toBe(2);
    await take(b, third);
    expect(await textKeys(b)).toEqual(await textKeys(a));
  }, 240_000);

  it("after a join whose history part was the text history only, the first exchange is not sent them either", async () => {
    const { a, world } = await peers([]);
    const sketch = await noteWithSaves(a, "sketch", 0);
    for (const n of [1, 2]) await callOn(a, "PUT", `/api/nodes/${sketch}/attributes/ink_data`, { value: JSON.stringify({ v: 1, strokes: [{ id: `s${n}`, points: [[n, n], [n + 1, n + 2]] }] }) });
    await noteWithSaves(a, "text", 3);
    const cap = await capture(a.node, world);
    const node = await openNode("b"); open.push(node);
    await fillFrom(node, world, { ...cap, history: { ...cap.history!, pages: cap.history!.pages.map((p) => ({ ...p, textOnly: true })) } });
    const b = peerOf("B", node, world);
    await onNode(node, () => setModulesOn(b.ws, null));
    await admit(a, b); await admit(b, a);
    expect((await onNode(node, () => joinProgress(world.ws)))!.historyScope).toBe("body");
    expect((await bundleFor(a, b)).history).toEqual([]);
  }, 240_000);

  it("widened to the whole history, the next exchange brings what was left out", async () => {
    const { a, b } = await textOnlyWorld();
    await take(b, await bundleFor(a, b));
    await onNode(b.node, () => q(`UPDATE sync_join SET history_scope = 'all' WHERE workspace_id = $1`, [b.ws]));
    await take(b, await bundleFor(a, b));
    expect(await inkKeys(b)).toEqual(await inkKeys(a));
    expect(await textKeys(b)).toEqual(await textKeys(a));
    expect(versionItems(await bundleFor(a, b))).toEqual([]);
  }, 240_000);

  it("cut off half way, nothing counts as taken; resumed, it does", async () => {
    const { receiveChangeBundle, resumeChangeBundles } = await import("../spine/stampedImport.js");
    const { a, b, aId } = await textOnlyWorld();
    const have = await onNode(b.node, () => readHave(b.ws));
    const pages = through(await onNode(a.node, () => readChangeBundle(a.owner, a.ws, have, { pageBytes: 2_000, realign: [], to: null, before: null })));
    await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 }, afterHistory: async () => { throw new Killed("killed"); } }))
      .then(() => { throw new Error("the receive was not killed"); }, (e) => { if (!(e instanceof Killed)) throw e; });
    expect(await historyHeld(b, aId)).toBe(0);
    expect((await onNode(b.node, () => resumeChangeBundles({ startup: true }))).map((r) => r.outcome)).toEqual(["taken"]);
    expect(await textKeys(b)).toEqual(await textKeys(a));
    expect(versionItems(await bundleFor(a, b))).toEqual([]);
  }, 240_000);

  it("three devices: what the text-only one relays claims none of the drawings' history, so the third still gets it from the source", async () => {
    const { a, b, others: [c], aId } = await textOnlyWorld(["C"]);
    await take(b, await bundleFor(a, b));
    const relay = await bundleFor(b, c!);
    expect(relay.holds[HISTORY_LABEL]?.[aId] ?? 0).toBe(0);
    await take(c!, relay);
    expect(await historyHeld(c!, aId)).toBe(0);
    await take(c!, await bundleFor(a, c!));
    expect(await inkKeys(c!)).toEqual(await inkKeys(a));
    // and back to the text-only device: it takes nothing again, and refuses nothing
    await take(b, await bundleFor(c!, b));
    expect(versionItems(await bundleFor(a, b))).toEqual([]);
  }, 240_000);
});

describe.skipIf(!isTestDb)("the versions a restored node minted under its former id still travel", () => {
  it("after the renewal the former id is held in the history label up to its last number, and a node that lacked those versions gets them", async () => {
    const { a, others: [b] } = await peers(["B"]);
    const former = await nodeIdOf(a);
    const note = await noteWithSaves(a, "before the restore", 2);
    const minted = (await keysOf(a)).filter((k) => k.startsWith(note)).sort();
    const cut = Number((await onNode(a.node, () => q<{ n: string }>(`SELECT (next_seq - 1)::text AS n FROM sync_clock WHERE workspace_id = $1`, [a.ws]))).rows[0]!.n);
    await onNode(a.node, () => q(`SELECT * FROM sync_renew_node_id()`));
    expect(await nodeIdOf(a)).not.toBe(former);
    const row = (await onNode(a.node, () => q<{ have: Record<string, number> }>(`SELECT have FROM sync_origins WHERE workspace_id = $1 AND origin = $2 AND vouched_by = 'self-restore'`, [a.ws, former]))).rows[0]!;
    expect(row.have[HISTORY_LABEL]).toBe(cut);
    expect((await onNode(a.node, () => readHave(a.ws)))[HISTORY_LABEL]![former]).toBe(cut);
    // B never took those versions; a bundle from the renewed A brings them under the former id's positions
    await admit(b!, a); // the renewed A is a sender by its new id: the pairing step admits it
    await take(b!, await bundleFor(a, b!));
    expect((await keysOf(b!)).filter((k) => k.startsWith(note)).sort()).toEqual(minted);
    // the negative control: a former id without its history number (what the renewal wrote before migration 313) is held at 0 and sends none of them
    await onNode(a.node, () => q(`UPDATE sync_origins SET have = have - $3 WHERE workspace_id = $1 AND origin = $2`, [a.ws, former, HISTORY_LABEL]));
    const without = await onNode(a.node, () => readChangeBundle(a.owner, a.ws, { [HISTORY_LABEL]: { [former]: 0 } }, { realign: [], to: null, before: null }));
    expect(without.flatMap((p) => p.history).some((i) => i.kind === "version" && i.version.noteId === note)).toBe(false);
    await onNode(a.node, () => q(`UPDATE sync_origins SET have = have || jsonb_build_object($3::text, $4::bigint) WHERE workspace_id = $1 AND origin = $2`, [a.ws, former, HISTORY_LABEL, cut]));
  }, 180_000);
});
