// `saw` worked out from a column a foreign key emptied (proposal own-node-transport-2026-11-22 §4.2 item 14; README "接上傳輸前必須完成"): a review's worry, with no
// counterexample found in PR #1853. Here three nodes write at random (notes made under others, moved, trashed, deleted for good while another node writes under them,
// made again, and the other tables), exchange in random pairs, and settle. The property on every node: the same stamps with the same `saw` (a local write on an emptied
// column computes its `saw` from what the node holds: the kept id on the stamp, not the empty column), the same heads with theirs, one more round stores nothing, a full
// resend stores nothing and nothing is refused. A fresh seed each run (ONDEN_SAW_SEED replays one); a red from a new seed is a finding, not a flake.
// A parent deleted for good and made again under its id before a child under it arrives somewhere (seeds 989453, 431709, 612037, 612061; issue #2547): the child
// stays at the top on every node (migration 297), and every note's parent, the one it shows and the one its write named, is compared on the three nodes too.
// A red prints what each node holds that the other does not (whatDiffers), every unit of it, not the cut assertion message.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { liveNodeSql } from "../spine/nodeSql.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { inSeedOrder } from "./helpers/distSim/rng.js";
import { ALL_TABLES, bundleFor, nodeIdOf, take, exchange, makeRng, peerStateOf, resendAll, resetRowTurns, threePeers, writeAsOwner, writeFor, type Peer } from "./helpers/stampedBundleWorld.js";
import { readTagCatalog } from "../services/tagCatalog.js";
import { tagIdForWrittenName } from "../services/tagHierarchy.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";
import { fixedCase, seedFrom } from "./helpers/propsConfig.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const BASE = seedFrom("ONDEN_SAW_SEED");
// the generator's row kinds take turns per peer NAME across tests (helpers/stampedBundleWorld.ts ROW_TURNS): forgotten before each test, so a seed draws the
// same writes whatever ran before it in this file and a red replays alone (seeds 548460 and 617287 went red after other tests and green alone before this)
beforeEach(() => resetRowTurns());
/** Every carried stamp and head of the workspace the owner's scope holds, with its saw and meta, byte for byte (stampedBundleWorld peerStateOf: the rows of spaces the
 *  owner is not a member of never travel). The values are compared by the ending (helpers/stampedEnding.ts), the parents a note shows by `parentsOf`. */
const sawsOf = async (p: Peer) => { const st = await peerStateOf(p); return [JSON.stringify(st.stamps), JSON.stringify(st.heads)]; };
/** Every note's parent on `p`: the one it shows (parent_id, no unit: derived on each node, migration 297) and the one its write named (written_parent_id, the unit). */
const parentsOf = (p: Peer) => onNode(p.node, async () => new Map((await q<{ id: string; r: string }>(
  `SELECT id::text, COALESCE(parent_id::text, '-') || ' ' || COALESCE(written_parent_id::text, '-') AS r FROM content_nodes WHERE workspace_id = $1`, [p.ws])).rows.map((x) => [x.id, x.r] as const)));
/** The stamps and heads one node holds and the other does not, each in full: what a red says (the assertion's own message cuts them). Empty when they agree. */
function whatDiffers(of: [string, string], against: [string, string]): string {
  const only = (x: string, y: string) => { const ys = new Set((JSON.parse(y) as unknown[]).map((v) => JSON.stringify(v))); return (JSON.parse(x) as unknown[]).map((v) => JSON.stringify(v)).filter((v) => !ys.has(v)); };
  const parts = (["stamps", "heads"] as const).flatMap((what, i) => [[`${what} only here`, only(of[i]!, against[i]!)], [`${what} only on the other`, only(against[i]!, of[i]!)]] as const).filter(([, l]) => l.length);
  return parts.map(([label, l]) => `\n  ${label} (${l.length}):\n    ${l.join("\n    ")}`).join("");
}

/**
 * Whether `x` can delete `id` for good once it is in the trash: trashing takes the note's LIVE subtree and stops at a note already in the trash, and a live note
 * under one (what an exchange can leave: 4.9, a delete and a move made apart) is still live afterwards, so the purge rightly refuses (live_descendant) and the
 * step would not be the one orphanOne says it takes (seed 980034 of base 980033 picked such a note: B 3 > A 1 in the trash > A title 10 live).
 * UNION, not UNION ALL: the stored parents can hold a loop (two moves made apart; 4.10 cuts it as a view, rules/moveCycle.ts, and writes nothing), and a walk
 * down a loop that keeps every row it meets never ends. Seed 88737 (issue #2538) ran for 18 minutes and 3 GB there; a test's time limit cannot stop it, since
 * PGlite runs the statement on the test's own thread. Each (note, under the trash) is met once, so the walk ends.
 */
const purgeableOn = (x: Peer, id: string) => onNode(x.node, async () => (await q(
  `WITH RECURSIVE t AS (SELECT id, deleted_at IS NOT NULL AS under_trash FROM content_nodes WHERE parent_id = $1
     UNION SELECT c.id, t.under_trash OR c.deleted_at IS NOT NULL FROM content_nodes c JOIN t ON c.parent_id = t.id)
   SELECT 1 FROM t JOIN content_nodes n ON n.id = t.id WHERE t.under_trash AND n.deleted_at IS NULL LIMIT 1`, [id])).rows.length === 0);

/** A note the generator made that both `x` and `y` hold alive: `y` makes a child under it and `x` deletes it for good (the product's way), before they exchange. When the
 *  delete reaches `y`, the foreign key empties the child's parent (its id kept on the stamp); later moves of the child write over that emptied column. */
async function orphanOne(x: Peer, y: Peer, rng: ReturnType<typeof makeRng>): Promise<boolean> {
  // in the order of their titles (helpers/distSim/rng.ts inSeedOrder), the names the generator gave them. Live as the product reads it (liveNodeSql): a note in
  // the trash with a note above it (the 4.9 view, migration 300: `trashed_with`) takes no child and no delete, as a deleted one (seeds 525421 and 987595 picked
  // one whose parent another node had trashed: `y`'s create under it was refused, 404 parent not found)
  const liveOn = (p: Peer) => onNode(p.node, async () => inSeedOrder((await q<{ id: string; title: string }>(
    `SELECT id::text, title FROM content_nodes WHERE workspace_id = $1 AND ${liveNodeSql()} AND node_type = 'content' AND title ~ '^[ABC] (title )?[0-9]+$'`, [p.ws])).rows, (r) => r.title).map((r) => r.id));
  const onY = new Set(await liveOn(y));
  const both: string[] = [];
  for (const id of await liveOn(x)) if (onY.has(id) && await purgeableOn(x, id)) both.push(id);
  if (!both.length) return false;
  const p = rng.pick(both);
  await onNode(y.node, () => y.call("POST", "/api/nodes", { title: `${y.name} orphan ${rng.int(1_000_000)}`, markdown: "made under a note the other node deletes", space_id: y.space, parent_id: p }));
  await onNode(x.node, async () => {
    await x.call("DELETE", `/api/nodes/${p}`);
    const plan = (await x.call("GET", `/api/nodes/${p}/purge-preview`)) as { ids: string[] };
    await x.call("POST", `/api/nodes/${p}/purge`, { expected_ids: plan.ids });
  });
  return true;
}

// Review of PR #1940, round 1, point 6: the relay the random test found (seed 902), written out. A's fifth write is to a row outside the owner's scope (a note of a space
// only the friend is in), so A's bundle to B WITHHOLDS it (I5) and B's `have` of A stops at A's fourth; A's sixth write still reaches B. B then sends to C: its bundle
// carries A's sixth, above what B holds of A without a gap. Before, `holds` was that `have`, and C refused the bundle (bundle_stamp_beyond_cut), every time.
describe.skipIf(!isTestDb)("a write relayed past a withheld one", () => {
  it("A withholds its fifth write from B, B relays A's sixth to C: C takes it; B's have of A stays before the withheld write; one more round stores nothing", async () => {
    const peers = await threePeers(open);
    const [a, b, c] = peers;
    const notes = await onNode(a!.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND deleted_at IS NULL AND node_type = 'content' ORDER BY id LIMIT 2`, [a!.ws, a!.space])).rows.map((r) => r.id));
    const stamped = (sql: string, params: unknown[]) => onNode(a!.node, () => writeAsOwner(a!, sql, params));
    const seqOf = () => onNode(a!.node, async () => Number((await q<{ n: string }>(`SELECT (next_seq - 1)::text AS n FROM sync_clock WHERE workspace_id = $1`, [a!.ws])).rows[0]!.n));
    for (let k = 1; k <= 4; k++) await stamped(`UPDATE content_nodes SET title = $2 WHERE id = $1`, [notes[k % 2], `A write ${k}`]);
    const fourth = await seqOf();
    await stamped(`UPDATE content_nodes SET title = 'A write 5, out of the owner''s scope' WHERE id = $1`, [peers.secretNote]);
    await stamped(`UPDATE content_nodes SET title = 'A write 6' WHERE id = $1`, [notes[0]]);
    const sixth = await seqOf();
    const toB = await bundleFor(a!, b!);
    expect(toB.upTo.content_nodes?.[await nodeIdOf(a!)], "B's have of A stops before the withheld write").toBe(fourth);
    await take(b!, toB);
    const toC = await bundleFor(b!, c!);
    expect(toC.holds.content_nodes?.[await nodeIdOf(a!)], "B holds A's sixth, and says so").toBe(sixth);
    await take(c!, toC); // before: bundle_stamp_beyond_cut
    const titleOn = (p: Peer) => onNode(p.node, async () => (await q<{ t: string }>(`SELECT title AS t FROM content_nodes WHERE id = $1`, [notes[0]])).rows[0]!.t);
    expect(await titleOn(c!)).toBe("A write 6");
    const again = await exchange(b!, c!);
    expect({ stored: again.stored, created: again.created, removed: again.removed }).toEqual({ stored: 0, created: 0, removed: 0 });
  }, 600_000);
});

// Issue #2536 (seed 883142 of base 883141), written out. B's `have` of A stops before a write A withholds from it, so B's progress of A (what migration 240 adds
// to a note's delete `seen`) is below A's later body edit, which B holds anyway: C wrote over that edit (its `saw` names it) and B took C's. B then deletes the
// note for good. The delete held A's edit (the model's DeleteHeld is the `saw` a write on top of the heads would carry: unit.ts sawOf, C's `saw` included), but
// a `seen` made only of the heads' own stamps and B's progress did not say so. A, which never took C's edit, kept its own as unended (with its value, since
// migration 264), and B and C never held it again: the three did not converge.
describe.skipIf(!isTestDb)("a delete holds what the heads it held had seen", () => {
  it("A edits a note past a write it withholds from B, C edits over A's edit, B deletes the note for good: no node keeps A's edit; one more round and a full resend store nothing", async () => {
    const peers = await threePeers(open);
    const [a, b, c] = peers;
    const note = randomUUID();
    await onNode(b!.node, () => b!.call("POST", "/api/nodes", { id: note, title: "held through C", markdown: "# B\n\nfirst", space_id: b!.space }));
    await exchange(b!, a!);
    await exchange(b!, c!);
    // A's write B may not see, then A's edit of the note: A's bundle to B withholds the first, so B's `have` of A (its progress) stays below the edit
    await onNode(a!.node, () => writeAsOwner(a!, `UPDATE content_nodes SET title = 'withheld from the owner''s scope' WHERE id = $1`, [peers.secretNote]));
    await onNode(a!.node, () => a!.call("PATCH", `/api/nodes/${note}`, { markdown: "# B\n\nfirst\nA's edit" }));
    await exchange(a!, b!);
    await exchange(a!, c!);
    // C edits over A's edit; B takes C's (its body head is now C's, whose `saw` names A's edit)
    await onNode(c!.node, () => c!.call("PATCH", `/api/nodes/${note}`, { markdown: "# B\n\nfirst\nA's edit\nC's edit" }));
    await exchange(c!, b!);
    await onNode(b!.node, async () => {
      await b!.call("DELETE", `/api/nodes/${note}`);
      const plan = (await b!.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
      await b!.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
    });
    await exchange(b!, a!);
    const bodyStamps = (p: Peer) => onNode(p.node, async () => (await q<{ origin: string; seq: string }>(
      `SELECT origin, seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'
       UNION ALL SELECT origin, seq::text FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, note])).rows);
    expect(await bodyStamps(a!), "B's delete held A's edit (C's edit, which B held, had seen it): A keeps nothing of the note's body").toEqual([]);
    for (let r = 0; r < 2; r++) for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
    const saws = await Promise.all(peers.map(sawsOf));
    expect(saws[1], `B against A${whatDiffers(saws[1] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
    expect(saws[2], `C against A${whatDiffers(saws[2] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
    for (const x of peers) for (const y of peers) if (x !== y) {
      const again = await exchange(x, y);
      expect({ stored: again.stored, created: again.created, removed: again.removed }, `${x.name} to ${y.name}, one more round`).toEqual({ stored: 0, created: 0, removed: 0 });
      const all = await resendAll(x, y);
      expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
  }, 600_000);
});

// Seed 496223 of base 496221 (issue #2697), written out. B points at T from under N (a pointer hangs on both). C deletes T for good without having seen the pointer;
// B to C: C keeps the pointer's `*`, `prefix` and `sort` as T's rescue (permanent-delete redesign §2.4: T's delete had not held them); C to A: A keeps them too.
// C then deletes N for good, holding the pointer's units as stamps: N's delete held them (§2.6: what a delete held is every unit of the row and of the rows that
// hang on it), so they are ended on every node, the pointer's creation included. C to B brings B both deletes in one bundle (as the seed did), or T's first and
// then N's. The property is the random test's: all three hold the same stamps, and one more round and a full resend store nothing. A node that holds the
// pointer only as stamps finds the notes it hangs on by its creation (`meta.on`, migration 296); before that, B (holding the row) ended the creation while A
// and C (holding stamps keyed by the pointer's own id) never judged it and kept it, below every node's `have`, so nothing sent it again.
describe.skipIf(!isTestDb)("a pointer on two notes another node deletes for good, one after the other, without having seen it", () => {
  const pointerStamps = (p: Peer, pointer: string) => onNode(p.node, async () => (await q<{ field: string }>(
    `SELECT field FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'note_pointers' AND row_key = $2
     UNION SELECT field FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'note_pointers' AND row_key = $2 ORDER BY 1`, [p.ws, pointer])).rows.map((r) => r.field));
  const purge = (p: Peer, note: string) => onNode(p.node, async () => {
    await p.call("DELETE", `/api/nodes/${note}`);
    const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
    await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
  });
  for (const oneBundle of [true, false]) {
    it(`B points at T under N; C deletes T for good, B to C, C to A; C deletes N for good, C to B${oneBundle ? " (both deletes in one bundle)" : " (T's delete first)"}: N's delete held the pointer, so no node keeps it; the three settle alike`, async () => {
      const peers = await threePeers(open);
      const [a, b, c] = peers;
      const made = async (title: string) => String((await onNode(b!.node, () => b!.call("POST", "/api/nodes", { title, markdown: "a note", space_id: b!.space }))).id);
      const note = await made("N"), target = await made("T");
      await exchange(b!, c!);
      await exchange(b!, a!);
      const pointer = String((await onNode(b!.node, () => b!.call("POST", "/api/pointers", { target_id: target, parent_id: note, display_prefix: "B pointer" }))).id);
      await purge(c!, target);
      if (!oneBundle) { await exchange(c!, b!); expect(await pointerStamps(b!, pointer), "T's delete alone: B keeps its pointer's creation").toContain("*"); }
      await exchange(b!, c!);
      await exchange(c!, a!);
      expect(await pointerStamps(c!, pointer), "C keeps B's pointer as T's rescue").toEqual(["*", "prefix", "sort"]);
      expect(await pointerStamps(a!, pointer), "A keeps it as C does").toEqual(["*", "prefix", "sort"]);
      await purge(c!, note);
      const seen = await onNode(c!.node, async () => (await q<{ seen: Record<string, unknown> }>(
        `SELECT meta -> 'seen' AS seen FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*' AND deleted`, [c!.ws, note])).rows[0]?.seen ?? {});
      expect(Object.keys(seen).filter((k) => k.startsWith(`child:note_pointers:${pointer}:`)).sort(), "N's delete held the pointer's units C held").toEqual(["*", "prefix", "sort"].map((u) => `child:note_pointers:${pointer}:${u}`));
      expect(await pointerStamps(c!, pointer), "C: ended by its own delete of N").toEqual([]);
      await exchange(c!, b!);
      expect(await onNode(b!.node, async () => (await q(`SELECT 1 FROM note_pointers WHERE id = $1`, [pointer])).rows.length), "B's pointer went with its notes").toBe(0);
      expect(await pointerStamps(b!, pointer), "B: its own creation, held by N's delete, is ended as on C").toEqual([]);
      await exchange(c!, a!);
      expect(await pointerStamps(a!, pointer), "A: ended as on B and C").toEqual([]);
      for (let r = 0; r < 2; r++) for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
      const saws = await Promise.all(peers.map(sawsOf));
      expect(saws[1], `B against A${whatDiffers(saws[1] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
      expect(saws[2], `C against A${whatDiffers(saws[2] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
      for (const x of peers) for (const y of peers) if (x !== y) {
        const again = await exchange(x, y);
        expect({ stored: again.stored, created: again.created, removed: again.removed }, `${x.name} to ${y.name}, one more round`).toEqual({ stored: 0, created: 0, removed: 0 });
        const all = await resendAll(x, y);
        expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
      }
    }, 600_000);
  }
});

/** The generator's tags as a node shows them (services/tagCatalog.ts: the name each is shown under) and the tag each name the generator writes means there. */
const tagNamesOf = (p: Peer) => onNode(p.node, async () => {
  const shown = (await readTagCatalog(p.owner, p.ws) as Array<{ id: string; name: string; parent_id: string | null }>)
    .filter((t) => t.name.includes("-tag-")).map((t) => ({ id: t.id, name: t.name, parent: t.parent_id })).sort((x, y) => (x.id < y.id ? -1 : 1));
  const written: Record<string, string | null> = {};
  for (const name of ["shared-tag-0", "shared-tag-1", "apart-tag-0", "apart-tag-1", "apart-tag-0 (2)", "apart-tag-1 (2)"]) written[name] = (await tagIdForWrittenName(p.ws, name, { create: false })).id;
  return { shown, written };
});

describe.skipIf(!isTestDb)("saw on three nodes that write at random, emptied columns included", () => {
  // three fresh seeds, and 902 of base 900: the first that found a relayed write past a withheld one refused for ever (bundle_stamp_beyond_cut, fixed in this batch);
  // 496223 of base 496221: the pointer on two notes deleted for good one after the other (written out above; the generator has changed since, so this seed now
  // draws other writes, and stays as one more fixed history)
  for (const seed of new Set([BASE, BASE + 1, BASE + 2, fixedCase(902, "a withheld relay"), fixedCase(496223, "two deleted notes")])) {
    it(`seed ${seed} (replay: ONDEN_SAW_SEED=${BASE}): the same stamps and heads with the same saw on all three; one more round and a full resend store nothing`, async () => {
      const peers = await threePeers(open);
      const rng = makeRng(seed);
      // purges and children made under notes another node deletes for good are what empty a column; moves after that write on the emptied column. `tagShared`
      // often enough that most seeds make one tag on two nodes apart (issue #2553: one row with two creations; printed below); `tagApart` often enough that most
      // make two live tags of one name under two ids (issue #2562: both kept, one shown as "name (2)"; printed below)
      const weights = { ...ALL_TABLES, create: 18, move: 16, purge: 10, recreate: 4, trash: 6, undelete: 3, tagShared: 20, tagApart: 12 };
      for (let round = 0; round < 5; round++) {
        for (const p of peers) await writeFor(p, rng, 6, { weights });
        { const x = rng.pick(peers); await orphanOne(x, rng.pick(peers.filter((p) => p !== x)), rng); }
        for (let e = 0; e < 3; e++) {
          const x = rng.pick(peers), y = rng.pick(peers.filter((p) => p !== x));
          await exchange(x, y);
        }
      }
      // settle: every pair, both ways, until nothing moves
      for (let r = 0; r < 3; r++) for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
      // on each node, storing every unit again as it reads changes nothing: the stored form is a function of what is held (helpers/canonicalStore.ts, #2767)
      await assertCanonicalStores(peers, { label: `seed ${seed}` });
      // how many units hold an id a foreign key emptied (kept on the stamp), and how many local writes were made over such a unit: printed, so a run shows it tried
      const kept = await Promise.all(peers.map((p) => onNode(p.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamps WHERE workspace_id = $1 AND kept_value ? 'text'`, [p.ws])).rows[0]!.n))));
      console.log(`[saw] seed ${seed}: units keeping an emptied id on A, B, C: ${kept.join(", ")}`);
      // tags of a name every node may pick (helpers/stampedBundleWorld.ts `tagShared`) made on two or three nodes apart: one row with more than one creation (issue #2553)
      const madeTwice = await onNode(peers[0]!.node, async () => Number((await q<{ n: string }>(
        `SELECT count(DISTINCT h.row_key)::text AS n FROM sync_stamp_heads h JOIN content_nodes c ON c.id::text = h.row_key
          WHERE h.workspace_id = $1 AND h.table_name = 'content_nodes' AND h.field = '*' AND c.title LIKE 'shared-tag-%'`, [peers[0]!.ws])).rows[0]!.n));
      console.log(`[saw] seed ${seed}: tags of one name made apart on more than one node: ${madeTwice}`);
      // the names the tags are shown under and the tag each written name means: the same on all three (issue #2562)
      const names = await Promise.all(peers.map(tagNamesOf));
      console.log(`[saw] seed ${seed}: tags shown under a clash name: ${names[0]!.shown.filter((t) => / \(\d+\)$/.test(t.name)).length}`);
      expect(names[1], `seed ${seed}: the tag names on B against A`).toEqual(names[0]);
      expect(names[2], `seed ${seed}: the tag names on C against A`).toEqual(names[0]);
      const saws = await Promise.all(peers.map(sawsOf));
      expect(saws[1], `seed ${seed}: B against A${whatDiffers(saws[1] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
      expect(saws[2], `seed ${seed}: C against A${whatDiffers(saws[2] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
      // the notes all three hold (a note of a space only the friend is in stays on A): the same parent shown and named on each
      const parents = await Promise.all(peers.map(parentsOf));
      const common = [...parents[0]!.keys()].filter((id) => parents.every((m) => m.has(id))).sort();
      for (const [i, name] of [[1, "B"], [2, "C"]] as const)
        expect(common.map((id) => `${id} ${parents[i]!.get(id)}`), `seed ${seed}: the parents on ${name} against A`).toEqual(common.map((id) => `${id} ${parents[0]!.get(id)}`));
      for (const x of peers) for (const y of peers) if (x !== y) {
        const again = await exchange(x, y);
        expect({ stored: again.stored, created: again.created, removed: again.removed }, `seed ${seed}: ${x.name} to ${y.name}, one more round`).toEqual({ stored: 0, created: 0, removed: 0 });
        const before = await sawsOf(y);
        const all = await resendAll(x, y);
        expect({ created: all.created, removed: all.removed }, `seed ${seed}: ${x.name} to ${y.name}, everything again`).toEqual({ created: 0, removed: 0 });
        expect(await sawsOf(y), `seed ${seed}: ${x.name} to ${y.name}, everything again`).toEqual(before);
      }
    }, 900_000);
  }
});

// Seed 434042 (issue #2538), written out. A note deleted for good is made again under its id on three nodes apart (its second generation); B and C see each other's
// creation, B deletes the note for good, and A makes it again before that delete reaches it: B's delete did not hold A's creation. The model keeps what a creation
// gave on its `*`, on every node (store.ts `rescue` lists it while no delete held it), so every node keeps A's values for the rescue list. Before, only a node that
// held the row alive kept them, and only where they were heads of their own (A held C's creation too): B and C took A's creation after the row was gone and kept
// nothing, and nothing ever sent the values again (the stamps are below every node's `have`).
describe.skipIf(!isTestDb)("a note made again under one id on three nodes and deleted for good on one", () => {
  const X = "c3c3c3c3-0000-4c3c-8c3c-c3c3c3c3c3c3";
  const make = (p: Peer, title: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id: X, title, markdown: `${title} body`, space_id: p.space }));
  const purge = (p: Peer) => onNode(p.node, async () => {
    await p.call("DELETE", `/api/nodes/${X}`);
    const plan = (await p.call("GET", `/api/nodes/${X}/purge-preview`)) as { ids: string[] };
    await p.call("POST", `/api/nodes/${X}/purge`, { expected_ids: plan.ids });
  });
  /** The titles this node keeps of X's writes by `origin`, values and all (on its stamps or its heads). */
  const titlesBy = (p: Peer, origin: string) => onNode(p.node, async () => (await q<{ v: string }>(
    `SELECT kept_value->>'text' AS v FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title' AND origin = $3 AND kept_value ? 'text'
     UNION SELECT value FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title' AND origin = $3 AND value IS NOT NULL
     ORDER BY 1`, [p.ws, X, origin])).rows.map((r) => r.v));
  it("B and C make it again and see each other's, B deletes it, A makes it again apart: every node keeps A's creation for the rescue list; also when A held only its own", async () => {
    for (const aHeldC of [true, false]) {
      const [a, b, c] = await threePeers(open);
      const peers = [a!, b!, c!];
      await make(a!, "X");
      await exchange(a!, b!); await exchange(a!, c!);
      await purge(a!);
      await exchange(a!, b!); await exchange(a!, c!);
      await make(b!, "B again"); await make(c!, "C again");
      await exchange(c!, b!);
      await purge(b!); // B holds its creation and C's, not A's (made below)
      await make(a!, "A again");
      await exchange(a!, b!); // B takes A's creation after the row is gone
      if (aHeldC) await exchange(c!, a!); // A holds C's creation beside its own: the values that differ are heads of their own
      await exchange(b!, a!); // A takes the delete over the row it holds alive
      for (let r = 0; r < 2; r++) for (const x of peers) for (const y of peers) if (x !== y) expect((await exchange(x, y)).rejected).toEqual([]);
      const saws = await Promise.all(peers.map(sawsOf));
      expect(saws[1], `${aHeldC}: B against A${whatDiffers(saws[1] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
      expect(saws[2], `${aHeldC}: C against A${whatDiffers(saws[2] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
      const ofA = await nodeIdOf(a!);
      for (const p of peers) expect(await titlesBy(p, ofA), `${aHeldC}: ${p.name} keeps the title A's creation gave, which B's delete had not held`).toEqual(["A again"]);
    }
  }, 900_000);
});

// Seed 88737 (issue #2538), written out: B moves P under Q while C moves Q under P. Once C's move reaches B, B's stored parents hold the loop (4.10 cuts it as a
// view of the merged parents, rules/moveCycle.ts, and writes nothing), and the generator's check of what may be deleted for good walked down it for ever. The check
// must end, and the step it chooses (delete P for good) must go through on the loop and settle on all three nodes. The time limit is the test's; the bound is the
// walk's own (purgeableOn), since a statement that never ends cannot be stopped from the test.
describe.skipIf(!isTestDb)("a loop of parents made by two moves apart", () => {
  const P = "d4d4d4d4-0000-4d4d-8d4d-d4d4d4d4d4d4", Q = "e5e5e5e5-0000-4e5e-8e5e-e5e5e5e5e5e5";
  it("B moves P under Q, C moves Q under P, C to B: B holds the loop, the check of P ends, P is deleted for good on B and all three settle alike", async () => {
    const [a, b, c] = await threePeers(open);
    const peers = [a!, b!, c!];
    for (const [id, title] of [[P, "P"], [Q, "Q"]] as const) await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id, title, markdown: title, space_id: a!.space }));
    await exchange(a!, b!); await exchange(a!, c!);
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${P}`, { parent_id: Q }));
    await onNode(c!.node, () => c!.call("PATCH", `/api/nodes/${Q}`, { parent_id: P }));
    await exchange(c!, b!);
    const parents = await onNode(b!.node, async () => (await q<{ id: string; parent: string | null }>(`SELECT id::text, parent_id::text AS parent FROM content_nodes WHERE id = ANY($1::uuid[]) ORDER BY id`, [[P, Q]])).rows);
    expect(parents, "B stores both moves: the loop the generator met").toEqual([{ id: P, parent: Q }, { id: Q, parent: P }]);
    const started = Date.now();
    expect(await purgeableOn(b!, P), "nothing under P is in the trash").toBe(true);
    expect(Date.now() - started, "the check ends at once").toBeLessThan(30_000);
    await onNode(b!.node, async () => {
      await b!.call("DELETE", `/api/nodes/${P}`);
      const plan = (await b!.call("GET", `/api/nodes/${P}/purge-preview`)) as { ids: string[] };
      await b!.call("POST", `/api/nodes/${P}/purge`, { expected_ids: plan.ids });
    });
    for (let r = 0; r < 2; r++) for (const x of peers) for (const y of peers) if (x !== y) expect((await exchange(x, y)).rejected).toEqual([]);
    const saws = await Promise.all(peers.map(sawsOf));
    expect(saws[1], `B against A${whatDiffers(saws[1] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
    expect(saws[2], `C against A${whatDiffers(saws[2] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
  }, 300_000);
});

// Seed 1583733017 of base 1583733016 (issue #3454), written out. A removes a note's attribute, B (not having seen that) sets it again, and A deletes the note for
// good before B's write reaches it. A, holding nothing of the row but its own removal, dropped that too; B's write then brought A the creation the removal had
// replaced, which A took, while B and C kept the removal for good: A's own write, which nothing sends it again. The removal was the last word where the note was deleted, so it stays on every node.
describe.skipIf(!isTestDb)("an attribute removed on one node and set on another, the note deleted for good in between", () => {
  it("B sets colour, A removes it, B sets it again apart, A deletes the note for good, then they exchange: all three hold the same stamps and heads", async () => {
    const [a, b, c] = await threePeers(open);
    const peers = [a!, b!, c!];
    const note = randomUUID();
    const colour = `/api/nodes/${note}/attributes/colour`;
    await onNode(b!.node, async () => {
      await b!.call("POST", "/api/nodes", { id: note, title: "coloured", markdown: "a note", space_id: b!.space });
      await b!.call("PUT", colour, { value: "red" });
    });
    await exchange(b!, c!); await exchange(c!, a!);
    await onNode(a!.node, () => a!.call("DELETE", colour));
    await exchange(a!, c!);
    await onNode(b!.node, () => b!.call("PUT", colour, { value: "blue" }));
    await onNode(a!.node, async () => {
      await a!.call("DELETE", `/api/nodes/${note}`);
      const plan = (await a!.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
      await a!.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
    });
    await exchange(b!, a!);
    await exchange(c!, b!);
    for (let r = 0; r < 2; r++) for (const x of peers) for (const y of peers) if (x !== y) expect((await exchange(x, y)).rejected).toEqual([]);
    const saws = await Promise.all(peers.map(sawsOf));
    expect(saws[1], `B against A${whatDiffers(saws[1] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
    expect(saws[2], `C against A${whatDiffers(saws[2] as [string, string], saws[0] as [string, string])}`).toEqual(saws[0]);
    for (const x of peers) for (const y of peers) if (x !== y) {
      const all = await resendAll(x, y);
      expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
  }, 600_000);
});

// Reviews of PR #3468: whether a removal stays is said by the note's delete, on the node that made it (dbRows.ts holdWhatHangsOnOwnPurge): it holds a row that was
// there (made again over the removal: all of it goes, on every node) and not one that was gone (the removal stays, on every node).
describe.skipIf(!isTestDb)("a tag or attribute removed, then the note deleted for good", () => {
  const CASES = [
    { what: "made again on the same node, not sent", remover: 0, again: true, sent: [], rebuilt: false },
    { what: "removed on another node, made again where the note is deleted", remover: 1, again: true, sent: [], rebuilt: false },
    { what: "made again, sent to one node only", remover: 0, again: true, sent: [1], rebuilt: false },
    { what: "made again, the note rebuilt under its id after the delete", remover: 0, again: true, sent: [], rebuilt: true },
    { what: "not made again", remover: 0, again: false, sent: [], rebuilt: false },
  ] as const;
  /** Deletes the note for good as a person does (what goes with it, too). */
  const purge = async (p: Peer, note: string) => {
    await p.call("DELETE", `/api/nodes/${note}`);
    const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
    await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
  };
  const allTheSame = async (peers: Peer[]) => {
    for (let r = 0; r < 3; r++) for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
    const saws = (await Promise.all(peers.map(sawsOf))) as [string, string][];
    expect(whatDiffers(saws[1]!, saws[0]!), "B against A").toBe("");
    expect(whatDiffers(saws[2]!, saws[0]!), "C against A").toBe("");
  };
  it.each(CASES.flatMap((c) => (["attributes", "tags"] as const).map((kind) => ({ ...c, kind }))))("$kind: $what: all three hold the same stamps and heads", async ({ remover, again, sent, rebuilt, kind }) => {
    const peers = await threePeers(open);
    const a = peers[0]!;
    const note = randomUUID(), tag = randomUUID(), create = { id: note, title: "coloured", markdown: "a note", space_id: a.space };
    const at = `/api/nodes/${note}/${kind}/${kind === "tags" ? tag : "colour"}`;
    const set = (value: string) => a.call("PUT", at, kind === "tags" ? {} : { value });
    const everyone = async () => { for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y); };
    await onNode(a.node, async () => { await a.call("POST", "/api/tags", { id: tag, name: "colour" }); await a.call("POST", "/api/nodes", create); await set("red"); });
    await everyone();
    await onNode(peers[remover]!.node, () => peers[remover]!.call("DELETE", at));
    await everyone();
    if (again) await onNode(a.node, () => set("blue"));
    for (const to of sent) await exchange(a, peers[to]!);
    await onNode(a.node, async () => {
      await purge(a, note);
      if (rebuilt) await a.call("POST", "/api/nodes", create);
    });
    await allTheSame(peers);
  }, 300_000);

  // Read back from the removals a node happens to hold, the answer differed: C's removal is gone where C's later write covered it.
  it.each(["attributes", "tags"] as const)("%s: removed on B and on C, made again on C, the note deleted for good on B and on A: all three hold the same stamps and heads", async (kind) => {
    const [a, b, c] = await threePeers(open);
    const peers = [a!, b!, c!];
    const note = randomUUID(), tag = randomUUID();
    const at = `/api/nodes/${note}/${kind}/${kind === "tags" ? tag : "colour"}`;
    const set = (p: Peer) => onNode(p.node, () => p.call("PUT", at, kind === "tags" ? {} : { value: "red" }));
    const remove = (p: Peer) => onNode(p.node, () => p.call("DELETE", at));
    await onNode(a!.node, async () => { await a!.call("POST", "/api/tags", { id: tag, name: "colour" }); await a!.call("POST", "/api/nodes", { id: note, title: "coloured", markdown: "a note", space_id: a!.space }); });
    await set(a!);
    await exchange(a!, b!); await exchange(a!, c!);
    await remove(b!); await remove(c!);
    await exchange(c!, b!);
    await set(c!);
    await exchange(c!, a!);
    await onNode(b!.node, () => purge(b!, note)); await onNode(a!.node, () => purge(a!, note));
    await allTheSame(peers);
  }, 300_000);

  // The purge takes the board's placements itself before it asks what its delete held (services/nodeTrash.ts purgeRows): they were there when it began.
  it.each([{ moved: false }, { moved: true }])("a board and its card note deleted for good together (the card moved elsewhere meanwhile: $moved): no empty rescue is left, all three hold the same", async ({ moved }) => {
    const [a, b, c] = await threePeers(open);
    const board = randomUUID(), card = randomUUID();
    const place = (p: Peer, x: number) => p.call("PATCH", `/api/boards/${board}`, { cards: { upsert: [{ nodeId: card, x, y: 2 }] } });
    await onNode(a!.node, async () => {
      await a!.call("POST", "/api/nodes", { id: board, title: "board", markdown: "", space_id: a!.space });
      await a!.call("POST", "/api/nodes", { id: card, title: "card", markdown: "x", space_id: a!.space, parent_id: board });
      await place(a!, 1);
    });
    await exchange(a!, b!); await exchange(a!, c!);
    if (moved) await onNode(b!.node, () => place(b!, 50));
    await onNode(a!.node, async () => {
      await purge(a!, board);
      expect(((await a!.call("GET", "/api/history/rescues")) as { rows: unknown[] }).rows).toEqual([]);
    });
    await allTheSame([a!, b!, c!]);
  }, 300_000);
});
