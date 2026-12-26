// Anchors, paragraph rows and task notes are replicated (anchors proposal 2026-11-16 §3.1 design A, steps 2-3; migration 215): the node where the person wrote mints
// every id once and writes the anchors' places in the same transaction as the body; the other nodes take them as they came and never work them out again from text
// they received. Here three nodes take the same writes in different batches and orders, a task line is written, edited and ticked on three nodes, a node is offline
// while anchors are reassigned, and a body conflict is kept with each version's anchors. Both engines: a node is a PGlite, or a database of the real server.
//
// What is compared is what replicates: an anchor's id, note and place; a paragraph row's id, note, anchor, ref, task link and detached state; the task notes. A paragraph
// row's label, text and parent are worked out from the body by each write (spine/syncClasses.json block_nodes): a receiver re-derives them only after batch 2b-2b.
// The suite is three files so that they can run at once, with one describe title and helpers/anchorsReplicatedWorld.ts: this one,
// anchorsReplicatedPurge (rounds 9 and 10: notes deleted for good, rows made again) and anchorsReplicatedMoves (paragraphs moved
// into child notes, the anchors unit's two heads, twin task lines written on two nodes).
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { sha256Hex } from "../utils.js";
import { derivedId } from "../services/derivedIds.js";
import { derivedIdName } from "@onden/markdown";
import { onNode } from "./helpers/distSim/realNode.js";
import { admit, exchange, peerOf, resendAll, type Peer } from "./helpers/stampedBundleWorld.js";
import { capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { seedQ } from "./helpers/seedQ.js";
import { readUnit } from "../spine/stampedMerge/dbUnits.js";
import { anchorsOfVersion, type AnchorFact } from "../spine/stampedMerge/body.js";
import type { Unit } from "../spine/stampedMerge/unit.js";
import { FIND_BUDGET, recoverAnchors } from "../services/blockAnchors/index.js";
import { threeNodes, Replicated, replicated, unitNotRows, unitHeads, body, writeBodyByRoute as write, newReplicatedNote as newNote, P, docOfParagraphs as doc, SERIES, settleBothWays as settle, purgeByRoute as purge, toChild, firstAnchor, whereIs, goneStamps, ORDERS, stampedSql, keyStamps, keptValues, onlyIds, paragraphOf, star, heldByAll, taskStamps, closeOpenNodes, open } from "./helpers/anchorsReplicatedWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterEach(closeOpenNodes);

describe.skipIf(!isTestDb)("a body write's anchors, paragraph rows and task notes on three nodes", () => {
  it("the same series of body writes, taken in different batches and orders, leaves the same anchors, paragraph rows and task notes (ids included) on all three", async () => {
    const { a, b, c } = await threeNodes(1);
    const note = await newNote(a, "1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a", "Week");
    for (const p of [b, c]) await exchange(a, p);
    // B takes every write as it is made; C takes nothing until the end, and then gets B's copy first and A's after
    for (const markdown of SERIES) { await write(a, note, markdown); await exchange(a, b); }
    await exchange(b, c);
    await exchange(a, c);
    const [ra, rb, rc] = [await replicated(a, note), await replicated(b, note), await replicated(c, note)];
    expect(ra.anchors.length).toBeGreaterThan(3);
    expect(ra.rows.length).toBeGreaterThan(2);
    expect(ra.tasks.length).toBe(2);
    expect(rb).toEqual(ra);
    expect(rc).toEqual(ra);
    // and every anchor of the note carries the hash of the body all three hold
    const h = sha256Hex(await body(c, note));
    for (const r of rc.anchors) expect(JSON.parse(r).hash).toBe(h);
    // a paragraph row made by a save has the id derived from its anchor's (review point 1a): any node that makes the row for that anchor makes the same row
    for (const r of rc.rows) { const row = JSON.parse(r); expect(row.id).toBe(derivedId(derivedIdName.blockNode(c.ws, row.anchor))); }
    // and on every node, every note's anchors unit is its rows (round 2, point 2b): no note's unit says other than its rows, none has rows and no unit
    for (const p of [a, b, c]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
  }, 600_000);

  it("A writes a task line, B edits the line's text, C ticks it: one task note everywhere, with all three changes", async () => {
    const { a, b, c } = await threeNodes(2);
    const note = await newNote(a, "2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b", "Errands");
    await write(a, note, "Today\n\n- [ ] buy the train ticket {task}\n");
    for (const p of [b, c]) await exchange(a, p);
    await write(b, note, "Today\n\n- [ ] buy the train ticket to Tainan {task}\n");
    await exchange(b, c);
    await write(c, note, "Today\n\n- [x] buy the train ticket to Tainan {task}\n");
    for (const [x, y] of [[c, a], [c, b], [b, a]] as const) await exchange(x, y);
    const all = [await replicated(a, note), await replicated(b, note), await replicated(c, note)];
    for (const r of all) {
      expect(r.tasks).toHaveLength(1);
      expect(JSON.parse(r.tasks[0]!)).toMatchObject({ title: "buy the train ticket to Tainan", deleted: false, status: "done" });
      expect(r).toEqual(all[0]);
    }
    const line = JSON.parse(all[0]!.rows.find((x) => JSON.parse(x).task !== null)!);
    expect(line.task).toBe(JSON.parse(all[0]!.tasks[0]!).id);
  }, 600_000);

  it("a node that is offline while the anchors are reassigned takes them as they are when it comes back", async () => {
    const { a, b, c } = await threeNodes(3);
    const note = await newNote(a, "3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c", "Reassigned");
    for (const p of [b, c]) await exchange(a, p);
    await write(a, note, SERIES[0]!);
    for (const p of [b, c]) await exchange(a, p);
    // C is offline: A and B take turns rewriting, moving and losing paragraphs
    for (const [i, p] of [[1, a], [2, b], [3, a], [4, b]] as const) {
      await write(p, note, SERIES[i]!);
      await exchange(p, p === a ? b : a);
    }
    await exchange(b, c); // back: one bundle
    const [ra, rb, rc] = [await replicated(a, note), await replicated(b, note), await replicated(c, note)];
    expect(rb).toEqual(ra);
    expect(rc).toEqual(ra);
    expect(ra.anchors.some((r) => JSON.parse(r).status !== "valid"), "the rewrite left an anchor that is not valid").toBe(true);
  }, 600_000);

  it("a body conflict that is kept: each version's anchors stay with it, the same on both nodes", async () => {
    const { a, b } = await threeNodes(4);
    const note = await newNote(a, "4d4d4d4d-4d4d-4d4d-8d4d-4d4d4d4d4d4d", "Two minds");
    await write(a, note, SERIES[0]!);
    await exchange(a, b);
    // both rewrite the same paragraph without hearing from each other
    await write(a, note, doc([P[0]!, "A's own words for the first paragraph, nothing like what was there", P[2]!, P[3]!, P[4]!]));
    await write(b, note, doc([P[0]!, P[3]!, "B's version of it, written on the other node", P[2]!, P[4]!, "B adds a closing line {^bclose}"]));
    const own = { a: await replicated(a, note), b: await replicated(b, note) };
    const texts = { a: await body(a, note), b: await body(b, note) };
    await exchange(a, b); await exchange(b, a);
    const atA = await replicated(a, note), atB = await replicated(b, note);
    expect(atB).toEqual(atA);
    // what is stored: the body that shows is one of the two; every anchor row is measured on it (the rows are the expansion of the anchors unit's head that goes with
    // the stored body: an anchor only the other version holds stands nowhere, `lost`)
    const shown = sha256Hex(await body(a, note));
    expect([sha256Hex(texts.a), sha256Hex(texts.b)]).toContain(shown);
    expect(atA.anchors.map((r) => JSON.parse(r).hash).every((h: string) => h === shown)).toBe(true);
    // the body unit has both texts, the anchors unit a head for each; for each body, the anchors measured on it are the ones its writer wrote
    const versions = async (p: Peer) => onNode(p.node, async () => {
      const places: Unit = (await readUnit(p.ws, { table: "note_anchor_places", row: note, field: "places" }))!;
      const bodyUnit = (await readUnit(p.ws, { table: "content_nodes", row: note, field: "body" }))!;
      return { places, texts: bodyUnit.filter((h) => !h.deleted).map((h) => h.value as string).sort() };
    });
    const asFacts = (r: Replicated): AnchorFact[] => r.anchors.map((x) => JSON.parse(x)).map((x) => ({
      anchorId: x.id, status: x.status, from: x.from, to: x.to, candidate: x.cf === null ? null : { from: x.cf, to: x.ct }, quote: x.quote, prefix: x.prefix, suffix: x.suffix, recoveryPending: x.pending,
    }));
    for (const p of [a, b]) {
      const v = await versions(p);
      expect(v.texts).toEqual([texts.a, texts.b].sort());
      expect(anchorsOfVersion(v.places, sha256Hex(texts.a), texts.a.length)).toEqual(asFacts(own.a));
      expect(anchorsOfVersion(v.places, sha256Hex(texts.b), texts.b.length)).toEqual(asFacts(own.b));
    }
  }, 600_000);

  // "Find again" (the background pass over anchors a save had no budget for, services/blockAnchors/recover.ts) is an ordinary stamped write (owner's answer 6):
  // any node may run it; the same body and anchors give the same rows, so two nodes doing it write the same content, which the merge core does not count as a conflict.
  it("find again on two nodes: the same rows on both, and after they exchange no unit holds two different values", async () => {
    const { a, b } = await threeNodes(5);
    const note = await newNote(a, "5e5e5e5e-5e5e-4e5e-8e5e-5e5e5e5e5e5e", "Shuffled");
    const ps = Array.from({ length: FIND_BUDGET + 4 }, (_, i) => `Paragraph number ${i} talks about its own topic ${"abcdefghijklmnop"[i]} at some length {plan}`);
    await write(a, note, doc(ps));
    // a body whose anchors were not measured on it (as anchorPath.integration.test.ts makes one), then a save: every anchor is looked up, more than one save may, so some are left pending
    // (a space after each line's `{plan}`, so no quote is intact and each anchor takes a lookup)
    const moved = doc([...ps].reverse().map((p) => `${p} `));
    await onNode(a.node, () => seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [note, moved]));
    await write(a, note, moved + "\n");
    await exchange(a, b);
    const pending = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM block_anchors WHERE note_id = $1 AND recovery_pending`, [note])).rows[0]!.n));
    expect(await pending(b)).toBeGreaterThan(0);
    for (const p of [a, b]) await onNode(p.node, () => recoverAnchors(p.ws, note));
    expect([await pending(a), await pending(b)]).toEqual([0, 0]);
    expect(await replicated(b, note)).toEqual(await replicated(a, note));
    await exchange(a, b); await exchange(b, a);
    expect(await replicated(b, note)).toEqual(await replicated(a, note));
    // every other head of the note's anchors unit says what the unit says (the same content is not a conflict)
    for (const p of [a, b]) {
      const differing = await onNode(p.node, async () => (await q<{ n: string }>(
        `SELECT count(*)::text AS n FROM sync_stamp_heads h JOIN note_anchor_places x ON x.note_id::text = h.row_key
          WHERE h.workspace_id = $2 AND h.table_name = 'note_anchor_places' AND h.field = 'places' AND x.note_id = $1 AND h.value IS DISTINCT FROM x.places::text`,
        [note, p.ws])).rows[0]!.n);
      expect(Number(differing), p.name).toBe(0);
    }
  }, 600_000);

  // review of PR #1853, point 4: new anchor ids have 48 random bits (@onden/markdown newBlockId), but two nodes can still mint the same one. Then the two anchors are ONE row
  // to the merge (the row key is the id): its `*` and `note` are two heads each, the larger stamp shows, the other stays a conflict on both nodes. Pinned as it is today.
  it("two nodes mint the same anchor id in two different notes: one row on both nodes, the other anchor kept only as a conflicting head", async () => {
    const { a, b } = await threeNodes(6);
    const n1 = await newNote(a, "6f6f6f6f-6f6f-4f6f-8f6f-6f6f6f6f6f6f", "First");
    const n2 = await newNote(a, "7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a", "Second");
    await write(a, n1, "A paragraph of the first note\n");
    await write(a, n2, "A paragraph of the second note\n");
    await exchange(a, b);
    const mint = (p: Peer, note: string, text: string) => onNode(p.node, () => seedQ(
      `INSERT INTO block_anchors (workspace_id, anchor_id, note_id, from_utf16, to_utf16, at_body_hash, quote) VALUES ($1, 'samesame0001', $2, 0, $3, $4, $5)`,
      [p.ws, note, text.length, sha256Hex(text + "\n"), text]));
    await mint(a, n1, "A paragraph of the first note");
    await mint(b, n2, "A paragraph of the second note");
    await exchange(a, b); await exchange(b, a);
    const of = (p: Peer) => onNode(p.node, async () => ({
      rows: (await q<{ r: string }>(`SELECT note_id::text || ' ' || quote AS r FROM block_anchors WHERE workspace_id = $1 AND anchor_id = 'samesame0001'`, [p.ws])).rows.map((x) => x.r),
      heads: (await q<{ f: string }>(`SELECT field AS f FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'block_anchors' AND row_key = 'samesame0001' ORDER BY field`, [p.ws])).rows.map((x) => x.f),
    }));
    const [atA, atB] = [await of(a), await of(b)];
    expect(atB).toEqual(atA);
    expect(atA.rows).toHaveLength(1); // one anchor is in the table, in one of the two notes
    expect(atA.heads).toEqual(["*", "note"]); // the other one's creation and note are heads beside the shown ones (a conflict), on both nodes
    // an anchor a unit names and the node holds no row for in that note (round 2, point 2c): left out. Both notes' units name the id on both nodes; the one row stands
    // in one note, and the other note holds no row for it and nothing else of it
    const [rowNote] = atA.rows[0]!.split(" ");
    const lacking = rowNote === n1 ? n2 : n1;
    for (const p of [a, b]) await onNode(p.node, async () => {
      const unit = (await q<{ places: { a: Record<string, unknown> } }>(`SELECT places FROM note_anchor_places WHERE note_id = $1`, [lacking])).rows[0]!.places;
      expect(Object.keys(unit.a)).toContain("samesame0001");
      expect(Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM block_anchors WHERE note_id = $1 AND anchor_id = 'samesame0001'`, [lacking])).rows[0]!.n)).toBe(0);
    });
  }, 600_000);

  // review of PR #1853, point 7: a paragraph row's parent is worked out from the body (not a unit) and a snapshot or bundle leaves it empty when it makes the row
  // (spine/snapshotTables.json `deferred: ["parent_block_id"]`): the receiver holds the nested rows without their parent until its own next save works it out, and that save
  // records a BLOCK_NODE_UPDATED for each nested row. Pinned as it is today; the receiver working out these columns after a merge is batch 2b-2b.
  it("nested paragraphs: the receiver works their parents out when it takes the bundle (batch 4a: services/receivedDerivation.ts, blockNodes.ts deriveBlockRows), so its next save records no BLOCK_NODE_UPDATED for them", async () => {
    const { a, b } = await threeNodes(7);
    const note = await newNote(a, "8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b", "Nested");
    await write(a, note, "- outer item {plan}\n  - inner item one {plan}\n  - inner item two {plan}\n");
    await exchange(a, b);
    const parents = (p: Peer) => onNode(p.node, async () => (await q<{ ref: string; parent: string | null }>(
      `SELECT b.block_ref AS ref, p.block_ref AS parent FROM block_nodes b LEFT JOIN block_nodes p ON p.id = b.parent_block_id WHERE b.note_id = $1 ORDER BY b.label`, [note])).rows);
    const atA = await parents(a), atB = await parents(b);
    expect(atA.filter((r) => r.parent !== null)).toHaveLength(2);
    expect(atB).toEqual(atA); // before batch 4a the rows were there and their parents were not, until B's own save
    const updates = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM domain_events WHERE target_id = $1::text AND event_type = 'BLOCK_NODE_UPDATED'`, [note])).rows[0]!.n));
    const before = await updates(b);
    await write(b, note, "- outer item {plan}\n  - inner item one {plan}\n  - inner item two, edited on B {plan}\n");
    expect(await parents(b)).toEqual(atA.map((r) => ({ ...r })));
    expect((await updates(b)) - before).toBe(0); // a text-only edit: the structure was right already
  }, 600_000);

  // review of PR #1853, point 8a (round 2: the places of a note are one unit): the losing write minted an anchor. The unit's head that goes with the stored body is the
  // winner's, which does not name it: on both nodes its row stands nowhere, `lost`, measured on the stored body. Every anchor row is measured on the stored body.
  it("8a: an anchor minted by the write whose body lost is not a valid row on either node; every anchor row is measured on the stored body", async () => {
    const { a, b } = await threeNodes(8);
    const note = await newNote(a, "9c9c9c9c-9c9c-4c9c-8c9c-9c9c9c9c9c9c", "Lost write");
    await write(a, note, "First paragraph stays {plan}\n\nSecond paragraph stays\n");
    await exchange(a, b);
    await write(a, note, "First paragraph stays {plan}\n\nSecond paragraph stays\n\nA new paragraph only A writes {plan}\n"); // mints an anchor
    await write(b, note, "First paragraph stays {plan}\n\nSecond paragraph stays, B edited it\n"); // later: its stamp is larger
    await exchange(a, b); await exchange(b, a);
    const [ra, rb] = [await replicated(a, note), await replicated(b, note)];
    expect(rb).toEqual(ra);
    const stored = sha256Hex(await body(a, note));
    const rows = ra.anchors.map((r) => JSON.parse(r));
    expect(rows.every((x) => x.hash === stored)).toBe(true);
    expect(rows.find((x) => x.quote === "A new paragraph only A writes {plan}")).toMatchObject({ status: "lost", from: 0, to: 0, cf: null });
  }, 600_000);

  // point 8b: a write of places only (a person retires the anchor as lost) on A AFTER B wrote the body, without hearing of it: two heads of the note's anchors unit, A's
  // the newer. The head that shows is the one measured on the stored body (B's), not the newer one; A's stays a conflict a person can see, on both nodes.
  it("8b: a write of places only, newer than another node's body write: the rows show the head measured on the stored body, the other is a conflict", async () => {
    const { a, b } = await threeNodes(9);
    const note = await newNote(a, "adadadad-adad-4dad-8dad-adadadadadad", "Place only");
    await write(a, note, "Only paragraph here {plan}\n");
    await exchange(a, b);
    await write(b, note, "Only paragraph here, B edited it {plan}\n");
    await onNode(a.node, () => withTransaction(() => seedQ(`UPDATE block_anchors SET status = 'lost', from_utf16 = 0, to_utf16 = 0 WHERE note_id = $1`, [note]))); // later than B's write
    await exchange(a, b); await exchange(b, a);
    const [ra, rb] = [await replicated(a, note), await replicated(b, note)];
    expect(rb).toEqual(ra);
    expect(JSON.parse(ra.anchors[0]!)).toMatchObject({ status: "valid", hash: sha256Hex(await body(a, note)) }); // B's body, B's places
    const heads = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'note_anchor_places' AND field = 'places'`, [p.ws])).rows[0]!.n));
    expect([await heads(a), await heads(b)]).toEqual([1, 1]);
  }, 600_000);

  // round 2, point 4: "find again" is a system job's write (recover.ts). On a note whose anchors unit holds two heads it is refused (sync_unit_in_conflict) and the heads
  // stay for a person; on a note without a conflict it is taken. Neither counts as a write without `mutate` (sync_clock.writes_without_mutate).
  it("find again meets a note whose anchors unit has two heads: refused, the heads stay; elsewhere taken; never a write without mutate", async () => {
    const { a, b } = await threeNodes(12);
    const note = await newNote(a, "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1", "Conflicted");
    const calm = await newNote(a, "e2e2e2e2-e2e2-4e2e-8e2e-e2e2e2e2e2e2", "Calm");
    await write(a, note, "Only paragraph here {plan}\n");
    await write(a, calm, "Only paragraph here {plan}\n");
    await exchange(a, b);
    await write(b, note, "Only paragraph here, B edited it {plan}\n");
    await onNode(a.node, () => withTransaction(() => seedQ(`UPDATE block_anchors SET status = 'lost', from_utf16 = 0, to_utf16 = 0 WHERE note_id = $1`, [note])));
    await exchange(b, a); // A now holds two heads of the note's unit
    const heads = () => onNode(a.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'note_anchor_places' AND row_key = $2`, [a.ws, note])).rows[0]!.n));
    const without = () => onNode(a.node, async () => Number((await q<{ n: string }>(`SELECT COALESCE(sum(writes_without_mutate), 0)::text AS n FROM sync_clock WHERE workspace_id = $1`, [a.ws])).rows[0]!.n));
    expect(await heads()).toBe(1);
    // both notes' anchors left pending by a write the stamp triggers stood aside for (so neither unit changes): what a save without budget leaves
    const leavePending = (n: string) => onNode(a.node, () => withTransaction(async () => {
      await q(`SELECT set_config('onden.stamp_import_' || replace($1::text, '-', '_'), 'merge', true)`, [a.ws]);
      await q(`UPDATE block_anchors SET recovery_pending = true, status = 'lost', from_utf16 = 0, to_utf16 = 0 WHERE note_id = $1`, [n]);
    }));
    await leavePending(note); await leavePending(calm);
    const w0 = await without();
    const refused = await onNode(a.node, () => recoverAnchors(a.ws, note).then(() => null, (e: { code?: string; name?: string }) => e.code ?? e.name ?? String(e)));
    expect(refused).toBe("sync_unit_in_conflict");
    expect(await heads()).toBe(1); // the heads stay
    await onNode(a.node, () => recoverAnchors(a.ws, calm));
    expect(await onNode(a.node, async () => (await q<{ s: string }>(`SELECT status AS s FROM block_anchors WHERE note_id = $1`, [calm])).rows.map((r) => r.s))).toEqual(["valid"]);
    expect(await without()).toBe(w0);
    // the rows were left by a write the stamp triggers stood aside for (leavePending), which no product path makes: a person's save, the product's way out of
    // two heads, writes the unit from the rows again, so the nodes end in a state a product write leaves (one more round and a full resend change nothing)
    await write(a, note, "Only paragraph here, B edited it, A saved it {plan}\n");
    await write(a, calm, "Only paragraph here, A saved it {plan}\n");
  }, 600_000);

  // round 3, point 1: a note with no anchor writes no unit, so a bundle can bring a body and nothing of the anchors. Every note whose body, anchors unit or anchor rows a
  // bundle changes is expanded (RowSource.bearsOn), so the rows follow the stored body on every node, whatever came with the body.
  it("round 3, 1: a bundle that brings only a body still writes the anchor rows: the anchor of the losing write is lost, the same on three nodes", async () => {
    const { a, b, c } = await threeNodes(13);
    const note = await newNote(a, "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1", "Body only");
    await write(a, note, "First paragraph here\n\nSecond paragraph here\n");
    for (const p of [b, c]) await exchange(a, p);
    const bBody = "First paragraph here\n\nSecond paragraph here {plan}\n";
    await write(b, note, bBody); // B tags a paragraph: an anchor X and the note's first unit
    await write(a, note, "First paragraph here, A edited it\n\nSecond paragraph here\n"); // later, so it wins; A holds no anchor and writes no unit
    await exchange(a, b); await exchange(b, a); await exchange(b, c); await exchange(a, c);
    const [ra, rb, rc] = [await replicated(a, note), await replicated(b, note), await replicated(c, note)];
    expect(rb).toEqual(ra);
    expect(rc).toEqual(ra);
    expect(await body(b, note)).toBe("First paragraph here, A edited it\n\nSecond paragraph here\n");
    // no head is measured on the stored body: every anchor row is lost, standing nowhere, measured on the newest head's body (so the next save looks it up)
    expect(ra.anchors.map((r) => JSON.parse(r))).toEqual([expect.objectContaining({ status: "lost", from: 0, to: 0, cf: null, pending: false, hash: sha256Hex(bBody) })]);
  }, 600_000);

  // round 3, point 1: a bundle that brings only a body can make another head of the unit the one that goes with the stored body: the rows follow it.
  it("round 3, 1: a body-only bundle makes another head the one on the stored body: the receiver's rows show that head", async () => {
    const { a, b } = await threeNodes(14);
    const note = await newNote(a, "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2", "Head switch");
    const b1 = "Only paragraph here {plan}\n";
    await write(a, note, b1);
    await exchange(a, b);
    await write(b, note, "Only paragraph here, B edited it {plan}\n");
    await onNode(a.node, () => withTransaction(() => seedQ(`UPDATE block_anchors SET status = 'lost', from_utf16 = 0, to_utf16 = 0 WHERE note_id = $1`, [note]))); // A's head on b1
    await exchange(a, b); await exchange(b, a); // the 8b state: B's body, two heads
    // a write of the body alone back to b1 on B (a fixture: no product path writes a body without its anchors on a note that has them)
    await onNode(b.node, () => withTransaction(() => seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [note, b1])));
    await exchange(b, a);
    expect(await body(a, note)).toBe(b1);
    expect(JSON.parse((await replicated(a, note)).anchors[0]!)).toMatchObject({ status: "lost", from: 0, to: 0, hash: sha256Hex(b1) }); // A's head, on b1
    // B's body was written without its anchors (the fixture above; no product path does): B's rows still stand on the body B wrote before. A person's save on
    // B, the product's way out, writes body and anchors together, so the nodes end in a state a product write leaves
    await write(b, note, "Only paragraph here, B saved it again {plan}\n");
  }, 600_000);

  // A11: a note whose anchors unit has two heads (two devices edited one paragraph), taken by three nodes in different orders:
  // every node's anchor rows (what replicates of them) are the same, and one more round and a full resend change none of them. No fixture writes a row here.
  it("A11: two heads of a note's anchors unit taken in different orders: the same anchor rows on three nodes, unchanged by one more round and a full resend", async () => {
    const { a, b, c } = await threeNodes(17);
    const note = await newNote(a, "a11a11a1-1a11-4a11-8a11-a11a11a11a11", "Two heads");
    await write(a, note, "First paragraph here {plan}\n\nSecond paragraph {^two}\n");
    for (const p of [b, c]) await exchange(a, p);
    await write(a, note, "First paragraph here, A edited it {plan}\n\nSecond paragraph {^two}\n");
    await write(b, note, "First paragraph here, B edited it {plan}\n\nSecond paragraph, B too {^two}\n");
    await exchange(a, c); await exchange(b, c); // C: A first
    await exchange(b, a); // A: its own, then B's
    await exchange(a, b); // B: its own, then A's
    const all = async () => [await replicated(a, note), await replicated(b, note), await replicated(c, note)].map((r) => r.anchors);
    const first = await all();
    expect(first[1], "B").toEqual(first[0]); expect(first[2], "C").toEqual(first[0]);
    for (const [x, y] of [[a, b], [b, c], [c, a]] as const) await exchange(x, y);
    for (const [x, y] of [[a, b], [b, a], [a, c], [c, b]] as const) await resendAll(x, y);
    expect(await all()).toEqual(first);
  }, 600_000);

  // round 3, point 2: an anchor the chosen head does not name takes its words from the newest head that names it, not from the row this node made: C made the row from
  // A's first write (quote q1), A then changed the words (q4) in a write of places only, and B's body (no head on it) wins. Before: C kept q1, A and B had q4.
  it("round 3, 2: an anchor no chosen head names has the same words on three nodes, whatever bundle each took first", async () => {
    const { a, b, c } = await threeNodes(15);
    const note = await newNote(a, "f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3", "Words");
    await exchange(a, b); await exchange(a, c);
    await write(a, note, "Only paragraph here {plan}\n");
    await exchange(a, c); // C makes X's row from A's first write
    await onNode(a.node, () => withTransaction(() => seedQ(`UPDATE block_anchors SET quote = 'the words of the newest head' WHERE note_id = $1`, [note])));
    await write(b, note, "A body B wrote, with no anchor in it\n"); // later than A's writes, so it wins; B holds no anchor
    // C takes B's body first, so A's newer head arrives when no head goes with C's stored body (it is never chosen there); B makes X's row from A's current row (q4)
    await exchange(b, c); await exchange(a, c); await exchange(a, b); await exchange(b, a);
    const [ra, rb, rc] = [await replicated(a, note), await replicated(b, note), await replicated(c, note)];
    expect(rb).toEqual(ra);
    expect(rc).toEqual(ra);
    expect(JSON.parse(ra.anchors[0]!)).toMatchObject({ status: "lost", quote: "the words of the newest head" });
  }, 600_000);

  // round 3, point 11: a person's save on a node whose rows show a head that is not the newest (the 8b state) writes the unit from those rows as a person: the other head
  // is settled, and the nodes agree after one exchange.
  it("round 3, 11: a save on a note in the 8b state settles the unit's heads; both nodes agree", async () => {
    const { a, b } = await threeNodes(16);
    const note = await newNote(a, "f4f4f4f4-f4f4-4f4f-8f4f-f4f4f4f4f4f4", "Settle");
    await write(a, note, "Only paragraph here {plan}\n");
    await exchange(a, b);
    await write(b, note, "Only paragraph here, B edited it {plan}\n");
    await onNode(a.node, () => withTransaction(() => seedQ(`UPDATE block_anchors SET status = 'lost', from_utf16 = 0, to_utf16 = 0 WHERE note_id = $1`, [note])));
    await exchange(a, b); await exchange(b, a);
    await write(a, note, "Only paragraph here, B edited it, A saved again {plan}\n");
    await exchange(a, b); await exchange(b, a);
    expect(await replicated(b, note)).toEqual(await replicated(a, note));
    for (const p of [a, b]) expect(await unitHeads(p, note), p.name).toBe(0);
    for (const p of [a, b]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
  }, 600_000);

  // round 3, point 11: a note deleted for good on one node: its unit and anchor rows go with it, and the deletion travels.
  it("round 3, 11: a note deleted for good: the other node holds no note, no unit and no anchor row after the exchange", async () => {
    const { a, b } = await threeNodes(17);
    const note = await newNote(a, "f5f5f5f5-f5f5-4f5f-8f5f-f5f5f5f5f5f5", "Purged");
    await write(a, note, "Only paragraph here {plan}\n");
    await exchange(a, b);
    await onNode(a.node, () => seedQ(`DELETE FROM content_nodes WHERE id = $1`, [note]));
    await exchange(a, b);
    const left = (p: Peer) => onNode(p.node, async () => (await q<{ n: number; u: number; r: number }>(
      `SELECT (SELECT count(*)::int FROM content_nodes WHERE id = $1) AS n, (SELECT count(*)::int FROM note_anchor_places WHERE note_id = $1) AS u,
              (SELECT count(*)::int FROM block_anchors WHERE note_id = $1) AS r`, [note])).rows[0]);
    expect(await left(b)).toEqual({ n: 0, u: 0, r: 0 });
  }, 600_000);

  // A note deleted for good: its anchors, paragraph rows and unit go with it on every node, and nothing of them is left in the stamp tables (round 6, point 3: not the
  // note's text in a head of its unit either). Three versions: the exchange happened before the delete; A wrote the note's anchors after it and deleted the note before
  // sending (round 6, point 4); the note's anchors unit was in conflict (two heads, each with the note's words) when A deleted it.
  for (const version of ["sent before", "an unsent anchor write", "a unit in conflict"] as const) for (const order of ORDERS) {
    it(`round 5, 1 / round 6, 3: a note deleted for good (${version}; ${order}): its anchors, paragraph rows and unit go with it on both nodes, nothing of them left in the stamps`, async () => {
      const { a, b } = await threeNodes(23);
      const note = await newNote(a, "f9f9f9f9-f9f9-4f9f-8f9f-f9f9f9f9f9f9", "Purged with rows");
      const body = "First paragraph here {plan}\n\nSecond paragraph here {plan}\n\n- [ ] a task line {task}\n";
      await write(a, note, body);
      await exchange(a, b);
      if (version === "an unsent anchor write") await write(a, note, "A new opening paragraph, never sent {plan}\n\n" + body.replace("Second paragraph", "Second paragraph, edited"));
      if (version === "a unit in conflict") {
        await write(a, note, body.replace("First paragraph here", "First paragraph here as A wrote it"));
        await write(b, note, body.replace("Second paragraph here", "Second paragraph here as B wrote it"));
        await exchange(a, b); await exchange(b, a);
        expect(await unitHeads(a, note)).toBeGreaterThan(0);
      }
      const keys = await onNode(a.node, async () => [
        ...(await q<{ k: string }>(`SELECT anchor_id AS k FROM block_anchors WHERE note_id = $1`, [note])).rows.map((r) => r.k),
        ...(await q<{ k: string }>(`SELECT id::text AS k FROM block_nodes WHERE note_id = $1`, [note])).rows.map((r) => r.k), note]);
      expect(keys.length).toBeGreaterThan(4);
      await purge(a, note);
      await settle(a, b, order);
      const left = (p: Peer) => onNode(p.node, async () => (await q<{ n: number; u: number; r: number; p: number; s: number; w: number }>(
        `SELECT (SELECT count(*)::int FROM content_nodes WHERE id = $1) AS n, (SELECT count(*)::int FROM note_anchor_places WHERE note_id = $1) AS u,
                (SELECT count(*)::int FROM block_anchors WHERE note_id = $1) AS r, (SELECT count(*)::int FROM block_nodes WHERE note_id = $1) AS p,
                (SELECT count(*)::int FROM sync_stamps WHERE workspace_id = $2 AND table_name IN ('block_anchors', 'block_nodes', 'note_anchor_places') AND row_key = ANY($3)) +
                (SELECT count(*)::int FROM sync_stamp_heads WHERE workspace_id = $2 AND table_name IN ('block_anchors', 'block_nodes', 'note_anchor_places') AND row_key = ANY($3)) AS s,
                (SELECT count(*)::int FROM sync_stamp_heads WHERE workspace_id = $2 AND value LIKE '%paragraph here%')
                + (SELECT count(*)::int FROM sync_stamps WHERE workspace_id = $2 AND kept_value::text LIKE '%paragraph here%') AS w`, [note, p.ws, keys])).rows[0]);
      for (const p of [a, b]) expect(await left(p), p.name).toEqual({ n: 0, u: 0, r: 0, p: 0, s: 0, w: 0 });
      expect(await goneStamps(b)).toEqual(await goneStamps(a));
      for (const p of [a, b]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
    }, 600_000);
  }

  // Round 7, point 1: the stamps a row that went with its note keeps are written back onto what the node held of it (its heads included), never inserted a second time:
  // each case below refused every later bundle for ever before (a head inserted twice, 23505 -> bundle_unique_clash). Both orders; stamps AND heads compared unfiltered.
  for (const order of ORDERS) {
    it(`round 7, 1: a paragraph row made on both nodes with the same id (two creations), moved into a note A then deletes for good (${order}): taken, the same on both`, async () => {
      const { a, b } = await threeNodes(28);
      const note = await newNote(a, "f1a1f1a1-f1a1-4f1a-8f1a-f1a1f1a1f1a1", "Two creations");
      await write(a, note, "A paragraph here\n");
      const md = await body(a, note);
      const x = "r7twocreate1", row = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f01";
      await stampedSql(a, `INSERT INTO block_anchors (workspace_id, anchor_id, note_id, from_utf16, to_utf16, at_body_hash, quote) VALUES ($1, $2, $3, 0, 16, $4, 'A paragraph here')`, [a.ws, x, note, sha256Hex(md)]);
      await exchange(a, b);
      for (const p of [a, b]) await stampedSql(p, `INSERT INTO block_nodes (id, workspace_id, note_id, block_ref, kind, anchor_id) VALUES ($1, $2, $3, 'r7ref', 'paragraph', $4)`, [row, p.ws, note, x]);
      await exchange(a, b); await exchange(b, a);
      expect(await onNode(a.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'block_nodes' AND row_key = $2 AND field = '*'`, [a.ws, row])).rows[0]!.n))).toBe(1);
      const target = await newNote(a, "f1a2f1a2-f1a2-4f1a-8f1a-f1a2f1a2f1a2", "Moved into");
      await stampedSql(a, `UPDATE block_nodes SET note_id = $2 WHERE id = $1`, [row, target]);
      await purge(a, target);
      await settle(a, b, order);
      for (const p of [a, b]) expect(await paragraphOf(p, row), p.name).toEqual([]);
      expect(await keyStamps(b, [row, x])).toEqual(await keyStamps(a, [row, x]));
      for (const p of [a, b]) expect(onlyIds(await keptValues(p, [row, x])), p.name).toBe(true);
    }, 600_000);

    it(`round 7, 1: a paragraph row moved on both nodes at once (its note in conflict), another field written, the winning note deleted for good on A (${order}): taken, the same on both`, async () => {
      const { a, b } = await threeNodes(29);
      const note = await newNote(a, "f2a1f2a1-f2a1-4f2a-8f2a-f2a1f2a1f2a1", "Source");
      await write(a, note, "A paragraph here\n");
      const md = await body(a, note);
      const x = "r7conflict01", row = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f02";
      await stampedSql(a, `INSERT INTO block_anchors (workspace_id, anchor_id, note_id, from_utf16, to_utf16, at_body_hash, quote) VALUES ($1, $2, $3, 0, 16, $4, 'A paragraph here')`, [a.ws, x, note, sha256Hex(md)]);
      await stampedSql(a, `INSERT INTO block_nodes (id, workspace_id, note_id, block_ref, kind, anchor_id) VALUES ($1, $2, $3, 'r7ref', 'paragraph', $4)`, [row, a.ws, note, x]);
      const n2 = await newNote(a, "f2a2f2a2-f2a2-4f2a-8f2a-f2a2f2a2f2a2", "To A's");
      const n3 = await newNote(a, "f2a3f2a3-f2a3-4f2a-8f2a-f2a3f2a3f2a3", "To B's");
      await exchange(a, b);
      await stampedSql(a, `UPDATE block_nodes SET note_id = $2 WHERE id = $1`, [row, n2]);
      await stampedSql(b, `UPDATE block_nodes SET note_id = $2 WHERE id = $1`, [row, n3]);
      await exchange(a, b); await exchange(b, a);
      const won = (await paragraphOf(a, row))[0]!.note;
      expect((await paragraphOf(b, row))[0]!.note).toBe(won);
      await stampedSql(a, `UPDATE block_nodes SET task_id = $2 WHERE id = $1`, [row, note]); // another field of the row (what blockTasks.ts writes)
      await purge(a, won);
      await settle(a, b, order);
      for (const p of [a, b]) expect(await paragraphOf(p, row), p.name).toEqual([]);
      expect(await keyStamps(b, [row, x])).toEqual(await keyStamps(a, [row, x]));
      // the note's conflict is kept as a head on both: what is kept is ids
      for (const p of [a, b]) expect((await keptValues(p, [row])).some((h) => h.f === "note"), p.name).toBe(true);
      for (const p of [a, b]) expect(onlyIds(await keptValues(p, [row, x])), p.name).toBe(true);
    }, 600_000);

    // Round 7, point 3 (round 8: the write keeps its value): X's paragraph row is in a child note C on both (moved there by the product's selection move); A sets its
    // task and deletes C for good (the row's stamps stay, each with its value: it was moved there); B at the same time moves the row back into the parent, a newer write
    // of its note. The row stays where B put it, on both, and its task is A's later one: the write travelled with its value. Round 7 lost it (and the column showed
    // whatever each holder had); round 6 wrote it as NULL.
    it(`round 7, 3: a write on a row that went with its note, against a newer move of the row elsewhere (${order}): the write keeps its value, the same on both`, async () => {
      const { a, b } = await threeNodes(30);
      const n1 = await newNote(a, "f3a1f3a1-f3a1-4f3a-8f3a-f3a1f3a1f3a1", "Parent");
      await write(a, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
      const x = await firstAnchor(a, n1);
      const child = await toChild(a, n1, x, "selection");
      const held = await newNote(a, "f3a2f3a2-f3a2-4f3a-8f3a-f3a2f3a2f3a2", "The task both hold");
      const later = await newNote(a, "f3a3f3a3-f3a3-4f3a-8f3a-f3a3f3a3f3a3", "The task A sets later");
      const row = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE workspace_id = $1 AND anchor_id = $2`, [a.ws, x])).rows[0]!.id);
      await stampedSql(a, `UPDATE block_nodes SET task_id = $2 WHERE id = $1`, [row, held]);
      await exchange(a, b); await exchange(b, a);
      expect((await paragraphOf(b, row))[0]).toEqual({ note: child, task: held });
      await stampedSql(a, `UPDATE block_nodes SET task_id = $2 WHERE id = $1`, [row, later]);
      await purge(a, child);
      // B moves the row back into the parent at the same time: what carryBlockRow writes (the product's expand-child mints new anchors and rows for text taken back: it
      // does not move this one)
      await stampedSql(b, `UPDATE block_nodes SET note_id = $2 WHERE id = $1`, [row, n1]);
      await settle(a, b, order);
      // A's later task, never NULL and not what each holder happened to hold
      for (const p of [a, b]) expect(await paragraphOf(p, row), p.name).toEqual([{ note: n1, task: later }]);
      for (const p of [a, b]) expect(onlyIds(await keptValues(p, [row, x])), p.name).toBe(true);
      expect(await keyStamps(b, [row, x])).toEqual(await keyStamps(a, [row, x]));
      for (const p of [a, b]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
    }, 600_000);
  }

  // Round 8 (P1-P3): a write says the same on every node that holds it (its value, kept with its stamp where no row holds it), a field shows what its heads say, and
  // nodes that exchanged to the end exchange nothing more and are never refused (`settle` ends with one more quiet round). Each with the product's moves.
  for (const order of ORDERS) {
    // 1 (a): both nodes move the same paragraph (its anchor and its row) into a child note of their own and delete that child for good. Before, the `note` of the
    // losing move was stored as a head with a NULL value, sent on, and refused ("a paragraph row has no note") by every node after: that direction stuck for ever.
    it(`round 8, 1 (a): two nodes each move a paragraph into a child note and delete it for good (${order}): never refused, nothing left, the same stamps on both`, async () => {
      const { a, b } = await threeNodes(31);
      const n1 = await newNote(a, "f4a1f4a1-f4a1-4f4a-8f4a-f4a1f4a1f4a1", "Parent");
      await write(a, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
      await exchange(a, b);
      const x = await firstAnchor(a, n1);
      const row = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE workspace_id = $1 AND anchor_id = $2`, [a.ws, x])).rows[0]!.id);
      const ca = await toChild(a, n1, x, "selection");
      const cb = await toChild(b, n1, x, "selection");
      await purge(a, ca); await purge(b, cb);
      await settle(a, b, order);
      for (const p of [a, b]) expect(await whereIs(p, x), p.name).toEqual({ anchor: [], row: [] });
      expect(await keyStamps(b, [row, x])).toEqual(await keyStamps(a, [row, x]));
      for (const p of [a, b]) expect(onlyIds(await keptValues(p, [row, x])), p.name).toBe(true);
      // the two moves are both kept, each with the child it named: a head of `note` on the row and on the anchor
      for (const p of [a, b]) expect((await keptValues(p, [row, x])).filter((h) => h.f === "note").map((h) => h.v).sort(), p.name).toEqual([ca, ca, cb, cb].sort());
    }, 600_000);

    // 1 (b): A moves the paragraph into a child note and deletes it for good; B moves it into a child note of its own, later, which stays. B holds the row in its child;
    // A's move is a head of `note` on B. Before, B stored that head with a NULL value and every bundle B sent after was refused.
    it(`round 8, 1 (b): A moves a paragraph into a child note and deletes it, B moves it later into one that stays (${order}): in B's child on both, never refused`, async () => {
      const { a, b } = await threeNodes(32);
      const n1 = await newNote(a, "f5a1f5a1-f5a1-4f5a-8f5a-f5a1f5a1f5a1", "Parent");
      await write(a, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
      await exchange(a, b);
      const x = await firstAnchor(a, n1);
      const row = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE workspace_id = $1 AND anchor_id = $2`, [a.ws, x])).rows[0]!.id);
      const ca = await toChild(a, n1, x, "selection");
      await purge(a, ca);
      const cb = await toChild(b, n1, x, "selection");
      await settle(a, b, order);
      for (const p of [a, b]) expect(await whereIs(p, x), p.name).toEqual({ anchor: [cb], row: [cb] });
      expect(await replicated(b, cb)).toEqual(await replicated(a, cb));
      expect(await keyStamps(b, [row, x])).toEqual(await keyStamps(a, [row, x]));
      for (const p of [a, b]) expect(onlyIds(await keptValues(p, [row, x])), p.name).toBe(true);
      for (const p of [a, b]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
    }, 600_000);
  }
  for (const first of ["A", "D"] as const) {
    it(`round 8, 2: a star of three (H, A, D): H writes the task and deletes the note, A and D move the row back, D writes the task too (H sends to ${first} first): the same on all three, never refused`, async () => {
      const { h, a, d, n1, x, row, t } = await heldByAll(first === "A" ? 33 : 34, first === "A" ? "f6a1f6a" : "f6b1f6b");
      await stampedSql(h, `UPDATE block_nodes SET task_id = $2 WHERE id = $1`, [row, t.T1]);
      const child = (await paragraphOf(h, row))[0]!.note;
      await purge(h, child);
      await stampedSql(a, `UPDATE block_nodes SET note_id = $2 WHERE id = $1`, [row, n1]);
      await stampedSql(d, `UPDATE block_nodes SET note_id = $2, task_id = $3 WHERE id = $1`, [row, n1, t.T5]);
      // point 3: what an event says was taken is what the column then shows
      const r = await exchange(h, a);
      const said = r.events.filter((e) => e.address.table === "block_nodes" && e.address.row === row && e.address.field === "task").map((e) => e.result.unit[0]!.value);
      expect(said).toEqual([(await paragraphOf(a, row))[0]!.task]);
      await star(h, a, d, first);
      const shown = await paragraphOf(h, row);
      expect(shown.length).toBe(1);
      expect([t.T1, t.T5]).toContain(shown[0]!.task); // the later of the two concurrent task writes
      for (const p of [a, d]) expect(await paragraphOf(p, row), p.name).toEqual(shown);
      for (const p of [a, d]) expect(await keyStamps(p, [row, x]), p.name).toEqual(await keyStamps(h, [row, x]));
      // both task writes are kept, each with its value: the winner in the column, the other a head (a conflict a person sees)
      expect((await taskStamps(h, row)).filter((l) => l.startsWith("h ")).map((l) => l.split(" ")[2]).concat(shown[0]!.task!).sort()).toEqual([t.T1, t.T5].sort());
      for (const p of [h, a, d]) expect(onlyIds(await keptValues(p, [row, x])), p.name).toBe(true);
    }, 900_000);

    // The holders' columns differ and no write with a value is on its way: D set the task to T7 and sent it to H only; H, having seen it, sets T1 and deletes the note.
    // A (still at T0) and D (at T7) moved the row back meanwhile. Before, each showed its own column under H's stamp (A T0, D T7) and sent it on as H's write.
    it(`round 8, 2: the holders' columns differ and no write with a value is on its way (H sends to ${first} first): H's write, with its value, on all three`, async () => {
      const { h, a, d, n1, x, row, t } = await heldByAll(first === "A" ? 35 : 36, first === "A" ? "f6c1f6c" : "f6d1f6d");
      await stampedSql(d, `UPDATE block_nodes SET task_id = $2 WHERE id = $1`, [row, t.T7]);
      await exchange(d, h);
      expect((await paragraphOf(h, row))[0]!.task).toBe(t.T7);
      await stampedSql(h, `UPDATE block_nodes SET task_id = $2 WHERE id = $1`, [row, t.T1]);
      await purge(h, (await paragraphOf(h, row))[0]!.note);
      await stampedSql(a, `UPDATE block_nodes SET note_id = $2 WHERE id = $1`, [row, n1]);
      await stampedSql(d, `UPDATE block_nodes SET note_id = $2 WHERE id = $1`, [row, n1]);
      await star(h, a, d, first);
      for (const p of [h, a, d]) expect(await paragraphOf(p, row), p.name).toEqual([{ note: n1, task: t.T1 }]);
      for (const p of [a, d]) expect(await keyStamps(p, [row, x]), p.name).toEqual(await keyStamps(h, [row, x]));
      for (const p of [h, a, d]) expect(await taskStamps(p, row), p.name).toEqual(await taskStamps(h, row));
      for (const p of [h, a, d]) expect(onlyIds(await keptValues(p, [row, x])), p.name).toBe(true);
    }, 900_000);
  }

  // A hidden row's text is no unit: a node that did not see the last edit before the paragraph went holds an older one, unless it is taken from what did travel
  // (the anchor's quote). The next save that brings the line back reads it as "the line before", so the two nodes would write different things to its task.
  it.each(["where the line was last edited", "on a node that never saw that edit"].flatMap((where) => ["the whole line", "only its {task}"].map((what) => ({ where, what }))))(
    "after removing $what, the row reads the same on every node, and putting the line back $where keeps the task's new name", async ({ where, what }) => {
    const { a, b, c } = await threeNodes(2);
    const note = await newNote(a, "2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b", "Errands");
    const all = async () => { for (let k = 0; k < 2; k++) for (const [x, y] of [[a, b], [a, c], [b, a], [c, a], [b, c], [c, b]] as const) await exchange(x, y); };
    await all();
    await write(a, note, "intro\n\n- [ ] buy milk and bread {task}\n\ntail\n");
    await all();
    const edited = (await body(a, note)).replace("bread", "eggs");
    await write(a, note, edited);
    const without = what === "the whole line" ? "intro\n\ntail\n" : edited.replace(" {task}", "");
    await write(a, note, without); // B and C get only this
    await all();
    const rowOf = (p: Peer) => onNode(p.node, async () => (await q<{ task_id: string; label: string; text_cache: string; kind: string; hidden: boolean }>(
      `SELECT task_id::text, label, text_cache, kind, hidden_at IS NOT NULL AS hidden FROM block_nodes WHERE note_id = $1`, [note])).rows);
    const onA = await rowOf(a);
    expect(onA).toMatchObject([{ hidden: true, kind: "listItem", label: "buy milk and eggs" }]);
    expect(onA[0]!.text_cache).toContain("buy milk and eggs");
    expect(await rowOf(b)).toEqual(onA);
    expect(await rowOf(c)).toEqual(onA);
    const task = onA[0]!.task_id;
    await onNode(a.node, () => a.call("POST", `/api/nodes/${task}/undelete`));
    await onNode(a.node, () => a.call("PATCH", `/api/nodes/${task}`, { title: "shop on friday" }));
    await all();
    await write(where === "where the line was last edited" ? a : b, note, edited);
    await all();
    for (const p of [a, b, c]) {
      expect(await onNode(p.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [task])).rows[0]!.title), p.name).toBe("shop on friday");
    }
  }, 180_000);

  it("a paragraph whose {tag} was taken out and typed back after the tag was renamed keeps the renamed tag", async () => {
    const { a, b, c } = await threeNodes(3);
    const note = await newNote(a, "3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c", "Reading");
    const all = async () => { for (let k = 0; k < 2; k++) for (const [x, y] of [[a, b], [a, c], [b, a], [c, a], [b, c], [c, b]] as const) await exchange(x, y); };
    await write(a, note, "a chapter to read {plan}\n");
    await all();
    const marked = await body(a, note);
    await write(a, note, marked.replace(" {plan}", ""));
    await all();
    const tagsOf = (p: Peer) => onNode(p.node, async () => (await q<{ title: string }>(
      `SELECT t.title FROM block_node_tags x JOIN block_nodes b ON b.id = x.block_node_id JOIN content_nodes t ON t.id = x.tag_id WHERE b.note_id = $1`, [note])).rows.map((r) => r.title));
    const tag = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title = 'plan'`, [a.ws])).rows[0]!.id);
    await onNode(a.node, () => a.call("PATCH", `/api/nodes/${tag}`, { title: "schedule" }));
    await all();
    await write(a, note, marked);
    await all();
    for (const p of [a, b, c]) expect(await tagsOf(p), p.name).toEqual(["schedule"]);
  }, 180_000);

  // Which words a paragraph's tags answered to travels only in its row's text: a node that first gets the paragraph after its `{…}` went has nothing else to tell it by.
  it.each(["B syncs for the first time", "a new node joins before the rename", "a new node joins after the rename"] as const)(
    "a paragraph whose {tag} was taken out before %s keeps the renamed tag when typed back there", async (how) => {
    const { a, b, c, world } = await threeNodes(4);
    const note = await newNote(a, "4d4d4d4d-4d4d-4d4d-8d4d-4d4d4d4d4d4d", "Reading");
    let nodes: Peer[] = [a, b, c];
    const all = async () => { for (let k = 0; k < 2; k++) for (const x of nodes) for (const y of nodes) if (x !== y) await exchange(x, y); };
    await write(a, note, "a chapter to read {plan}\n");
    const marked = await body(a, note);
    await write(a, note, marked.replace(" {plan}", ""));
    const tag = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title = 'plan'`, [a.ws])).rows[0]!.id);
    const rename = () => onNode(a.node, () => a.call("PATCH", `/api/nodes/${tag}`, { title: "schedule" }));
    const join = async () => {
      const nd = await openNode("d");
      open.push(nd);
      await fillFrom(nd, world, await capture(a.node, world, 12_000));
      const d = peerOf("D", nd, world);
      for (const x of nodes) { await admit(x, d); await admit(d, x); }
      await onNode(d.node, () => setModulesOn(d.ws, null));
      nodes = [...nodes, d];
      return d;
    };
    let typist = b;
    if (how === "a new node joins before the rename") typist = await join();
    await all();
    await rename();
    if (how === "a new node joins after the rename") typist = await join();
    await all();
    await write(typist, note, marked);
    await all();
    for (const p of nodes) expect(await onNode(p.node, async () => (await q<{ title: string }>(
      `SELECT t.title FROM block_node_tags x JOIN block_nodes n ON n.id = x.block_node_id JOIN content_nodes t ON t.id = x.tag_id WHERE n.note_id = $1`, [note])).rows.map((r) => r.title)), p.name).toEqual(["schedule"]);
  }, 180_000);
});
