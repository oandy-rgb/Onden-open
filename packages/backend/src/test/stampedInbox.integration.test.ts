// Taking a change bundle in segments (spine/stampedImport.ts receiveChangeBundle, spine/stampedInbox.ts; proposal own-node-transport-2026-11-22.md §2.10, batch 6).
// The properties of §2.10, on two databases that exchange as the other bundle tests do (no transport yet):
//   - the receiving process killed after ANY segment (or after the plan, or half way through the pages), the sender never heard from again: at the next start it
//     ends by itself in a state bit-identical to taking the bundle in one piece (rows, stamps, heads, slugs, derived spaces, what it holds, its clock, its structure log);
//   - a slug handed from one note to another across what would be two segments resolves as in one piece;
//   - while the inbox is not empty, a bundle offered or asked for is answered `peer_busy` and changes nothing; once it is taken, both work again;
//   - a bundle the checks refuse is refused before anything of it is taken, as in one piece, and leaves the inbox empty.
// The seeds are new every run (printed with a failure): a red from a new seed is a finding (README 「接上傳輸前必須完成」).
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { fixedCase } from "./helpers/propsConfig.js";
import { randomInt, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { q, withTransaction } from "../db.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { bundleOf, haveAt, readHave } from "../spine/stampedBundle.js";
import { applyChangeBundle, inboxLeftBehind, receiveChangeBundle, resumeChangeBundles } from "../spine/stampedImport.js";
import { goOnInBackground, useInboxResume } from "../services/inboxGoOn.js";
import { putInboxPage } from "../spine/stampedInbox.js";
import { mediaFiles } from "../services/mediaFiles.js";
import { putBlob } from "../services/blobs.js";
import { recordVersion } from "../spine/noteVersions.js";
import { receivedDerivation, setReceivedDerivation } from "../spine/receivedDerivation.js";
import { unitsAndStamps } from "./helpers/unitsAndStamps.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { ChangeBundle, ChangeBundlePage } from "../spine/snapshotSql.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode, snapshotApp } from "./helpers/stampedWorld.js";
import { ALL_TABLES, admit, exchange, expectSame, makeRng, markWorld, peerOf, resetRowTurns, writeFor, type Peer } from "./helpers/stampedBundleWorld.js";
import type { Rng } from "./helpers/distSim/rng.js";
import { stampTransaction } from "../spine/stamps.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { FRESH_PROOF_HEADER } from "../services/freshProof.js";
import { sha256Hex } from "../utils.js";
import { ticketWithoutEvidence } from "./helpers/freshProofTicket.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

class Killed extends Error {}

/** A new random stream for `writeFor`, its seed printed: a red found later (an ending's message carries no seed) can be replayed by putting it back here. */
function freshRng(): Rng {
  const seed = randomInt(2 ** 31);
  console.log(`[inbox] ${expect.getState().currentTestName}: seed ${seed}`);
  return makeRng(seed);
}

/** `Date.now()` stands still while `fn` runs: the clock a node takes from a bundle is max(its own, the bundle's highest, now), and "now" must be the same for the two
 *  ways of taking it that are compared. */
async function withNowAt<T>(at: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => at;
  try { return await fn(); } finally { Date.now = real; }
}

/** A source A and a receiver B that joined from A's snapshot and admits A; every module on. */
async function twoPeers(): Promise<{ a: Peer; b: Peer; world: Awaited<ReturnType<typeof buildSourceWorld>> }> {
  const na = await openNode("a"), nb = await openNode("b");
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  await fillFrom(nb, world, await capture(na, world, 12_000));
  const b = peerOf("B", nb, world);
  await admit(b, a);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  return { a, b, world };
}

/** The pages of A's bundle for B, through JSON as on the wire. */
async function pagesFor(from: Peer, to: Peer, pageBytes?: number): Promise<ChangeBundlePage[]> {
  const have = await onNode(to.node, () => readHave(to.ws));
  return JSON.parse(JSON.stringify(await onNode(from.node, () => readChangeBundle(from.owner, from.ws, have, { to: null, realign: [], before: null, ...(pageBytes ? { pageBytes } : {}) })))) as ChangeBundlePage[];
}

/** A copy of `p`'s database right now (the same node: what it would be had it taken the bundle the other way). */
async function copyOf(p: Peer, name: string): Promise<Peer> {
  const node = await RealNode.open(name, p.node!);
  open.push(node);
  return { ...p, name, node };
}

/** What only this node keeps and a bundle moves: what it holds of each origin, its clock, its structure log (per row, in order), its inbox (an outcome row of a bundle
 *  given up is no bundle: `outcome` below), and what a received change derives. NOT compared, and why that is harmless: sync_clock.merge_batches counts the
 *  transactions in which the stamp triggers stood aside (one per segment and one for the plan's checks, against one for a whole bundle): this node's own statistic,
 *  read by nothing that decides; the membership epoch moves once per segment that changed a space or its notes' spaces (not once per bundle): a mirror client
 *  reconciles once more, the readable set it gets is the same. */
async function nodeLocalOf(p: Peer) {
  return onNode(p.node, async () => ({
    origins: (await q(`SELECT origin, vouched_by, have FROM sync_origins WHERE workspace_id = $1 ORDER BY origin`, [p.ws])).rows,
    clock: (await q(`SELECT next_seq::text, hlc_wall::text, hlc_counter FROM sync_clock WHERE workspace_id = $1`, [p.ws])).rows,
    log: (await q(`SELECT row_key, field, old_value, new_value, origin, seq::text, hlc_wall::text, hlc_counter, author, device::text FROM structure_log WHERE workspace_id = $1 ORDER BY row_key, id`, [p.ws])).rows,
    inbox: (await q(`SELECT kind, n FROM sync_inbox WHERE workspace_id = $1 AND kind <> 'outcome'`, [p.ws])).rows,
    // what a received change derives (batch 4a, services/receivedDerivation.ts): no stamp watches these, so the bundle's checks above do not see them
    derived: {
      edges: (await q(`SELECT source_node_id::text, target_node_id::text, status FROM node_edges WHERE workspace_id = $1 AND origin = 'wikilink' ORDER BY 1, 2`, [p.ws])).rows,
      linkIndex: (await q(`SELECT note_id::text, link_lc, link_slug, stale FROM note_link_index WHERE workspace_id = $1 ORDER BY 1, 2, 3`, [p.ws])).rows,
      blockRefs: (await q(`SELECT note_id::text, block_ref FROM note_block_refs WHERE workspace_id = $1 ORDER BY 1, 2`, [p.ws])).rows,
      blockDisplay: (await q(`SELECT id::text, block_ref, kind, label, text_cache, parent_block_id::text, hidden_at IS NOT NULL AS hidden FROM block_nodes WHERE workspace_id = $1 ORDER BY 1`, [p.ws])).rows,
      // this node's own work a received change queues (the backup of a changed text, the hooks), each once
      outbox: (await q(`SELECT effect_kind, dedup_key, payload::text FROM outbox WHERE workspace_id = $1 ORDER BY 1, 2, 3`, [p.ws])).rows,
      // the type of every attribute value (what retypeGoverned writes for the rows whose type is no unit), the tasks of task lines, the versions (a received change mints none)
      attributes: (await q(`SELECT node_id::text, key, value, value_type, source FROM node_attributes WHERE workspace_id = $1 ORDER BY 1, 2`, [p.ws])).rows,
      tasks: (await q(`SELECT b.id::text, b.task_id::text, t.title FROM block_nodes b LEFT JOIN content_nodes t ON t.id = b.task_id WHERE b.workspace_id = $1 ORDER BY 1`, [p.ws])).rows,
      versions: (await q(`SELECT note_id::text, unit, version_key FROM note_versions WHERE workspace_id = $1 ORDER BY 1, 2, 3`, [p.ws])).rows,
    },
  }));
}

/** The bundle this node gave up on, as the person will be told (sync_inbox kind 'outcome'), or null. */
const outcomeOf = (p: Peer) => onNode(p.node, async () => (await q<{ content: unknown }>(`SELECT content FROM sync_inbox WHERE workspace_id = $1 AND kind = 'outcome'`, [p.ws])).rows[0]?.content ?? null);

/** The two nodes hold exactly the same: every carried row, stamp and head (expectSame), and what each keeps of its own (nodeLocalOf). */
async function expectBitIdentical(segmented: Peer, whole: Peer, label: string): Promise<void> {
  await expectSame(segmented, whole, label);
  expect(await nodeLocalOf(segmented), label).toEqual(await nodeLocalOf(whole));
}

/** Take `pages` in segments of `rows` items at most on `p`, the process dying right after segment `killAt` (0: after the plan; null: never), then start again. */
async function takeKilled(p: Peer, pages: ChangeBundlePage[], rows: number, killAt: number | null): Promise<number> {
  let segments = 0;
  await onNode(p.node, () => receiveChangeBundle(p.ws, pages, {
    limits: { rows, bytes: 4 * 1024 * 1024 },
    afterSegment: async (n) => { segments = Math.max(segments, n); if (n === killAt) throw new Killed(`killed after segment ${n}`); },
  })).catch((e: unknown) => { if (!(e instanceof Killed)) throw e; });
  if (killAt !== null) {
    await p.node!.restart();
    const resumed = await onNode(p.node, () => resumeChangeBundles({ startup: true }));
    expect(resumed.map((r) => r.outcome)).toEqual(["taken"]);
  }
  return segments;
}

describe.runIf(isTestDb)("a change bundle taken in segments ends as taking it in one piece", () => {
  it("killed after every segment in turn (and after the plan), never hearing from the sender again: each run ends by itself bit-identical to one piece", async () => {
    const seed = randomInt(2 ** 31);
    resetRowTurns();
    const { a, b } = await twoPeers();
    await writeFor(a, makeRng(seed), 30, { weights: ALL_TABLES });
    // enough rows for several segments whatever the seed drew
    await onNode(a.node, async () => { for (let i = 0; i < 12; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `filler ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b, 6_000);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    // how many segments of 6 items at most: one run without a kill
    const probe = await copyOf(b, "b-probe");
    const segments = await withNowAt(now, () => takeKilled(probe, pages, 6, null));
    await expectBitIdentical(probe, whole, `seed ${seed}, not killed`);
    expect(segments, `seed ${seed}: the bundle is taken in more than one segment`).toBeGreaterThan(2);
    console.log(`[inbox] seed ${seed}: ${segments} segments, killed after each of 0..${segments}`);
    for (let k = 0; k <= segments; k++) {
      const run = await copyOf(b, `b-${k}`);
      await withNowAt(now, () => takeKilled(run, pages, 6, k));
      await expectBitIdentical(run, whole, `seed ${seed}, killed after segment ${k} of ${segments}`);
      await run.node!.close();
    }
  }, 600_000);

  it("a random bundle, a random segment size, killed after a random segment: the same as one piece", async () => {
    const seed = randomInt(2 ** 31);
    const rng = makeRng(seed);
    resetRowTurns();
    const { a, b } = await twoPeers();
    await writeFor(a, rng, 60, { weights: ALL_TABLES });
    const pages = await pagesFor(a, b, 1 + Math.floor(rng.next() * 20_000));
    const rows = 1 + Math.floor(rng.next() * 25);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    // how many segments the real plan makes (with this node's slugs): a run without a kill on a copy
    const probe = await copyOf(b, "b-probe");
    const segments = await withNowAt(now, () => takeKilled(probe, pages, rows, null));
    await probe.node!.close();
    const killAt = Math.floor(rng.next() * (segments + 1));
    await withNowAt(now, () => takeKilled(b, pages, rows, killAt));
    await expectBitIdentical(b, whole, `seed ${seed}, segments of ${rows}, killed after ${killAt}`);
  }, 600_000);

  it("a bundle whose pages did not all arrive when the process died is given up at the next start: nothing of it was taken, and the whole bundle is taken after", async () => {
    const { a, b } = await twoPeers();
    await writeFor(a, freshRng(), 20, { weights: ALL_TABLES });
    // Two notes each past the page budget, so the bundle has pages to lose whatever the random writes made: a seed that draws no `create` can leave them next to nothing.
    await onNode(a.node, async () => { for (let i = 0; i < 2; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `long ${i}`, markdown: "x".repeat(3_000), space_id: a.space }); });
    const pages = await pagesFor(a, b, 3_000);
    expect(pages.length).toBeGreaterThan(1);
    const before = await copyOf(b, "b-before");
    await onNode(b.node, async () => { for (const page of pages.slice(0, -1)) await withEventTransaction(b.ws, () => putInboxPage(b.ws, page, false)); });
    await b.node!.restart();
    expect((await onNode(b.node, () => resumeChangeBundles({ startup: true }))).map((r) => [r.outcome, r.code])).toEqual([["given up", "bundle_page_missing"]]);
    expect(await outcomeOf(b)).toMatchObject({ code: "bundle_page_missing", part: false, again: true });
    await expectBitIdentical(b, before, "given up");
    const now = Date.now();
    await withNowAt(now, () => onNode(before.node, () => applyChangeBundle(before.ws, bundleOf(pages))));
    await withNowAt(now, () => takeKilled(b, pages, 5, null));
    await expectBitIdentical(b, before, "taken after");
  }, 300_000);
});

describe.runIf(isTestDb)("a slug handed across segments", () => {
  /** X (a larger id) holds a slug on both nodes; on A it goes to the trash and Y (a smaller id) is made with the same title, so the same slug. Taken in one piece, the trash
   *  frees the slug and Y takes it, X keeps its slug in the trash. Were X and Y in two segments, Y (first in bundle order) would find X still holding it, rename X
   *  (spine/noteSlugs.ts settleSlugs: one of the two gives way) and X would go to the trash with the other slug. */
  it("a note going to the trash and a smaller id taking its slug, with notes between them: the same slugs as in one piece, whatever the segment size", async () => {
    const { a, b } = await twoPeers();
    const x = "f0000000-0000-4000-8000-00000000000f", y = "10000000-0000-4000-8000-000000000001";
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: x, title: "Handed Slug", markdown: "x", space_id: a.space }));
    const first = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(first)));
    await onNode(a.node, async () => {
      await a.call("DELETE", `/api/nodes/${x}`);
      for (let i = 0; i < 6; i++) await a.call("POST", "/api/nodes", { id: `5000000${i}-0000-4000-8000-000000000000`, title: `between ${i}`, markdown: "", space_id: a.space });
      await a.call("POST", "/api/nodes", { id: y, title: "Handed Slug", markdown: "y", space_id: a.space });
    });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    const slugs = (p: Peer) => onNode(p.node, async () => (await q<{ id: string; slug: string }>(`SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[]) ORDER BY id`, [[x, y]])).rows);
    expect(await slugs(whole)).toEqual(await onNode(a.node, async () => (await q(`SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[]) ORDER BY id`, [[x, y]])).rows));
    for (const rows of [1, 2, 3]) {
      const run = await copyOf(b, `b-${rows}`);
      expect(await withNowAt(now, () => takeKilled(run, pages, rows, null))).toBeGreaterThan(1);
      expect(await slugs(run), `segments of ${rows}`).toEqual(await slugs(whole));
      await expectBitIdentical(run, whole, `segments of ${rows}`);
    }
  }, 300_000);
});

describe.runIf(isTestDb)("while the inbox is not empty", () => {
  it("another bundle offered (whole or in pages) or asked for is peer_busy and changes nothing; once the inbox is taken, both go on", async () => {
    const { a, b } = await twoPeers();
    await writeFor(a, freshRng(), 20, { weights: ALL_TABLES });
    const pages = await pagesFor(a, b);
    await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 }, afterSegment: async (n) => { if (n === 1) throw new Killed("killed"); } }))
      .catch((e: unknown) => { if (!(e instanceof Killed)) throw e; });
    const held = await copyOf(b, "b-held");
    // another bundle from A: a write more there
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: randomUUID(), title: "later", markdown: "", space_id: a.space }));
    const later: ChangeBundle = bundleOf(await pagesFor(a, b));
    const code = (p: Promise<unknown>) => p.then(() => "taken", (e: unknown) => (e as { code?: string }).code);
    expect(await code(onNode(b.node, () => applyChangeBundle(b.ws, later)))).toBe("peer_busy");
    expect(await code(onNode(b.node, () => receiveChangeBundle(b.ws, [{ ...later, page: 1, pages: 1 }])))).toBe("peer_busy");
    expect(await code(onNode(b.node, () => readChangeBundle(b.owner, b.ws, {}, { realign: [], to: null, before: null })))).toBe("peer_busy");
    await expectBitIdentical(b, held, "refused while busy");
    // once taken (as a start would), both go on
    expect((await onNode(b.node, () => resumeChangeBundles({ startup: true }))).map((r) => r.outcome)).toEqual(["taken"]);
    expect(await onNode(b.node, () => readChangeBundle(b.owner, b.ws, {}, { realign: [], to: null, before: null }))).not.toHaveLength(0);
    const after = await pagesFor(a, b);
    await onNode(b.node, () => receiveChangeBundle(b.ws, after));
    expect((await nodeLocalOf(b)).inbox).toEqual([]);
  }, 300_000);

  it("a snapshot asked for (GET /api/snapshot) is peer_busy, before the ticket is spent and before anything is read; once the inbox is taken, it is answered as after one piece", async () => {
    await snapshotWhileBusyThenTaken(freshRng());
  }, 300_000);

  /** Seed 1178496157 (found red on a real Postgres and on PGlite): A's random writes touched the note of a space only A's friend is in. A bundle for B's owner
   *  withholds that write (I5, spine/stampedBundle.ts) and still carries A's later writes to notes, so B ends holding A's content_nodes stamps past its `have` of them, in
   *  one piece as in segments. Such a node cannot vouch for every stamp it holds and refuses to be a snapshot source (services/stampedSnapshot.ts, snapshot_source_unsettled):
   *  a refusal of the bundle's content, not of the inbox. This world has a second person and a space the owner is not in, so the own-node transport would refuse to
   *  exchange it at all (services/peerExchange.ts assertOwnNodeTransport, A1/A2); the bundle here is read directly, past those checks. */
  it("seed 1178496157: a bundle that withheld a write leaves B unable to be a source, after one piece and after segments alike; the inbox is not what refuses", async () => {
    const { whole, taken, pastUpTo } = await snapshotWhileBusyThenTaken(makeRng(fixedCase(1178496157, "recorded busy snapshot history")));
    expect(pastUpTo, "the bundle withheld a write of A's to notes and carried later ones").toBe(true);
    expect(whole).toEqual({ status: 409, error: "snapshot_source_unsettled" });
    expect(taken).toEqual(whole);
  }, 300_000);
});

type SnapshotAnswer = { status: number; error?: string; last?: string };

/** GET /api/snapshot on `p` with a ticket: the status, and the error code or the kind of the last line. */
async function snapshotOf(p: Peer, ticket: string): Promise<SnapshotAnswer> {
  return onNode(p.node, async () => {
    const r = await snapshotApp(p.owner).request("/api/snapshot", { headers: { [FRESH_PROOF_HEADER]: ticket } });
    const text = (await r.text()).trim();
    if (r.status !== 200) return { status: r.status, error: (JSON.parse(text) as { error?: string }).error };
    return { status: r.status, last: (JSON.parse(text.split("\n").at(-1) ?? "{}") as { kind: string }).kind };
  });
}

/** The bundle carries a stamp (or a head of one) past its own `upTo`: a write after one it withheld (I5, spine/stampedBundle.ts). Its receiver then holds stamps past
 *  its `have` of them and cannot be a snapshot source (services/stampedSnapshot.ts, snapshot_source_unsettled). That the bundle withheld something (`upTo` below
 *  `holds`) is not enough: with nothing carried past the gap, the receiver can still be a source. */
function carriesPastUpTo(bundle: ChangeBundle): boolean {
  return bundle.items.some((it) => (it.kind === "row" ? it.stamps : [it.stamp])
    .some((st) => [st, ...st.heads].some((w) => w.origin !== "genesis" && w.seq > (haveAt(bundle.upTo, st.label, w.origin) ?? 0))));
}

/** A writes from `rng`; B takes the bundle in segments and is killed after the first. While the inbox holds it, a snapshot is peer_busy before anything is spent or
 *  moved; once taken, B holds exactly what a copy of B that took the bundle in one piece holds, and answers a snapshot as it does: 200 and a manifest, or, when the
 *  bundle carried a write past its `upTo` (carriesPastUpTo), snapshot_source_unsettled, whichever way it was taken. */
async function snapshotWhileBusyThenTaken(rng: Rng): Promise<{ whole: SnapshotAnswer; taken: SnapshotAnswer; pastUpTo: boolean }> {
  const { a, b } = await twoPeers();
  await writeFor(a, rng, 20, { weights: ALL_TABLES });
  const pages = await pagesFor(a, b);
  const bundle = bundleOf(pages);
  const pastUpTo = carriesPastUpTo(bundle);
  const now = Date.now();
  const one = await copyOf(b, "b-one-piece");
  await withNowAt(now, () => onNode(one.node, () => applyChangeBundle(one.ws, bundle)));
  await withNowAt(now, () => onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 }, afterSegment: async (n) => { if (n === 1) throw new Killed("killed"); } })))
    .catch((e: unknown) => { if (!(e instanceof Killed)) throw e; });
  expect((await nodeLocalOf(b)).inbox.length).toBeGreaterThan(0);
  const held = await copyOf(b, "b-held-snapshot");
  const ticket = await onNode(b.node, () => ticketWithoutEvidence(b.owner));
  expect(await snapshotOf(b, ticket)).toEqual({ status: 409, error: "peer_busy" });
  // the ticket is still live (the refusal came before it was spent), and nothing on B moved (not even the genesis pass a read starts with)
  expect((await onNode(b.node, () => q(`SELECT used_at FROM fresh_proofs WHERE ticket_hash = $1`, [sha256Hex(ticket)]))).rows).toEqual([{ used_at: null }]);
  await expectBitIdentical(b, held, "snapshot refused while busy");
  expect((await withNowAt(now, () => onNode(b.node, () => resumeChangeBundles({ startup: true })))).map((r) => r.outcome)).toEqual(["taken"]);
  // the inbox's end moved B's `have` as one piece does (a B that did not would also be refused as a source, and the answers below could not tell)
  await expectBitIdentical(b, one, "taken in segments, then the snapshot's copy in one piece");
  const whole = await snapshotOf(one, await onNode(one.node, () => ticketWithoutEvidence(one.owner)));
  const taken = await snapshotOf(b, ticket);
  expect(taken, "once the inbox is taken, B answers as the copy that took the bundle in one piece").toEqual(whole);
  expect(taken).toEqual(pastUpTo ? { status: 409, error: "snapshot_source_unsettled" } : { status: 200, last: "manifest" });
  return { whole, taken, pastUpTo };
}

describe.runIf(isTestDb)("a bundle the checks refuse", () => {
  it("is refused with the code of one piece before any segment is taken, and leaves the inbox empty", async () => {
    const { a, b } = await twoPeers();
    await writeFor(a, freshRng(), 15, { weights: ALL_TABLES });
    // a note of its own, last in bundle order (its id), whatever the seed drew
    const spoilt = "ffffffff-0000-4000-8000-000000000000";
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: spoilt, title: "to be spoilt", markdown: "", space_id: a.space }));
    const pages = await pagesFor(a, b);
    // that note's title made something its column cannot hold (a value checkReceived refuses), in the last segment
    const bad: ChangeBundlePage[] = JSON.parse(JSON.stringify(pages));
    const row = bad.flatMap((p) => p.items).find((i) => i.kind === "row" && i.table === "content_nodes" && i.stamps.some((s) => s.rowKey === spoilt));
    expect(row).toBeDefined();
    if (row?.kind === "row") row.texts = { ...row.texts, title: null };
    const whole = await copyOf(b, "b-whole");
    const code = (p: Promise<unknown>) => p.then(() => "taken", (e: unknown) => (e as { code?: string }).code);
    const one = await code(onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(bad))));
    expect(one).not.toBe("taken");
    expect(await code(onNode(b.node, () => receiveChangeBundle(b.ws, bad, { limits: { rows: 3, bytes: 4 * 1024 * 1024 } })))).toBe(one);
    await expectBitIdentical(b, whole, "refused");
  }, 300_000);
});

describe.runIf(isTestDb)("a refusal while a segment is taken", () => {
  /** What the plan cannot see: something this node writes after it (here a stamp with the same number as one of a later segment's, other content: what a restored copy
   *  would hold). That segment is refused and rolled back; the segments before it stay (each a merge of whole rows), `have` does not move, the inbox is given up; the next
   *  bundle from the sender brings the rest, and the node ends as taking the bundle in one piece. */
  it("rolls that segment back, keeps the ones before, moves no `have`, empties the inbox; the next bundle ends as one piece", async () => {
    const { a, b } = await twoPeers();
    const fillers = Array.from({ length: 12 }, () => randomUUID()).sort();
    await onNode(a.node, async () => { for (const [i, id] of fillers.entries()) await a.call("POST", "/api/nodes", { id, title: `filler ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const last = bundleOf(pages).items.find((i) => i.kind === "row" && i.table === "content_nodes" && i.stamps.some((s) => s.rowKey === fillers.at(-1)))!;
    const star = (last.kind === "row" ? last.stamps : []).find((s) => s.field === "*")!;
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    const before = await nodeLocalOf(b);
    const notes = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM content_nodes WHERE workspace_id = $1`, [p.ws])).rows[0]!.n));
    const notesBefore = await notes(b);
    const plant = (sql: string) => withTransaction(() => q(sql, [b.ws, star.rowKey, star.origin, star.seq, star.wall + 1, star.counter]));
    const refused = await withNowAt(now, () => onNode(b.node, () => receiveChangeBundle(b.ws, pages, {
      limits: { rows: 3, bytes: 4 * 1024 * 1024 },
      afterSegment: async (n) => { if (n === 1) await plant(`INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, parts) VALUES ($1, 'content_nodes', $2, '*', $3, $4, $5, $6, 1)`); },
    }))).then(() => "taken", (e: unknown) => (e as { code?: string }).code);
    expect(refused, "part was taken: the caller is not told none was").toBe("bundle_refused_in_part");
    expect(await outcomeOf(b)).toMatchObject({ code: "bundle_stamp_clash", part: true, again: false });
    const after = await nodeLocalOf(b);
    expect(after.inbox).toEqual([]);
    expect(after.origins).toEqual(before.origins);
    expect(await notes(b)).toBeGreaterThan(notesBefore);
    // the planted stamp gone again (what the node's owner would do), the sender's next bundle brings the rest
    await onNode(b.node, () => withTransaction(() => q(`DELETE FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [b.ws, star.rowKey])));
    const again = await pagesFor(a, b);
    await withNowAt(now, () => takeKilled(b, again, 3, null));
    // the same, but for the clock: the refused try had caught up with the bundle's clock before its later segment was refused (the segments before a refused one
    // stay: the trust line's exception of 2026-11-24, README of spine/stampedMerge), and the retry catches up once more; the wall is the same, the counter one higher
    await expectSame(b, whole, "after the refusal, the next bundle");
    const [got, want] = [await nodeLocalOf(b), await nodeLocalOf(whole)];
    expect({ ...got, clock: undefined }).toEqual({ ...want, clock: undefined });
    expect((got.clock[0] as { hlc_wall: string }).hlc_wall).toBe((want.clock[0] as { hlc_wall: string }).hlc_wall);
  }, 300_000);
});

describe.runIf(isTestDb)("what a received change derives (batch 4a), taken in segments", () => {
  /** A note whose `[[link]]` names a note made later in the bundle, so in a later segment: the first segment derives the link to nothing, the later one makes the
   *  target and relinks what names it (wikilinkEdges.ts relinkTarget, the write path's own), as one piece ends. P1 holds in every segment: the derivation of a segment
   *  writes no unit (every unit, stamp and head, and the clock's next number, the same just before it and just after it). */
  it("a link to a note of a later segment ends resolved as in one piece; every segment's derivation writes no unit", async () => {
    const { a, b } = await twoPeers();
    const source = "10000000-0000-4000-8000-00000000000a", target = "f0000000-0000-4000-8000-00000000000b";
    await onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: source, title: "Links Early", markdown: "see [[Late Target]] and {probe-tag} here", space_id: a.space });
      for (let i = 0; i < 6; i++) await a.call("POST", "/api/nodes", { id: `5000000${i}-0000-4000-8000-00000000000c`, title: `between ${i}`, markdown: "", space_id: a.space });
      await a.call("POST", "/api/nodes", { id: target, title: "Late Target", markdown: "the target", space_id: a.space });
    });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    expect((await nodeLocalOf(whole)).derived.edges).toContainEqual({ source_node_id: source, target_node_id: target, status: expect.anything() });
    const real = receivedDerivation()!;
    const pairs: Array<[unknown, unknown]> = [];
    setReceivedDerivation({ ...real, after: async (prepared, bundle) => { const was = await unitsAndStamps(bundle.workspaceId); await real.after(prepared, bundle); pairs.push([was, await unitsAndStamps(bundle.workspaceId)]); } });
    try {
      await withNowAt(now, () => takeKilled(b, pages, 2, 1)); // killed after the first segment, the rest taken at the next start
    } finally { setReceivedDerivation(real); }
    expect(pairs.length, "one derivation per segment taken").toBeGreaterThan(2);
    for (const [i, [was, is]] of pairs.entries()) expect(is, `P1: segment ${i + 1}`).toEqual(was);
    await expectBitIdentical(b, whole, "a link across segments");
  }, 300_000);
});

describe.runIf(isTestDb)("a tag a block save made, taken in segments", () => {
  /** A paragraph's `{tag}` that the save made: the tag's mark (`_block_autotag`, derived) is worked out when the tag is taken, from the membership the same write made.
   *  One row per segment and notes between them: the two must still be taken together (seed 2144791958 of the linked-texts test, shrunk). */
  it("ends with the tag's mark as one piece, one row per segment, killed after every segment", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => {
      for (let i = 0; i < 3; i++) await a.call("POST", "/api/nodes", { id: `2000000${i}-0000-4000-8000-00000000000d`, title: `before ${i}`, markdown: "", space_id: a.space });
      await a.call("POST", "/api/nodes", { id: "30000000-0000-4000-8000-00000000000e", title: "Tagged", markdown: "a line {made-here}\n\nmore", space_id: a.space });
    });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    expect((await nodeLocalOf(whole)).derived.attributes.filter((r) => (r as { key: string }).key === "_block_autotag"), "the one-piece copy marks the tag").toHaveLength(1);
    const probe = await copyOf(b, "b-probe");
    const segments = await withNowAt(now, () => takeKilled(probe, pages, 1, null));
    await expectBitIdentical(probe, whole, "one row per segment, not killed");
    await probe.node!.close();
    for (let k = 1; k < segments; k++) {
      const run = await copyOf(b, `b-${k}`);
      await withNowAt(now, () => takeKilled(run, pages, 1, k));
      await expectBitIdentical(run, whole, `one row per segment, killed after segment ${k} of ${segments}`);
      await run.node!.close();
    }
  }, 600_000);
});

/** Random writes on `p` whose texts link to each other by title (`[[…]]`, also to a title made only later), carry a tag (`{…}`, made by the block save) and a task line,
 *  and that rename, trash and restore notes: what the derivation of a received change works on (batch 4a). Through the routes, as the owner. */
async function writeLinked(p: Peer, rng: Rng, count: number): Promise<void> {
  const notes: { id: string; title: string; live: boolean }[] = [];
  const title = () => `Linked ${rng.int(12)}`;
  const body = () => `see [[${title()}]] and [[${title()}]] {lk-${rng.int(3)}}\n\n- [ ] item ${rng.int(1000)} {task}\n\nmore`;
  await onNode(p.node, async () => {
    for (let i = 0; i < count; i++) {
      const live = notes.filter((n) => n.live), dead = notes.filter((n) => !n.live);
      const op = live.length === 0 ? 0 : rng.int(10);
      try {
        if (op <= 3) { const n = { id: randomUUID(), title: title(), live: true }; await p.call("POST", "/api/nodes", { id: n.id, title: n.title, markdown: body(), space_id: p.space }); notes.push(n); }
        else if (op <= 5) { const n = rng.pick(live); await p.call("PATCH", `/api/nodes/${n.id}`, { markdown: body() }); }
        else if (op === 6) { const n = rng.pick(live); n.title = title(); await p.call("PATCH", `/api/nodes/${n.id}`, { title: n.title }); }
        else if (op <= 8) { const n = rng.pick(live); await p.call("DELETE", `/api/nodes/${n.id}`); n.live = false; }
        else if (dead.length) { const n = rng.pick(dead); await p.call("POST", `/api/nodes/${n.id}/undelete`); n.live = true; }
      } catch { /* a write the route refuses (a slug taken, a title in use) is part of the run */ }
    }
  });
}

describe.runIf(isTestDb)("what is derived from texts that link to each other, taken in segments", () => {
  it("random texts with links (to notes made, renamed, trashed and restored in the same bundle), tags and task lines; killed after every segment: the same links, tasks, types and rows as one piece", async () => {
    const seed = randomInt(2 ** 31);
    const { a, b } = await twoPeers();
    const rng = makeRng(seed);
    await writeLinked(a, rng, 12);
    const first = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(first)));
    await writeLinked(a, rng, 30);
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    const probe = await copyOf(b, "b-probe");
    const segments = await withNowAt(now, () => takeKilled(probe, pages, 3, null));
    await expectBitIdentical(probe, whole, `seed ${seed}, not killed`);
    await probe.node!.close();
    for (let k = 0; k <= segments; k += Math.max(1, Math.floor(segments / 6))) {
      const run = await copyOf(b, `b-${k}`);
      await withNowAt(now, () => takeKilled(run, pages, 3, k));
      await expectBitIdentical(run, whole, `seed ${seed}, killed after segment ${k} of ${segments}`);
      await run.node!.close();
    }
  }, 900_000);
});

describe.runIf(isTestDb)("killed while planning, or saving between segments", () => {
  it("killed after a part of the plan was written, then planned again at the next start with larger segments: the old plan's extra segments go, and it ends as one piece", async () => {
    const { a, b } = await twoPeers();
    await writeFor(a, freshRng(), 25, { weights: ALL_TABLES });
    await onNode(a.node, async () => { for (let i = 0; i < 12; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `filler ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    await withNowAt(now, () => onNode(b.node, () => receiveChangeBundle(b.ws, pages, {
      limits: { rows: 1, bytes: 4 * 1024 * 1024 }, afterPlanStep: async (step) => { if (step === "segment 5") throw new Killed("killed while planning"); },
    })).catch((e: unknown) => { if (!(e instanceof Killed)) throw e; }));
    expect((await nodeLocalOf(b)).inbox.filter((r) => (r as { kind: string }).kind === "segment")).toHaveLength(5);
    await b.node!.restart();
    expect((await withNowAt(now, () => onNode(b.node, () => resumeChangeBundles({ startup: true })))).map((r) => r.outcome)).toEqual(["taken"]);
    await expectBitIdentical(b, whole, "planned again");
  }, 300_000);

  it("a save between two segments (the person renames a note the bundle renames too): it is stamped after every write of the bundle, wins on this node, and both nodes end the same", async () => {
    const { a, b } = await twoPeers();
    const shared = randomUUID();
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: shared, title: "Shared", markdown: "", space_id: a.space }));
    const first = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(first)));
    await onNode(a.node, async () => {
      await a.call("PATCH", `/api/nodes/${shared}`, { title: "Renamed on A" });
      for (let i = 0; i < 12; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `filler ${i}`, markdown: "", space_id: a.space });
    });
    const pages = await pagesFor(a, b);
    const highest = Math.max(...bundleOf(pages).items.flatMap((i) => (i.kind === "row" ? i.stamps : [i.stamp]).map((s) => s.wall)));
    await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 }, afterSegment: async (n) => {
      if (n === 1) await b.call("PATCH", `/api/nodes/${shared}`, { title: "Renamed on B between segments" });
    } }));
    const wall = await onNode(b.node, async () => Number((await q<{ w: string }>(`SELECT hlc_wall::text AS w FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title'`, [b.ws, shared])).rows[0]!.w));
    expect(wall).toBeGreaterThanOrEqual(highest);
    await admit(a, b);
    const back = await pagesFor(b, a);
    await onNode(a.node, () => applyChangeBundle(a.ws, bundleOf(back)));
    const forth = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(forth)));
    const titles = await Promise.all([a, b].map((p) => onNode(p.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [shared])).rows[0]!.title)));
    expect(titles).toEqual(["Renamed on B between segments", "Renamed on B between segments"]);
    await expectSame(a, b, "after the save between segments");
  }, 300_000);
});

/** What the host's runner does when a request leaves an inbox behind (services/inboxGoOn.ts goOnInBackground, its first try a second later), on `p`'s database: whether
 *  the inbox is empty within `ms`. The node's handle stays on `p` while it waits (onNode), so the runner's try reaches this node. */
async function goneOnWithin(p: Peer, ms: number): Promise<boolean> {
  useInboxResume((options) => resumeChangeBundles(options));
  try {
    return await onNode(p.node, async () => {
      goOnInBackground(p.ws);
      for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
        if ((await q(`SELECT 1 FROM sync_inbox WHERE workspace_id = $1 AND kind <> 'outcome'`, [p.ws])).rows.length === 0) return true;
      }
      return false;
    });
  } finally { useInboxResume(null); }
}

describe.runIf(isTestDb)("an inbox that does not get through, and what it takes", () => {
  it("a segment that fails without a refusal is tried again by every runner; after five failures the inbox is given up, the outcome says part was taken, and the node takes and sends bundles again", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 8; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `stuck ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const real = receivedDerivation()!;
    // a failure of the database that may pass (a serialization failure: SQLSTATE 40001), every time a segment after the first is taken (not rehearsed): the first
    // segment is in when the inbox is given up (what the rehearsal cannot see: README of spine/stampedMerge)
    let segment = 0, rehearsing = false;
    setReceivedDerivation({ ...real, before: async (ws, items) => { if (!rehearsing) segment++; if (segment >= 2) throw Object.assign(new Error("could not serialize access"), { code: "40001" }); return real.before(ws, items); } });
    const notes = async () => Number((await onNode(b.node, () => q<{ n: string }>(`SELECT count(*)::text AS n FROM content_nodes WHERE workspace_id = $1`, [b.ws]))).rows[0]!.n);
    const notesBefore = await notes();
    const small = await copyOf(b, "b-small");
    let firstSegment: ChangeBundle["items"] = [];
    try {
      const first = await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 3, bytes: 4 * 1024 * 1024 }, rehearsal: { around: async (when) => { rehearsing = when === "start"; } },
        afterSegment: async (n) => { if (n === 0) firstSegment = (await q<{ content: ChangeBundle["items"] }>(`SELECT content FROM sync_inbox WHERE workspace_id = $1 AND kind = 'segment' AND n = 1`, [b.ws])).rows[0]!.content; } }))
        .then(() => "taken", (e: unknown) => (e as { code?: string }).code);
      expect(first).toBe("40001");
      for (let i = 0; i < 3; i++) await onNode(b.node, () => resumeChangeBundles()).catch(() => undefined);
      expect((await nodeLocalOf(b)).inbox.length, "still waiting after four failures").toBeGreaterThan(0);
      await onNode(b.node, () => resumeChangeBundles()).catch(() => undefined);
    } finally { setReceivedDerivation(real); }
    expect((await nodeLocalOf(b)).inbox).toEqual([]);
    expect(await outcomeOf(b)).toMatchObject({ code: "inbox_attempts_spent", part: true, again: true });
    expect(await notes(), "the first segment stays").toBeGreaterThan(notesBefore);
    // (i): what it kept is what the first segment alone, taken in one piece, leaves
    await onNode(small.node, () => applyChangeBundle(small.ws, smallerBundle(pages, firstSegment)));
    await expectSameAsSmaller(b, small, "(i) the segment kept");
    // not busy any more: it reads a bundle for another node, and takes the next one
    expect(await onNode(b.node, () => readChangeBundle(b.owner, b.ws, {}, { realign: [], to: null, before: null }))).not.toHaveLength(0);
    const again = await pagesFor(a, b);
    await onNode(b.node, () => receiveChangeBundle(b.ws, again));
    expect((await nodeLocalOf(b)).inbox).toEqual([]);
  }, 300_000);

  it("a take that stops on a lost connection is gone on with within seconds by the host's runner (goOnInBackground), not at its next pass: the node is busy only until then", async () => {
    const { a, b } = await twoPeers();
    const titles = Array.from({ length: 6 }, (_, i) => `left behind ${i}`);
    await onNode(a.node, async () => { for (const title of titles) await a.call("POST", "/api/nodes", { id: randomUUID(), title, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const real = receivedDerivation()!;
    // the connection lost once, while the second segment is taken (not rehearsed): what pg says when Postgres ends a session (dbFaults.integration.test.ts found it)
    let segment = 0, rehearsing = false;
    setReceivedDerivation({ before: async (ws, items) => { if (!rehearsing && ++segment === 2) throw new Error("Connection terminated unexpectedly"); return real.before(ws, items); }, afterBases: real.afterBases, afterHistory: real.afterHistory, after: real.after });
    const told: string[] = [];
    inboxLeftBehind((ws) => told.push(ws));
    try {
      const first = await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 }, rehearsal: { around: async (when) => { rehearsing = when === "start"; } } }))
        .then(() => "taken", (e: unknown) => (e as Error).message);
      expect(first).toBe("Connection terminated unexpectedly");
    } finally { setReceivedDerivation(real); inboxLeftBehind(null); }
    expect(told, "the runner is told at once").toEqual([b.ws]);
    // meanwhile every exchange is refused as busy: what a device saw for up to five minutes after a database blip
    expect(await onNode(b.node, () => readChangeBundle(b.owner, b.ws, {}, { realign: [], to: null, before: null })).then(() => "read", (e: unknown) => (e as { code?: string }).code)).toBe("peer_busy");
    expect(await goneOnWithin(b, 10_000), "taken within seconds, not at the next five-minute pass").toBe(true);
    expect((await nodeLocalOf(b)).inbox).toEqual([]);
    const held = await onNode(b.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE workspace_id = $1 AND title LIKE 'left behind %' ORDER BY title`, [b.ws])).rows.map((r) => r.title));
    expect(held).toEqual(titles);
    expect(await onNode(b.node, () => readChangeBundle(b.owner, b.ws, {}, { realign: [], to: null, before: null })), "not busy any more").not.toHaveLength(0);
  }, 300_000);

  it("a request that stopped while its pages went in: the runner gives the bundle up at once (its pages will not come), where the timer would wait ten minutes", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 8; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `cut ${i}`, markdown: "x".repeat(400), space_id: a.space }); });
    const pages = await pagesFor(a, b, 2_000);
    expect(pages.length, "more than one page").toBeGreaterThan(1);
    await onNode(b.node, () => withEventTransaction(b.ws, () => putInboxPage(b.ws, pages[0]!, false)));
    expect(await onNode(b.node, () => resumeChangeBundles()), "the timer waits for the sender").toEqual([]);
    expect(await goneOnWithin(b, 10_000), "given up within seconds, not after ten minutes").toBe(true);
    expect(await outcomeOf(b)).toMatchObject({ code: "bundle_page_missing", part: false, again: true });
    await onNode(b.node, () => receiveChangeBundle(b.ws, pages));
    expect((await nodeLocalOf(b)).inbox).toEqual([]);
  }, 300_000);

  it("a page or a bundle larger than the inbox takes is refused (bundle_too_large) and nothing of it is kept", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: randomUUID(), title: "padded", markdown: "", space_id: a.space }));
    const [page] = await pagesFor(a, b);
    // a page of more than INBOX_LIMITS.pageBytes: one item padded with a long text
    const big = JSON.parse(JSON.stringify(page!.items[0])) as { texts?: Record<string, string> };
    big.texts = { ...big.texts, pad: "x".repeat(9 * 1024 * 1024) };
    const huge: ChangeBundlePage = { ...page!, items: [...page!.items, big as never] };
    const code = await onNode(b.node, () => receiveChangeBundle(b.ws, [huge])).then(() => "taken", (e: unknown) => (e as { code?: string }).code);
    expect(code).toBe("bundle_too_large");
    expect((await nodeLocalOf(b)).inbox).toEqual([]);
  }, 300_000);

  it("an inbox planned under another node id (the database was restored and took a new one) is given up at the next start, not taken", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 6; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `restored ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 }, afterSegment: async (n) => { if (n === 0) throw new Killed("killed"); } }))
      .catch((e: unknown) => { if (!(e instanceof Killed)) throw e; });
    // what a restore under a new id leaves: the header names the old id
    await onNode(b.node, () => withTransaction(() => q(`UPDATE sync_inbox SET content = jsonb_set(content, '{node}', to_jsonb($2::text)) WHERE workspace_id = $1 AND kind = 'header'`, [b.ws, randomUUID()])));
    expect((await onNode(b.node, () => resumeChangeBundles({ startup: true }))).map((r) => [r.outcome, r.code])).toEqual([["given up", "inbox_node_changed"]]);
    expect((await nodeLocalOf(b)).inbox).toEqual([]);
  }, 300_000);
});

describe.runIf(isTestDb)("each segment rehearsed before the first one writes", () => {
  /** What the trust line asks (docs/decisions/sync-trust-line.md: a refused bundle changes nothing) for what only writing finds: a unique key the sources do not declare,
   *  a derivation that fails. Each segment is taken once alone and rolled back before the first one writes: a refusal there refuses the whole bundle, as in one piece. */
  it("a unique key no source declares, hit by a row of a later segment and a row here: refused with the code of one piece, and nothing of the bundle is kept", async () => {
    const { a, b } = await twoPeers();
    const note = randomUUID();
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: note, title: "Keyed", markdown: "", space_id: a.space }));
    const first = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(first)));
    await onNode(b.node, () => q(`CREATE UNIQUE INDEX test_inbox_label_uq ON block_nodes (note_id, label)`));
    const row = (p: Peer, ref: string) => onNode(p.node, () => withTransaction(() => withEventTransaction(p.ws, async () => {
      await stampTransaction(p.ws, p.owner.id, { system: false, notAPerson: false });
      await q(`INSERT INTO block_nodes (id, workspace_id, note_id, block_ref, anchor_id, kind, label, text_cache) VALUES ($1, $2, $3, $4, NULL, 'paragraph', 'p', 'p')`, [randomUUID(), p.ws, note, ref]);
    })));
    await row(b, "u-b");
    await onNode(a.node, async () => { for (let i = 0; i < 8; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `before ${i}`, markdown: "", space_id: a.space }); });
    await row(a, "u-a");
    const pages = await pagesFor(a, b);
    const whole = await copyOf(b, "b-whole");
    const one = await onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))).then(() => "taken", (e: unknown) => (e as { code?: string }).code);
    expect(one).toBe("bundle_unique_clash");
    const seg = await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 } })).then(() => "taken", (e: unknown) => (e as { code?: string }).code);
    expect(seg).toBe(one);
    await expectBitIdentical(b, whole, "refused in a later segment");
    // the index no source declares gone again (as the node's owner would), the two nodes can end the same (helpers/stampedEnding.ts)
    for (const p of [b, whole]) await onNode(p.node, () => q(`DROP INDEX test_inbox_label_uq`));
  }, 300_000);

  it("a derivation that fails for a note of a later segment: refused with the code of one piece, and nothing of the bundle is kept", async () => {
    const { a, b } = await twoPeers();
    const failing = "ffffffff-0000-4000-8000-0000000000ff";
    await onNode(a.node, async () => {
      for (let i = 0; i < 8; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `before ${i}`, markdown: "", space_id: a.space });
      await a.call("POST", "/api/nodes", { id: failing, title: "fails to derive", markdown: "x", space_id: a.space });
    });
    const pages = await pagesFor(a, b);
    const real = receivedDerivation()!;
    setReceivedDerivation({ ...real, after: async (prepared, bundle) => {
      if (bundle.units.some((u) => u.address.row === failing)) throw new Error("this note's links cannot be worked out");
      return real.after(prepared, bundle);
    } });
    try {
      const whole = await copyOf(b, "b-whole");
      const one = await onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))).then(() => "taken", (e: unknown) => (e as { code?: string }).code);
      expect(one).toBe("bundle_derivation_failed");
      const seg = await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 } })).then(() => "taken", (e: unknown) => (e as { code?: string }).code);
      expect(seg).toBe(one);
      await expectBitIdentical(b, whole, "refused in a later segment");
    } finally { setReceivedDerivation(real); }
  }, 300_000);
});

/** Every row of the workspace in every table that has a workspace_id, outbox and domain events included: in the caller's node context (a hook of the take runs there). */
async function everyRowOf(ws: string): Promise<Record<string, string[]>> {
  const tables = (await q<{ t: string }>(`SELECT DISTINCT c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
      WHERE c.table_schema = 'public' AND c.column_name = 'workspace_id' AND t.table_type = 'BASE TABLE' ORDER BY 1`)).rows.map((r) => r.t);
  const out: Record<string, string[]> = {};
  for (const t of tables) out[t] = (await q<{ r: string }>(`SELECT to_jsonb(x)::text AS r FROM "${t}" x WHERE x.workspace_id = $1 ORDER BY 1`, [ws])).rows.map((r) => r.r);
  return out;
}

describe.runIf(isTestDb)("what a rehearsal does and does not do", () => {
  /** A rehearsal is the segment's take rolled back: the merge, every write-time check and the derivation run, and nothing of them stays: not a row of any table of the
   *  workspace (the outbox and the events among them), not a commit hook (the outbox's drain runs on commit only: spine/txHooks.ts). The real take then queues what it
   *  queues, once. */
  it("leaves every row of the workspace, the outbox and the events as they were; the take after it writes them once", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 6; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `rehearsed ${i}`, markdown: `text ${i} {rh-tag}\n\n- [ ] a task ${i}`, space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const at: Partial<Record<"start" | "end", Record<string, string[]>>> = {};
    let rehearsed = 0;
    await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 }, rehearsal: {
      around: async (when) => { at[when] = await everyRowOf(b.ws); },
      before: async () => { rehearsed++; },
    } }));
    expect(rehearsed, "every segment was rehearsed").toBeGreaterThan(2);
    expect(at.end, "the rehearsals left no row anywhere").toEqual(at.start);
    const after = await onNode(b.node, () => everyRowOf(b.ws));
    expect(after.content_nodes!.length, "the take wrote the notes").toBeGreaterThan(at.start!.content_nodes!.length);
  }, 300_000);

  /** The two derivations that reach furthest: a note deleted for good (its versions' blobs, its uploaded file, removed once the transaction commits:
   *  services/media.ts removeMediaFiles) and a published note trashed (the website's rebuild requested, the note taken off the stored snapshot). The rehearsals change
   *  none of it, a blob or a file included; the take does each once. */
  it("a note deleted for good with its file and version, and a published note trashed: the rehearsals keep every row, blob and file; the take removes and rebuilds once", async () => {
    const { a, b } = await twoPeers();
    const file = `rehearsed-${randomUUID()}.png`;
    const gone = "d0000000-0000-4000-8000-0000000000f1", published = "d0000001-0000-4000-8000-0000000000f1";
    await onNode(a.node, async () => {
      await a.call("PATCH", `/api/spaces/${a.space}`, { capabilities: { publish: true } });
      await a.call("POST", "/api/nodes", { id: gone, title: "Goes for good", markdown: `a picture ![](/api/media/${file})`, space_id: a.space });
      await a.call("POST", "/api/nodes", { id: published, title: "Published, then trashed", markdown: "public", space_id: a.space });
      await a.call("PUT", `/api/nodes/${published}/attributes/_published`, { value: "true" });
    });
    const first = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(first)));
    const blob = await onNode(b.node, async () => {
      await q(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id, node_id) VALUES ($1, $2, $3, $4)`, [file, b.ws, b.owner.id, gone]);
      await q(`INSERT INTO publish_snapshots (workspace_id, title, event_cursor, payload) VALUES ($1, 'site', 0, $2::jsonb)`, [b.ws, JSON.stringify({ nodes: [{ id: published }] })]);
      const hash = await putBlob(`a version of ${gone} on B`);
      await recordVersion({ workspaceId: b.ws, noteId: gone, unit: "body", contentHash: hash, kind: "created", title: "Goes for good" });
      return hash;
    });
    await onNode(a.node, async () => {
      for (let i = 0; i < 4; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `around ${i}`, markdown: "", space_id: a.space });
      await a.call("DELETE", `/api/nodes/${published}`);
      await a.call("DELETE", `/api/nodes/${gone}`);
      await a.call("POST", `/api/nodes/${gone}/purge`, { expected_ids: [gone] });
    });
    const pages = await pagesFor(a, b);
    const store = mediaFiles();
    const removed: string[] = [];
    const spy = vi.spyOn(store, "remove").mockImplementation(async (f: string) => { removed.push(f); });
    const at: Partial<Record<"start" | "end", unknown>> = {};
    const blobs = async () => (await q(`SELECT hash FROM blobs WHERE hash = $1`, [blob])).rows.length;
    try {
      await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 }, rehearsal: {
        around: async (when) => { at[when] = { rows: await everyRowOf(b.ws), blobs: await blobs(), removed: [...removed] }; },
      } }));
    } finally { spy.mockRestore(); }
    expect(at.start, "the rehearsals left every row, blob and file").toEqual(at.end);
    expect((at.end as { blobs: number }).blobs, "the version's blob was there through the rehearsals").toBe(1);
    expect(await onNode(b.node, blobs), "the take removed it").toBe(0);
    expect(removed, "the file is removed once, after the take's commit").toEqual([file]);
    const rebuilds = await onNode(b.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM outbox WHERE workspace_id = $1 AND effect_kind = 'site_rebuild' AND status = 'pending'`, [b.ws])).rows[0]!.n));
    expect(rebuilds, "the take requested the rebuild").toBeGreaterThan(0);
  }, 300_000);

  /** A segment that names a row an earlier segment makes runs, rehearsed alone, without that row: its rehearsal may be refused and proves nothing. The merge itself
   *  keeps a row whose parent is not here yet (it hangs until the parent comes), so what fails here is a derivation that reads the parent (this test's own, wrapped
   *  around the real one). The bundle is not refused for it: it is taken, as in one piece. */
  it("does not refuse a bundle for the rehearsal of a segment that leans on an earlier one (new notes under a new parent, one row per segment)", async () => {
    const { a, b } = await twoPeers();
    const parent = "90000000-0000-4000-8000-0000000000a1";
    await onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: parent, title: "A new parent", markdown: "", space_id: a.space });
      for (let i = 0; i < 4; i++) {
        const child = `9000000${i + 1}-0000-4000-8000-0000000000b2`;
        await a.call("POST", "/api/nodes", { id: child, title: `child ${i}`, markdown: `child text ${i} {lean-tag}`, parent_id: parent });
        // an attribute of a new note: a row of its own, in a later segment than the note, and nothing without it
        await a.call("PUT", `/api/nodes/${child}/attributes/status`, { value: `s${i}` });
      }
    });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    const refusedRehearsals: Array<{ n: number; leans: boolean; code?: string }> = [];
    const real = receivedDerivation()!;
    setReceivedDerivation({ ...real, after: async (prepared, bundle) => {
      for (const u of bundle.units) {
        if (u.address.table !== "content_nodes" || !u.address.row.startsWith("9000000")) continue;
        const has = (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [parent])).rows.length;
        if (!has) throw new Error("a child's derivation reads its parent");
      }
      return real.after(prepared, bundle);
    } });
    try {
      await withNowAt(now, () => onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 1, bytes: 4 * 1024 * 1024 }, rehearsal: {
        refused: async (n, leans, e) => { refusedRehearsals.push({ n, leans, code: (e as { code?: string }).code }); },
      } })));
    } finally { setReceivedDerivation(real); }
    expect(refusedRehearsals.length, "a child's rehearsal without its parent was refused").toBeGreaterThan(0);
    expect(refusedRehearsals.every((r) => r.leans && r.code === "bundle_derivation_failed"), "only segments that lean on an earlier one").toBe(true);
    await expectBitIdentical(b, whole, "taken after rehearsals that proved nothing");
  }, 300_000);
});

/**
 * What the rehearsal cannot see (README of spine/stampedMerge, 「接上傳輸前必須完成」): a refusal that exists only once an earlier segment's rows are in. The segments
 * before the refusing one stay. Pinned as it is today, with what that state must be: (i) every segment kept passed every check of taking a bundle, so it is what a
 * legal smaller bundle (those segments) taken in one piece leaves; (ii) what this node holds of the sender (`have`) does not move, and the same bundle offered again is
 * refused again and takes nothing more; (iii) the person reads that it was not all taken and what to do next (§5.1's words); (iv) this node's own writes, and the
 * bundles it sends, go on: nothing waits for the refused bundle.
 */
async function expectLeftAsASmallerBundle(b: Peer, a: Peer, pages: ChangeBundlePage[], run: (options: Parameters<typeof receiveChangeBundle>[2]) => Promise<string>, one: string,
  how: { fix: () => Promise<void> }): Promise<void> {
  const small = await copyOf(b, "b-small");
  const before = await nodeLocalOf(b);
  let plan: Array<{ n: number; content: ChangeBundle["items"] }> = [];
  let refusedAt = 0;
  const code = await run({
    limits: { rows: 1, bytes: 4 * 1024 * 1024 },
    afterSegment: async (n) => { if (n === 0) plan = (await q<{ n: number; content: ChangeBundle["items"] }>(`SELECT n, content FROM sync_inbox WHERE workspace_id = $1 AND kind = 'segment' ORDER BY n`, [b.ws])).rows; },
    inSegment: async (n) => { refusedAt = n; },
  });
  expect(code, "part was taken: the caller is told so, not \"none were taken in\"").toBe("bundle_refused_in_part");
  const kept = plan.filter((s) => s.n < refusedAt);
  expect(kept.length, "segments were taken before the refusing one").toBeGreaterThan(0);
  // (i) the state of a legal smaller bundle taken in one piece
  await onNode(small.node, () => applyChangeBundle(small.ws, smallerBundle(pages, kept.flatMap((s) => s.content))));
  await expectSameAsSmaller(b, small, "(i) what a bundle of the segments kept leaves");
  // (iii) what the person is told: the outcome kept for the screen says part was taken (the screen that words it comes with the transport; the code `bundle_refused_in_part` has its sentence in the frontend, in both languages)
  expect(await outcomeOf(b)).toMatchObject({ code: one, part: true, again: false });
  // (ii) `have` did not move; offered again, refused again, nothing more taken
  const left = await nodeLocalOf(b);
  expect(left.origins, "(ii) have").toEqual(before.origins);
  expect(left.inbox, "the inbox is empty").toEqual([]);
  // refused again (at its rehearsal, or once the segments before it are taken again: they change nothing)
  expect([one, "bundle_refused_in_part"], "(ii) offered again").toContain(await run({ limits: { rows: 1, bytes: 4 * 1024 * 1024 } }));
  await expectSameAsSmaller(b, small, "(ii) nothing more after the second try");
  expect((await nodeLocalOf(b)).origins, "(ii) have, after the second try").toEqual(before.origins);
  // (iv) the sender drops what was refused; a save on this node, the bundle it sends, and the sender's next bundle all go on: the two nodes end the same
  await how.fix();
  const own = randomUUID();
  await onNode(b.node, () => b.call("POST", "/api/nodes", { id: own, title: "written after the refusal", markdown: "", space_id: b.space }));
  await admit(a, b);
  const back = await pagesFor(b, a);
  await onNode(a.node, () => applyChangeBundle(a.ws, bundleOf(back)));
  expect(await onNode(a.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [own])).rows.length), "(iv) the node's own write reached the other").toBe(1);
  const next = await pagesFor(a, b);
  await onNode(b.node, () => receiveChangeBundle(b.ws, next, { limits: { rows: 1, bytes: 4 * 1024 * 1024 } }));
  await expectSame(b, a, "(iv) the next bundle");
}

/** The bundle of `pages` with only `items`: what (i) compares against. What it holds of the sender stays where it was (`upTo` at the bundle's base), as on the node
 *  that kept those segments: a smaller bundle vouches only for what it brings, and the rest reaches the copy by the next exchange. */
const smallerBundle = (pages: ChangeBundlePage[], items: ChangeBundle["items"]): ChangeBundle => {
  const whole = bundleOf(pages);
  const upTo = Object.fromEntries(Object.entries(whole.upTo).map(([label, of]) =>
    [label, Object.fromEntries(Object.entries(of).map(([origin, n]) => [origin, Math.min(n, whole.base[label]?.[origin] ?? 0)]))]));
  // the versions of a bundle taken in segments come after every segment of rows (spine/stampedImport.ts takeInbox): a bundle refused part way took none of them
  return { ...whole, upTo, items, history: [] };
};

/** (i): the node that kept some segments of a refused bundle, against a copy that took only those segments in one piece. Rows, stamps and heads (expectSame), and what
 *  is node-local (nodeLocalOf: derived data, structure log, inbox, `have`) are the same, but for one thing that differs by construction and does no harm,
 *  the clock: the node caught up with the highest reading of the whole bundle when it planned it, the refused segment's included; a clock only goes forward, and that
 *    reading passed assertForeignClockWithinBound, so it is what taking any bundle with that reading leaves. */
async function expectSameAsSmaller(b: Peer, small: Peer, label: string): Promise<void> {
  await expectSame(b, small, label);
  const [got, want] = [await nodeLocalOf(b), await nodeLocalOf(small)];
  expect({ ...got, clock: undefined }, label).toEqual({ ...want, clock: undefined });
}

describe.runIf(isTestDb)("what the rehearsal cannot see: refused once an earlier segment is in (pinned as it is)", () => {
  /** Two new notes of the bundle that clash on a unique key no source declares (a node of another version has it; an honest node of the same version cannot make
   *  such a bundle: its own database would have refused the second note). Each rehearsed alone passes; the second is refused when the first is in. */
  it("two rows of the bundle in two segments clash on a key no source declares: the first segment stays, (i)–(iv) hold", async () => {
    const { a, b } = await twoPeers();
    await onNode(b.node, () => q(`CREATE UNIQUE INDEX test_inbox_twin_uq ON content_nodes (workspace_id, title) WHERE title = 'Twin'`));
    await onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: "a0000000-0000-4000-8000-0000000000c1", title: "Twin", markdown: "", space_id: a.space });
      for (let i = 0; i < 3; i++) await a.call("POST", "/api/nodes", { id: `a000000${i + 2}-0000-4000-8000-0000000000c1`, title: `between ${i}`, markdown: "", space_id: a.space });
      await a.call("POST", "/api/nodes", { id: "a0000009-0000-4000-8000-0000000000c1", title: "Twin", markdown: "", space_id: a.space });
    });
    const pages = await pagesFor(a, b);
    const whole = await copyOf(b, "b-whole");
    const one = await onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))).then(() => "taken", (e: unknown) => (e as { code?: string }).code ?? String(e));
    expect(one).toBe("bundle_unique_clash");
    await expectLeftAsASmallerBundle(b, a, pages, (options) => onNode(b.node, () => receiveChangeBundle(b.ws, pages, options)).then(() => "taken", (e: unknown) => (e as { code?: string }).code ?? String(e)), one,
      { fix: () => onNode(a.node, async () => { await a.call("PATCH", "/api/nodes/a0000009-0000-4000-8000-0000000000c1", { title: "Twin no more" }); }) });
  }, 300_000);

  /** A segment that leans on an earlier one (a child under a parent the bundle makes) and is refused for its own sake (its title clashes with a note here on a key no
   *  source declares): its rehearsal without the parent proves nothing, so the parent's segment is taken before the child's is refused. */
  it("a segment that leans on an earlier one and is refused for its own sake: the earlier segment stays, (i)–(iv) hold", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: "b0000000-0000-4000-8000-0000000000d1", title: "Taken here", markdown: "", space_id: a.space }));
    const first = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(first)));
    await onNode(b.node, () => q(`CREATE UNIQUE INDEX test_inbox_taken_uq ON content_nodes (workspace_id, title) WHERE title = 'Taken here'`));
    const parent = "b0000001-0000-4000-8000-0000000000d1";
    await onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: parent, title: "New parent", markdown: "", space_id: a.space });
      await a.call("POST", "/api/nodes", { id: "b0000002-0000-4000-8000-0000000000d1", title: "Taken here", markdown: "", parent_id: parent });
    });
    const pages = await pagesFor(a, b);
    const whole = await copyOf(b, "b-whole");
    const one = await onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))).then(() => "taken", (e: unknown) => (e as { code?: string }).code ?? String(e));
    expect(one).toBe("bundle_unique_clash");
    const leaning: boolean[] = [];
    await expectLeftAsASmallerBundle(b, a, pages, (options) => onNode(b.node, () => receiveChangeBundle(b.ws, pages, { ...options, rehearsal: { ...options?.rehearsal, refused: async (_n, leans) => { leaning.push(leans); } } }))
      .then(() => "taken", (e: unknown) => (e as { code?: string }).code ?? String(e)), one,
      { fix: () => onNode(a.node, async () => { await a.call("PATCH", "/api/nodes/b0000002-0000-4000-8000-0000000000d1", { title: "Taken there" }); }) });
    expect(leaning.length > 0 && leaning.every((l) => l), "the child's rehearsal was refused, and the child's segment leans on the parent's").toBe(true);
  }, 300_000);
});

describe.runIf(isTestDb)("the timer and a bundle being taken", () => {
  /** The timer (server.ts, every five minutes) leaves alone a bundle this process is taking: it does not take over the plan (its token) or rehearse it again. */
  it("a run of the timer while a bundle is planned, rehearsed or taken changes nothing of it: each segment rehearsed once, taken once, as one piece", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 6; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `timed ${i}`, markdown: `text ${i}`, space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    const timer: unknown[] = [];
    const rehearsed: number[] = [];
    await withNowAt(now, () => onNode(b.node, () => receiveChangeBundle(b.ws, pages, {
      limits: { rows: 2, bytes: 4 * 1024 * 1024 },
      afterPlanStep: async () => { timer.push(...await resumeChangeBundles()); },
      rehearsal: { around: async () => { timer.push(...await resumeChangeBundles()); }, before: async (n) => { rehearsed.push(n); } },
      afterSegment: async () => { timer.push(...await resumeChangeBundles()); },
    })));
    expect(timer, "the timer took nothing over").toEqual([]);
    expect(rehearsed, "each segment rehearsed once").toEqual([...new Set(rehearsed)]);
    await expectBitIdentical(b, whole, "the timer ran while it was taken");
  }, 300_000);

  /** Pages that come one request at a time (the transport, batch 9): between two of them nothing of this process is taking the bundle. The timer waits for the rest
   *  while the sender was heard from lately (PAGE_WAIT_MS after the last page), and gives the bundle up after that; at start-up it is given up at once. */
  it("a bundle whose pages are still coming in is not given up by the timer until its sender has been quiet for a while", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 8; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `paged ${i}`, markdown: "x".repeat(400), space_id: a.space }); });
    const pages = await pagesFor(a, b, 2_000);
    expect(pages.length, "more than one page").toBeGreaterThan(1);
    const now = Date.now();
    await withNowAt(now, () => onNode(b.node, () => withEventTransaction(b.ws, () => putInboxPage(b.ws, pages[0]!, false))));
    expect(await withNowAt(now + 60_000, () => onNode(b.node, () => resumeChangeBundles())), "a minute later: waits").toEqual([]);
    expect((await nodeLocalOf(b)).inbox.length, "the page is kept").toBeGreaterThan(0);
    expect((await withNowAt(now + 11 * 60_000, () => onNode(b.node, () => resumeChangeBundles()))).map((r) => [r.outcome, r.code]), "quiet for eleven minutes: given up")
      .toEqual([["given up", "bundle_page_missing"]]);
    expect((await nodeLocalOf(b)).inbox).toEqual([]);
  }, 300_000);
});

describe.runIf(isTestDb)("a save on this node between the rehearsal and a segment", () => {
  /** Two honest nodes of one version save the same things while the receiver takes the bundle: after the rehearsal and before their segment the receiver puts the same
   *  note under the same parent as a pointer (note_pointers is unique on parent and target; the pointer's id is derived from the two, so both nodes make the same row and
   *  it is one unit with two heads, not a clash) and makes a note with the title of a note of the bundle in the same space (the slug index; the slugs settle as in one
   *  piece: spine/noteSlugs.ts). Pinned as it is: nothing is refused, and the two nodes end the same once they have exchanged both ways. */
  it("the same pointer and a note of the same title saved here through the API while the bundle is taken: taken, and both nodes end the same", async () => {
    const { a, b } = await twoPeers();
    const parent = "c0000000-0000-4000-8000-0000000000e1", target = "c0000001-0000-4000-8000-0000000000e1";
    await onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: parent, title: "Pointer parent", markdown: "", space_id: a.space });
      await a.call("POST", "/api/nodes", { id: target, title: "Pointer target", markdown: "", space_id: a.space });
    });
    const first = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(first)));
    await onNode(a.node, async () => {
      for (let i = 0; i < 4; i++) await a.call("POST", "/api/nodes", { id: `c000001${i}-0000-4000-8000-0000000000e1`, title: `before the pointer ${i}`, markdown: "", space_id: a.space });
      await a.call("POST", "/api/pointers", { target_id: target, parent_id: parent, display_prefix: "see" });
      await a.call("POST", "/api/nodes", { id: "c0000020-0000-4000-8000-0000000000e1", title: "Same title", markdown: "from A", space_id: a.space });
    });
    const pages = await pagesFor(a, b);
    let saved = false;
    const code = await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 }, rehearsal: {
      around: async (when) => {
        if (when !== "end") return;
        await b.call("POST", "/api/pointers", { target_id: target, parent_id: parent, display_prefix: "here" });
        await b.call("POST", "/api/nodes", { id: "c0000021-0000-4000-8000-0000000000e1", title: "Same title", markdown: "from B", space_id: b.space });
        saved = true;
      },
    } })).then(() => "taken", (e: unknown) => (e as { code?: string }).code ?? String(e));
    expect(saved, "the saves went through, in the window").toBe(true);
    expect(code).toBe("taken");
    await admit(a, b);
    const back = await pagesFor(b, a);
    await onNode(a.node, () => applyChangeBundle(a.ws, bundleOf(back)));
    const forth = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(forth)));
    await expectSame(b, a, "both ways");
  }, 300_000);
});

describe.runIf(isTestDb)("a second call while a bundle is taken", () => {
  /** Another sender, or the same request sent again after a timeout, while this process takes a bundle into the same workspace: answered `peer_busy`, nothing of the
   *  first taking touched; and the first call still counts as taking it, so the timer does not take it over afterwards. */
  it("while its segments are taken: the second call is peer_busy, and the timer still leaves the first alone", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 6; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `twice ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    const second: string[] = [], timer: unknown[] = [];
    await withNowAt(now, () => onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 }, afterSegment: async (n) => {
      if (n !== 1) return;
      second.push(await receiveChangeBundle(b.ws, pages).then(() => "taken", (e: unknown) => (e as { code?: string }).code ?? String(e)));
      timer.push(...await resumeChangeBundles());
    } })));
    expect(second).toEqual(["peer_busy"]);
    expect(timer, "the timer took nothing over after the second call ended").toEqual([]);
    await expectBitIdentical(b, whole, "a second call while it was taken");
  }, 300_000);

  /** The same pages again while the first call plans and rehearses: refused before it reaches the plan, so the plan's token stays the first call's and no segment is
   *  rehearsed twice. */
  it("while it is rehearsed: the same pages again are peer_busy, and every segment is rehearsed once", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 6; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `again ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const second: string[] = [], rehearsed: number[] = [];
    await onNode(b.node, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 2, bytes: 4 * 1024 * 1024 }, rehearsal: {
      around: async (when) => { if (when === "start") second.push(await receiveChangeBundle(b.ws, pages).then(() => "taken", (e: unknown) => (e as { code?: string }).code ?? String(e))); },
      before: async (n) => { rehearsed.push(n); },
    } }));
    expect(second).toEqual(["peer_busy"]);
    expect(rehearsed, "each segment rehearsed once").toEqual([...new Set(rehearsed)]);
    expect((await nodeLocalOf(b)).inbox, "taken to the end").toEqual([]);
  }, 300_000);
});

describe.runIf(isTestDb)("a request while the timer goes on with an inbox", () => {
  /** The timer owns the inbox it goes on with as a request does (stampedImport.ts receivingHere): the same pages offered while it plans are `peer_busy`, so the
   *  timer's plan keeps its token, every segment is taken once, and the bundle ends as one piece. */
  it("the same pages while the timer plans them: peer_busy; the timer takes the bundle, once, as one piece", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 6; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `timer ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    // the pages are in (the request that brought them ended without planning: the process died), the timer goes on with them
    await onNode(b.node, async () => { for (const page of pages) await withEventTransaction(b.ws, () => putInboxPage(b.ws, page, false)); });
    const second: string[] = [];
    let once = false;
    const timer = await withNowAt(now, () => onNode(b.node, () => resumeChangeBundles({ startup: true, afterPlanStep: async () => {
      if (once) return;
      once = true;
      second.push(await receiveChangeBundle(b.ws, pages).then(() => "taken", (e: unknown) => (e as { code?: string }).code ?? String(e)));
    } })));
    expect(second).toEqual(["peer_busy"]);
    expect(timer.map((r) => r.outcome), "the timer took it to the end").toEqual(["taken"]);
    await expectBitIdentical(b, whole, "a request while the timer planned");
  }, 300_000);
});

describe.runIf(isTestDb)("a failure without a refusal while planning, and other workspaces", () => {
  /** A failure that happens every time the bundle is planned (here thrown while its plan is written: what a statement that always times out would do) counts as an attempt,
   *  as a segment's does: after five the inbox is given up, nothing of it taken. And an inbox that keeps failing does not keep the next workspace's waiting. */
  it("fails five times while planning: given up, nothing taken; a second workspace's inbox is gone on with all the same", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 3; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `unplanned ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const before = await nodeLocalOf(b);
    await onNode(b.node, async () => {
      for (const page of pages) await withEventTransaction(b.ws, () => putInboxPage(b.ws, page, false));
    });
    // a second workspace on the same node with an inbox of its own (a header whose pages never came)
    const other = await onNode(b.node, async () => {
      const ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('second', $1) RETURNING id::text`, [`second-${randomUUID()}`])).rows[0]!.id;
      const header = (await q<{ content: unknown }>(`SELECT content FROM sync_inbox WHERE workspace_id = $1 AND kind = 'header'`, [b.ws])).rows[0]!.content as Record<string, unknown>;
      await q(`INSERT INTO sync_inbox (workspace_id, kind, n, content) VALUES ($1, 'header', 0, $2::jsonb)`, [ws, JSON.stringify({ ...header, bundle: { ...(header.bundle as object), workspaceId: ws } })]);
      return ws;
    });
    const runs: Array<Awaited<ReturnType<typeof resumeChangeBundles>>> = [];
    const fails = async (step: string) => { if (step.startsWith("segment")) throw new Error("canceling statement due to statement timeout"); };
    for (let i = 0; i < 4; i++) runs.push(await onNode(b.node, () => resumeChangeBundles({ startup: true, afterPlanStep: fails })));
    expect(runs[0]!.find((r) => r.workspaceId === b.ws)?.outcome, "the first run: a failure, counted").toBe("failed");
    expect(runs[0]!.find((r) => r.workspaceId === other)?.outcome, "the other workspace is gone on with in the same run").toBe("given up");
    expect((await nodeLocalOf(b)).inbox.length, "still there after four").toBeGreaterThan(0);
    runs.push(await onNode(b.node, () => resumeChangeBundles({ startup: true, afterPlanStep: fails })));
    expect((await nodeLocalOf(b)).inbox, "given up after the fifth").toEqual([]);
    expect(await outcomeOf(b)).toMatchObject({ code: "inbox_attempts_spent", part: false, again: true });
    const after = await nodeLocalOf(b);
    expect({ ...after, clock: undefined, inbox: undefined }, "nothing of it taken").toEqual({ ...before, clock: undefined, inbox: undefined });
  }, 300_000);

  /** The other way round: the workspace that fails is another one, and this one's bundle is taken to the end in the same run of the timer. */
  it("another workspace's inbox fails while it is planned (a database error there): reported as failed; this workspace's bundle is taken in the same run, as one piece", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => { for (let i = 0; i < 4; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `taken ${i}`, markdown: "", space_id: a.space }); });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    await onNode(b.node, async () => { for (const page of pages) await withEventTransaction(b.ws, () => putInboxPage(b.ws, page, false)); });
    // a second workspace with an inbox of its own, every write of which fails in the database (as a full disk or a broken row would): no refusal
    const other = await onNode(b.node, async () => {
      const ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('second', $1) RETURNING id::text`, [`second-${randomUUID()}`])).rows[0]!.id;
      const header = (await q<{ content: Record<string, unknown> }>(`SELECT content FROM sync_inbox WHERE workspace_id = $1 AND kind = 'header'`, [b.ws])).rows[0]!.content;
      await q(`INSERT INTO sync_inbox (workspace_id, kind, n, content) VALUES ($1, 'header', 0, $2::jsonb)`, [ws, JSON.stringify({ ...header, bundle: { ...(header.bundle as object), workspaceId: ws } })]);
      await q(`CREATE FUNCTION test_inbox_fails() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.workspace_id = '${ws}'::uuid THEN RAISE EXCEPTION 'could not write: disk full'; END IF; RETURN NEW; END $$`);
      await q(`CREATE TRIGGER test_inbox_fails BEFORE UPDATE ON sync_inbox FOR EACH ROW EXECUTE FUNCTION test_inbox_fails()`);
      return ws;
    });
    const run = await withNowAt(now, () => onNode(b.node, () => resumeChangeBundles({ startup: true })));
    expect(run.find((r) => r.workspaceId === other)?.outcome, "the other workspace: a failure that is no refusal").toBe("failed");
    expect(run.find((r) => r.workspaceId === b.ws)?.outcome, "this workspace: taken in the same run").toBe("taken");
    await onNode(b.node, async () => { await q(`DROP TRIGGER test_inbox_fails ON sync_inbox`); await q(`DROP FUNCTION test_inbox_fails()`); });
    await expectBitIdentical(b, whole, "taken while another workspace failed");
  }, 300_000);
});

describe.runIf(isTestDb)("a tag of the same name made on both nodes", () => {
  /** Two live tags of one name under one parent under two ids (two people's, or a node whose derived id was taken made one under a random id, as the ids
   *  given here stand for): the join keeps both (issue #2562, migration 311: the unique index that refused the segment is gone; which is called 「期中考 (2)」 is a
   *  view, services/tagShownNames.ts). The receiver makes its tag through the API before the bundle; one piece and segments take it alike. */
  it("made here under another id before the bundle: taken, in one piece and in segments, both tags kept", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => {
      for (let i = 0; i < 3; i++) await a.call("POST", "/api/nodes", { id: `e000000${i}-0000-4000-8000-0000000000a7`, title: `before the tag ${i}`, markdown: "", space_id: a.space });
      await a.call("POST", "/api/tags", { name: "期中考", id: "f0000000-0000-4000-8000-0000000000a7" });
    });
    await onNode(b.node, () => b.call("POST", "/api/tags", { name: "期中考", id: "f0000001-0000-4000-8000-0000000000a7" }));
    const pages = await pagesFor(a, b);
    const inSegments = await copyOf(b, "b-segments");
    const now = Date.now();
    await withNowAt(now, () => onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(pages))));
    await withNowAt(now, () => onNode(inSegments.node, () => receiveChangeBundle(inSegments.ws, pages, { limits: { rows: 1, bytes: 4 * 1024 * 1024 } })));
    for (const p of [b, inSegments]) {
      const tags = await onNode(p.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title = '期中考' AND deleted_at IS NULL ORDER BY id`, [p.ws])).rows.map((r) => r.id));
      expect(tags, p.name).toEqual(["f0000000-0000-4000-8000-0000000000a7", "f0000001-0000-4000-8000-0000000000a7"]);
    }
    await expectBitIdentical(inSegments, b, "segments and one piece");
  }, 300_000);

  /** The same, but the receiver's tag is made through the API while the bundle is taken in segments: after the rehearsal, before the segment that brings the
   *  sender's 「期中考」 (the window a large bundle leaves open, README 「接上傳輸前必須完成」). That segment used to be refused at the unique index (the segments
   *  before it kept); now it is taken, both tags are kept, and the two nodes end the same after the next exchange. */
  it("made here through the API while the bundle is taken in segments: every segment taken, both tags kept, the two nodes the same", async () => {
    const { a, b } = await twoPeers();
    await onNode(a.node, async () => {
      for (let i = 0; i < 3; i++) await a.call("POST", "/api/nodes", { id: `e100000${i}-0000-4000-8000-0000000000a7`, title: `before the tag ${i}`, markdown: "", space_id: a.space });
      await a.call("POST", "/api/tags", { name: "期中考", id: "f1000000-0000-4000-8000-0000000000a7" });
    });
    const pages = await pagesFor(a, b);
    let madeInWindow = false;
    await onNode(b.node, () => receiveChangeBundle(b.ws, pages, {
      limits: { rows: 1, bytes: 4 * 1024 * 1024 },
      rehearsal: { around: async (when) => {
        if (when !== "end" || madeInWindow) return;
        madeInWindow = true;
        await b.call("POST", "/api/tags", { name: "期中考", id: "f1000001-0000-4000-8000-0000000000a7" });
      } },
    }));
    expect(madeInWindow, "the tag was made between the rehearsal and the segments").toBe(true);
    const live = (p: Peer) => onNode(p.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title = '期中考' AND deleted_at IS NULL ORDER BY id`, [p.ws])).rows.map((r) => r.id));
    expect(await live(b), "B: both").toEqual(["f1000000-0000-4000-8000-0000000000a7", "f1000001-0000-4000-8000-0000000000a7"]);
    expect(((await outcomeOf(b)) as { part?: boolean } | null)?.part ?? false, "nothing refused").toBe(false);
    await admit(a, b);
    const back = await pagesFor(b, a);
    await onNode(a.node, () => applyChangeBundle(a.ws, bundleOf(back)));
    const next = await pagesFor(a, b);
    await onNode(b.node, () => receiveChangeBundle(b.ws, next, { limits: { rows: 1, bytes: 4 * 1024 * 1024 } }));
    expect(await live(a), "A: both").toEqual(await live(b));
    await expectSame(b, a, "after the next exchange");
  }, 300_000);

  /** The same two tags made apart by one person, before any exchange (issue #2553, the owner's rule of 2026-12-09): a tag's id is its place, name and
   *  maker (derivedIdName.tag), so both nodes made ONE row, and the bundle is taken, in one piece and in segments alike, with one tag on the receiver.
   *  Was `it.fails` (bundle_unique_clash for every bundle) while tags had random ids. The rest of the rule: stampedSameNameTags.integration.test.ts. */
  it("made on both nodes before they exchange: the bundle is taken, in one piece and in segments, and the two are one tag", async () => {
    const { a, b } = await twoPeers();
    const madeA = await onNode(a.node, () => a.call("POST", "/api/tags", { name: "期中考" })) as { id: string };
    const madeB = await onNode(b.node, () => b.call("POST", "/api/tags", { name: "期中考" })) as { id: string };
    expect(madeB.id, "one id on both nodes").toBe(madeA.id);
    const pages = await pagesFor(a, b);
    const inSegments = await copyOf(b, "b-segments");
    const now = Date.now();
    await withNowAt(now, () => onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(pages))));
    await withNowAt(now, () => onNode(inSegments.node, () => receiveChangeBundle(inSegments.ws, pages, { limits: { rows: 1, bytes: 4 * 1024 * 1024 } })));
    for (const p of [b, inSegments]) {
      const tags = await onNode(p.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title = '期中考' AND deleted_at IS NULL`, [p.ws])).rows.map((r) => r.id));
      expect(tags, p.name).toEqual([madeA.id]);
    }
    await expectBitIdentical(inSegments, b, "segments and one piece");
  }, 300_000);
});

describe.runIf(isTestDb)("people and AI operators in a bundle taken in segments (migration 237)", () => {
  /** A bundle taken in segments checks its actors on the whole bundle when it is planned, before its first segment (stampedImport.ts checkBundleAgainstNode, the
   *  check one piece makes too): a person with a sign-in link written by a device, in the bundle's last segment, is refused and nothing of the bundle is taken. */
  it("the main server refuses, before any segment, a person with a sign-in link a device wrote (bundle_actors_not_from_centre); nothing is written", async () => {
    const { a, b } = await twoPeers();
    await admit(a, b);
    const ai = randomUUID();
    await onNode(a.node, () => withTransaction(() => withEventTransaction(a.ws, async () => {
      await stampTransaction(a.ws, a.owner.id, { system: false, notAPerson: false });
      await q(`INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Made on the centre', 'agent')`, [ai, a.ws]);
    })));
    const made = await pagesFor(a, b);
    await onNode(b.node, () => applyChangeBundle(b.ws, bundleOf(made)));
    // the device's notes, then (changed in flight, as a device whose own refusal is gone could send it) a person with a sign-in link under the number of one of them
    await onNode(b.node, async () => { for (let i = 0; i < 4; i++) await b.call("POST", "/api/nodes", { id: randomUUID(), title: `on the device ${i}`, markdown: "", space_id: b.space }); });
    const pages = await pagesFor(b, a);
    type Row = Extract<ChangeBundle["items"][number], { kind: "row" }>;
    const own = pages.flatMap((p) => p.items).filter((i): i is Row => i.kind === "row" && i.table === "content_nodes").flatMap((r) => r.stamps).find((st) => st.field === "*")!;
    const row = structuredClone(bundleOf(made).items.find((i): i is Row => i.kind === "row" && i.table === "actors" && i.stamps[0]!.rowKey === ai)!);
    const person = randomUUID();
    for (const st of row.stamps) Object.assign(st, { rowKey: person, origin: own.origin, seq: own.seq, wall: own.wall, counter: own.counter, author: own.author, device: own.device });
    Object.assign(row.values, { id: person, name: "Signs in", type: "human", external_id: "link-made-on-a-device" });
    pages.at(-1)!.items.push(row);
    // that write's count of parts (migration 260) says the person's stamps too, so the door's count is not what refuses it (A holds nothing of that write yet)
    const ofIt = pages.flatMap((p) => p.items).flatMap((i) => (i.kind === "row" ? i.stamps : [i.stamp])).flatMap((x) => [x, ...x.heads]).filter((w) => w.origin === own.origin && w.seq === own.seq);
    for (const w of ofIt) w.parts = ofIt.length;
    const before = await copyOf(a, "a-before");
    const code = await onNode(a.node, () => receiveChangeBundle(a.ws, pages, { limits: { rows: 1, bytes: 4 * 1024 * 1024 } })).then(() => "taken", (e: unknown) => (e as { code?: string }).code);
    expect(code).toBe("bundle_actors_not_from_centre");
    expect((await onNode(a.node, () => q(`SELECT 1 FROM actors WHERE id = $1`, [person]))).rows).toHaveLength(0);
    await expectBitIdentical(a, before, "nothing of the bundle taken");
    // and in one piece, the same refusal (the one check both ways make)
    expect(await onNode(before.node, () => applyChangeBundle(before.ws, bundleOf(pages))).then(() => "taken", (e: unknown) => (e as { code?: string }).code)).toBe(code);
  }, 300_000);
});

describe.runIf(isTestDb)("notes made again over a delete this node had not seen, taken in segments", () => {
  /** A note this node holds alive, made again over a delete it had not seen, is a new generation (permanent-delete redesign §2.2): what this node wrote on the first
   *  one does not come back on the second, and nothing is sent again. Taken in segments, the result is the one piece's whichever segment the process died after. */
  it("two of them far apart in the bundle, each with a value this node wrote on it: killed after every segment, each run ends bit-identical to one piece", async () => {
    const { a, b } = await twoPeers();
    // the plan orders a bundle's rows by their keys: the two notes at either end, the fillers between them
    const x1 = "00000001-0000-4000-8000-0000000000b1", x2 = "fffffff1-0000-4000-8000-0000000000b1";
    await onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: x1, title: "X1", markdown: "first one", space_id: a.space });
      await a.call("POST", "/api/nodes", { id: x2, title: "X2", markdown: "first two", space_id: a.space });
    });
    await exchange(a, b);
    // B's writes on both notes, which A never sees before it deletes them for good
    await onNode(b.node, async () => {
      for (const [x, v] of [[x1, "one"], [x2, "two"]] as const) {
        await b.call("PATCH", `/api/nodes/${x}`, { markdown: `B's edit ${v}` });
        await b.call("PUT", `/api/nodes/${x}/attributes/colour`, { value: v });
      }
    });
    const remake = (x: string, title: string) => onNode(a.node, async () => {
      await a.call("DELETE", `/api/nodes/${x}`);
      const plan = (await a.call("GET", `/api/nodes/${x}/purge-preview`)) as { ids: string[] };
      await a.call("POST", `/api/nodes/${x}/purge`, { expected_ids: plan.ids });
      await a.call("POST", "/api/nodes", { id: x, title, markdown: "again", space_id: a.space });
    });
    await remake(x1, "X1 again");
    await onNode(a.node, async () => { for (let i = 0; i < 20; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `filler ${i}`, markdown: "", space_id: a.space }); });
    await remake(x2, "X2 again");
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    const one = await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    expect(one.rejected).toEqual([]);
    const colours = await onNode(whole.node, async () => (await q<{ n: string }>(`SELECT count(*)::text AS n FROM node_attributes WHERE node_id = ANY($1::uuid[]) AND key = 'colour'`, [[x1, x2]])).rows[0]!.n);
    expect(colours, "what B wrote on the first generation is not on the second").toBe("0");
    const probe = await copyOf(b, "b-probe");
    let segmentOf = new Map<string, number>();
    const taken = await withNowAt(now, () => onNode(probe.node, () => receiveChangeBundle(probe.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 }, afterSegment: async (n) => {
      if (n !== 0) return;
      const plan = (await q<{ n: number; content: ChangeBundle["items"] }>(`SELECT n, content FROM sync_inbox WHERE workspace_id = $1 AND kind = 'segment' ORDER BY n`, [probe.ws])).rows;
      segmentOf = new Map(plan.flatMap((seg) => seg.content.flatMap((i) => (i.kind === "row" ? i.stamps : [i.stamp]).map((st) => [st.rowKey, seg.n] as const))));
    } })));
    const segments = taken.segments;
    expect(segmentOf.get(x1), "the two notes are in different segments").not.toBe(segmentOf.get(x2));
    await expectBitIdentical(probe, whole, "not killed");
    for (let k = 0; k <= segments; k++) {
      const run = await copyOf(b, `b-${k}`);
      await withNowAt(now, () => takeKilled(run, pages, 4, k));
      await expectBitIdentical(run, whole, `killed after segment ${k} of ${segments}`);
      await run.node!.close();
    }
  }, 900_000);

  /** A row that hangs on the note made again and comes in a later segment than the note (a pointer at it from a note whose key sorts last): it is made on the new
   *  generation in one piece and in segments alike, and what B wrote on the first generation is not. */
  it("a row hanging on it arrives in a later segment than the note: killed after every segment, each run ends bit-identical to one piece", async () => {
    const { a, b } = await twoPeers();
    const x = "00000002-0000-4000-8000-0000000000b2", parent = "fffffff2-0000-4000-8000-0000000000b2";
    await onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: x, title: "X", markdown: "first", space_id: a.space });
      await a.call("POST", "/api/nodes", { id: parent, title: "P", markdown: "", space_id: a.space });
    });
    await exchange(a, b);
    // B's value on X, which A never sees before it deletes X for good
    await onNode(b.node, () => b.call("PUT", `/api/nodes/${x}/attributes/colour`, { value: "B's" }));
    await onNode(a.node, async () => {
      await a.call("DELETE", `/api/nodes/${x}`);
      const plan = (await a.call("GET", `/api/nodes/${x}/purge-preview`)) as { ids: string[] };
      await a.call("POST", `/api/nodes/${x}/purge`, { expected_ids: plan.ids });
      await a.call("POST", "/api/nodes", { id: x, title: "X again", markdown: "again", space_id: a.space });
      for (let i = 0; i < 12; i++) await a.call("POST", "/api/nodes", { id: randomUUID(), title: `filler ${i}`, markdown: "", space_id: a.space });
      await a.call("POST", "/api/pointers", { target_id: x, parent_id: parent });
    });
    const pages = await pagesFor(a, b);
    const now = Date.now();
    const whole = await copyOf(b, "b-whole");
    const one = await withNowAt(now, () => onNode(whole.node, () => applyChangeBundle(whole.ws, bundleOf(pages))));
    expect(one.rejected).toEqual([]);
    const probe = await copyOf(b, "b-probe");
    let segmentOf = new Map<string, number>();
    const taken = await withNowAt(now, () => onNode(probe.node, () => receiveChangeBundle(probe.ws, pages, { limits: { rows: 4, bytes: 4 * 1024 * 1024 }, afterSegment: async (n) => {
      if (n !== 0) return;
      const plan = (await q<{ n: number; content: ChangeBundle["items"] }>(`SELECT n, content FROM sync_inbox WHERE workspace_id = $1 AND kind = 'segment' ORDER BY n`, [probe.ws])).rows;
      segmentOf = new Map(plan.flatMap((seg) => seg.content.flatMap((i) => (i.kind === "row" ? [[`${i.table}${i.stamps[0]!.rowKey}`, seg.n] as const] : []))));
    } })));
    const pointerSegment = [...segmentOf].find(([k]) => k.startsWith("note_pointers"))?.[1];
    expect(pointerSegment, "the pointer comes after the note").toBeGreaterThan(segmentOf.get(`content_nodes${x}`) ?? Infinity);
    await expectBitIdentical(probe, whole, "not killed");
    for (let k = 0; k <= taken.segments; k++) {
      const run = await copyOf(b, `b-${k}`);
      await withNowAt(now, () => takeKilled(run, pages, 4, k));
      await expectBitIdentical(run, whole, `killed after segment ${k} of ${taken.segments}`);
      await run.node!.close();
    }
  }, 900_000);
});
