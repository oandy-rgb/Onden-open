// The anchorsReplicated suite, part 3: paragraphs moved into child notes (rounds 5 and 6), the anchors unit's two heads settled, twin
// task lines written on two nodes, and task lines whose task went. What the suite is about: anchorsReplicated.integration.test.ts.
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { onNode } from "./helpers/distSim/realNode.js";
import { asCompared, capture, fillFrom, makeCaller, openNode } from "./helpers/stampedWorld.js";
import { keepShownVersion } from "../services/noteConflicts.js";
import type { ActorCtx } from "../types.js";
import { admit, exchange, peerOf, purgeAsOwner, resendAll, type Peer, settleOver, bothWays } from "./helpers/stampedBundleWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { applyJoinPage, finishJoin, joinProgress, startJoin } from "../services/stampedJoin.js";
import { seedQ } from "./helpers/seedQ.js";
import { rehomeAnchor, renameAnchor, retireAnchor } from "../services/blockAnchors/index.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { stampTransaction } from "../spine/stamps.js";
import { updateTask } from "../modules/tasks/update.js";
import { lockReviewState, saveHold } from "../modules/review/state.js";
import { threeNodes, replicated, unitNotRows, unitHeads, headsOf, body, writeBodyByRoute as write, newReplicatedNote as newNote, settleBothWays as settle, purgeByRoute as purge, toChild, firstAnchor, whereIs, goneStamps, ORDERS, stampedSql, keyStamps, twinTasks, taskRows, shownTask, ownFields, progressOf, twinRecord, pairsHere, twinsWritten, JOINED, placeOf, rowStamps, taskLineOf, taskStatus, open, closeOpenNodes } from "./helpers/anchorsReplicatedWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterEach(closeOpenNodes);

describe.skipIf(!isTestDb)("a body write's anchors, paragraph rows and task notes on three nodes", () => {
  // Round 6, point 2: the rows moved into a note that is then deleted for good. Every case ended in a bundle refused for ever before (a NOT NULL note written, or the same
  // stamp with and without a value); each now leaves both nodes the same: the moved anchor and its paragraph row are on neither, and the stamps agree.
  for (const order of ORDERS) for (const how of ["block", "selection"] as const) {
    it(`round 6, 2 (a): A moves a paragraph into a child note (${how}) and deletes the child for good before sending (${order}): what was in the child is gone on both`, async () => {
      const { a, b } = await threeNodes(25);
      const n1 = await newNote(a, "fcfcfcfc-fcfc-4fcf-8fcf-fcfcfcfcfcfc", "Source");
      await write(a, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
      await exchange(a, b);
      const x = await firstAnchor(a, n1);
      const child = await toChild(a, n1, x, how);
      expect(await whereIs(a, x)).toEqual({ anchor: [child], row: how === "block" ? [n1] : [child] });
      await purge(a, child);
      await settle(a, b, order);
      for (const p of [a, b]) expect(await whereIs(p, x), p.name).toEqual({ anchor: [], row: how === "block" ? [n1] : [] });
      expect(await replicated(b, n1)).toEqual(await replicated(a, n1));
      expect(await goneStamps(b)).toEqual(await goneStamps(a));
      for (const p of [a, b]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
    }, 600_000);

    if (how === "block") it(`round 6, 2 (b): B moves a paragraph into a note that A deletes for good at the same time (${order}): the anchor and its row are gone on both`, async () => {
      const { a, b } = await threeNodes(26);
      const n2 = await newNote(a, "fdfdfdfd-fdfd-4fdf-8fdf-fdfdfdfdfdfd", "Parent");
      await write(a, n2, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
      const x = await firstAnchor(a, n2);
      const child = await toChild(a, n2, x);
      await exchange(a, b); await exchange(b, a);
      // B takes the child back into its parent (the product's way into a note that is there: expandChildNote); A deletes the parent for good
      await onNode(b.node, () => b.call("POST", `/api/nodes/${n2}/expand-child`, { child_id: child }));
      expect(await whereIs(b, x)).toEqual({ anchor: [n2], row: [n2] });
      await purge(a, n2);
      await settle(a, b, order);
      for (const p of [a, b]) expect(await whereIs(p, x), p.name).toEqual({ anchor: [], row: [] });
      expect(await goneStamps(b)).toEqual(await goneStamps(a));
      for (const p of [a, b]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
    }, 600_000);

    it(`round 6, 2 (c): a paragraph moved into a child note (${how}), sent, then the child deleted for good on A (${order}): the same stamps with and without values, what was in the child gone on both`, async () => {
      const { a, b } = await threeNodes(27);
      const n1 = await newNote(a, "fefefefe-fefe-4fef-8fef-fefefefefefe", "Source");
      await write(a, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
      const x = await firstAnchor(a, n1);
      const child = await toChild(a, n1, x, how);
      await exchange(a, b); await exchange(b, a);
      expect(await whereIs(b, x)).toEqual({ anchor: [child], row: how === "block" ? [n1] : [child] });
      await purge(a, child);
      await settle(a, b, order);
      for (const p of [a, b]) expect(await whereIs(p, x), p.name).toEqual({ anchor: [], row: how === "block" ? [n1] : [] });
      expect(await goneStamps(b)).toEqual(await goneStamps(a));
      for (const p of [a, b]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
    }, 600_000);
  }

  // round 3, point 11: an anchor deleted on A (its `*` a tombstone, and A's unit without it) while B writes its words (a write of places only): the two agree.
  it("round 3, 11: an anchor's removal against a concurrent write of its place: both nodes agree", async () => {
    const { a, b } = await threeNodes(18);
    const note = await newNote(a, "f6f6f6f6-f6f6-4f6f-8f6f-f6f6f6f6f6f6", "Removed");
    await write(a, note, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
    await exchange(a, b);
    const first = (p: Peer) => onNode(p.node, async () => (await q<{ id: string }>(`SELECT anchor_id AS id FROM block_anchors WHERE note_id = $1 ORDER BY from_utf16 LIMIT 1`, [note])).rows[0]!.id);
    const x = await first(a);
    await onNode(a.node, () => withTransaction(() => seedQ(`DELETE FROM block_anchors WHERE anchor_id = $1 AND workspace_id = $2`, [x, a.ws])));
    await onNode(b.node, () => withTransaction(() => seedQ(`UPDATE block_anchors SET quote = 'B wrote these words' WHERE anchor_id = $1 AND workspace_id = $2`, [x, b.ws])));
    await exchange(a, b); await exchange(b, a);
    expect(await replicated(b, note)).toEqual(await replicated(a, note));
  }, 600_000);

  // round 3, point 11: an anchor rehomed into another note, and an anchor renamed: both notes' units follow their rows, on the writer and on the receiver.
  it("round 3, 11: rehome between two notes and rename: both units follow, the same on both nodes", async () => {
    const { a, b } = await threeNodes(19);
    const n1 = await newNote(a, "f7f7f7f7-f7f7-4f7f-8f7f-f7f7f7f7f7f7", "From");
    const n2 = await newNote(a, "f8f8f8f8-f8f8-4f8f-8f8f-f8f8f8f8f8f8", "To");
    await write(a, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
    const n2Body = "A paragraph of the other note\n";
    await write(a, n2, n2Body);
    await exchange(a, b);
    const [x, y] = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT anchor_id AS id FROM block_anchors WHERE note_id = $1 ORDER BY from_utf16`, [n1])).rows.map((r) => r.id));
    await onNode(a.node, () => withEventTransaction(a.ws, async () => {
      await stampTransaction(a.ws, a.owner.id, { system: false, notAPerson: false });
      expect(await rehomeAnchor(a.ws, x!, n2, n2Body, { from: 0, to: n2Body.length - 1 })).toBe(true);
      expect(await renameAnchor(a.ws, n1, y!, "renamed0001")).toBe(true);
    }));
    for (const p of [a]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
    await exchange(a, b);
    for (const n of [n1, n2]) expect(await replicated(b, n)).toEqual(await replicated(a, n));
    expect(await unitNotRows(b)).toEqual({ differ: 0, missing: 0 });
  }, 600_000);

  // round 3, point 11: a node that joins by snapshot while a note is in the 8b state. Pinned as refused until own-node-transport batch 2 (snapshot_foreign_origin: every node in
  // that state holds another node's stamps); now the source names the other origin it holds (`brought`) and the joiner takes the unit with both heads as it is. "Joining then
  // one more bundle" is re-checked here, as the merge README asked when this gate opened: the joiner settles the unit with a save, and every node agrees.
  it("round 3, 11: a node in the 8b state is the source of a snapshot: the joiner holds the same heads and anchors; a save there settles them; every node agrees", async () => {
    const { a, b, world } = await threeNodes(20);
    const note = await newNote(a, "f9f9f9f9-f9f9-4f9f-8f9f-f9f9f9f9f9f9", "Joined");
    await write(a, note, "Only paragraph here {plan}\n");
    await exchange(a, b);
    await write(b, note, "Only paragraph here, B edited it {plan}\n");
    await onNode(a.node, () => withTransaction(() => seedQ(`UPDATE block_anchors SET status = 'lost', from_utf16 = 0, to_utf16 = 0 WHERE note_id = $1`, [note])));
    await exchange(b, a); // A: two heads
    expect(await unitHeads(a, note)).toBe(1);
    const nd = await openNode("d");
    open.push(nd);
    await fillFrom(nd, world, await capture(a.node!, world, 12_000));
    const d = peerOf("D", nd, world);
    await onNode(d.node, () => setModulesOn(d.ws, null));
    expect(await unitHeads(d, note)).toBe(1);
    expect(await replicated(d, note)).toEqual(await replicated(a, note));
    expect(await headsOf(d, note)).toEqual(await headsOf(a, note));
    await admit(a, d);
    expect((await resendAll(a, d)).stored, "the joiner holds everything its source holds").toBe(0);
    await write(d, note, "Only paragraph here, B edited it, D saved it {plan}\n");
    await exchange(d, a); await exchange(a, b); await exchange(a, d);
    for (const p of [a, b, d]) expect(await unitHeads(p, note), p.name).toBe(0);
    expect(await replicated(a, note)).toEqual(await replicated(d, note));
    expect(await replicated(b, note)).toEqual(await replicated(d, note));
    for (const p of [a, b, d]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
    expect((await resendAll(a, d)).stored).toBe(0);
    expect((await resendAll(d, a)).stored).toBe(0);
  }, 600_000);

  // round 3, point 7: on a note whose unit holds two heads (the 8b state), a write that is not a person's (an AI or an automation, stampTransaction notAPerson) is
  // refused with sync_unit_in_conflict; the heads stay. Since round 4 the unit is written after each statement, so it is the statement that fails, not the COMMIT.
  // The person sees the note among the notes with two versions and keeps one (services/noteConflicts.ts); then the same write is taken, on both nodes alike.
  it("round 3, 7: a write that is not a person's on a note in the 8b state is refused until a person keeps a version from the list; then it is taken, and both nodes agree", async () => {
    const { a, b, world } = await threeNodes(21);
    const note = await newNote(a, "fafafafa-fafa-4afa-8afa-fafafafafafa", "Not a person");
    await write(a, note, "Only paragraph here {plan}\n");
    await exchange(a, b);
    await write(b, note, "Only paragraph here, B edited it {plan}\n");
    await onNode(a.node, () => withTransaction(() => seedQ(`UPDATE block_anchors SET status = 'lost', from_utf16 = 0, to_utf16 = 0 WHERE note_id = $1`, [note])));
    await exchange(b, a);
    expect(await unitHeads(a, note)).toBe(1);
    const anchor = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT anchor_id AS id FROM block_anchors WHERE note_id = $1`, [note])).rows[0]!.id);
    let afterStatement = "not reached";
    const result = await onNode(a.node, () => withEventTransaction(a.ws, async () => {
      await stampTransaction(a.ws, a.owner.id, { notAPerson: true, system: false });
      await retireAnchor(a.ws, note, anchor);
      afterStatement = "the statement was taken"; // not reached: the unit is written at the end of the statement, which is refused
    }).then(() => "committed", (e: { code?: string }) => e.code ?? String(e)));
    expect(afterStatement).toBe("not reached");
    expect(result).toBe("sync_unit_in_conflict"); // ON001, spine/unitInConflict.ts
    expect(await unitHeads(a, note)).toBe(1);

    // own-node transport batch 7, item 4: the person sees the note in the list of notes with two versions (the same definition that refused the write above), keeps
    // the version this device shows, and the write that was refused is taken. B, which takes the choice, holds no other head either, and the two agree.
    const listed = await onNode(a.node, () => a.call("GET", "/api/sync/conflicts"));
    expect(listed.notes, "A lists the note, as text that differs").toEqual([{ note_id: note, title: "Not a person", parts: ["text"], shown: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect((await onNode(b.node, () => b.call("GET", "/api/sync/conflicts"))).notes, "B holds one head: nothing to choose there").toEqual([]);
    // who may not choose: a member who cannot read the note does not see it and cannot keep it; a delegated token is not a person
    const friend = makeCaller(world.friend);
    expect((await onNode(a.node, () => friend("GET", "/api/sync/conflicts"))).notes, "the friend cannot read the note").toEqual([]);
    expect(await onNode(a.node, () => friend("POST", `/api/sync/conflicts/${note}/keep-shown`, {}).then(() => "kept", (e: Error) => e.message)))
      .toMatch(/→ 40[34]/);
    expect(await onNode(a.node, () => keepShownVersion({ ...a.owner, tokenScope: { tokenId: "t", allowedTools: null, access: "write" } } as ActorCtx, a.ws, note).then(() => "kept", (e: { name?: string }) => e.name)))
      .toBe("AuthorityError");
    expect(await unitHeads(a, note), "nothing was chosen by those").toBe(1);
    const bodyBefore = await body(a, note);
    expect(await onNode(a.node, () => a.call("POST", `/api/sync/conflicts/${note}/keep-shown`, {}))).toEqual({ kept: 1 });
    expect(await unitHeads(a, note)).toBe(0);
    expect(await body(a, note), "keeping the shown version changes nothing the note shows").toBe(bodyBefore);
    expect((await onNode(a.node, () => a.call("GET", "/api/sync/conflicts"))).notes).toEqual([]);
    expect(await onNode(a.node, () => a.call("POST", `/api/sync/conflicts/${note}/keep-shown`, {})), "nothing left to choose").toEqual({ kept: 0 });
    const chosen = await onNode(a.node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_VERSION_CHOSEN'`, [note])).rows[0]!.n));
    expect(chosen, "the second keep chose nothing and recorded nothing").toBe(1);
    const again = await onNode(a.node, () => withEventTransaction(a.ws, async () => {
      await stampTransaction(a.ws, a.owner.id, { notAPerson: true, system: false });
      await retireAnchor(a.ws, note, anchor);
    }).then(() => "committed", (e: { code?: string }) => e.code ?? String(e)));
    expect(again, "the write that was refused is taken once the person chose").toBe("committed");
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) expect(await unitHeads(p, note), p.name).toBe(0);
    expect(await replicated(b, note)).toEqual(await replicated(a, note));
    for (const p of [a, b]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
  }, 600_000);

  // round 3, point 11: a review card on the paragraph of an anchor the losing write minted (8a). The card travels with its paragraph row and stays. The two writes
  // changed different paragraphs, so every node shows them merged (services/shownBody.ts; decision sync-merge-is-join point 4): the losing write's paragraph is in
  // the text the note shows, and its row is shown with it, the card on it. Its anchor row stays `lost` (anchors are measured on the stored body, the winning head).
  // A person's next save that drops the paragraph ends the heads; the row is then hidden on both, the card kept on it.
  it("round 3, 11: a review card on the paragraph of the losing write's anchor: kept, on a row shown while the merged view shows its paragraph, hidden once a save drops it", async () => {
    const { a, b } = await threeNodes(22);
    const note = await newNote(a, "fbfbfbfb-fbfb-4fbf-8fbf-fbfbfbfbfbfb", "Card");
    await write(a, note, "First paragraph stays {plan}\n\nSecond paragraph stays\n");
    await exchange(a, b);
    await write(a, note, "First paragraph stays {plan}\n\nSecond paragraph stays\n\nA new paragraph only A writes {plan}\n");
    await onNode(a.node, () => seedQ(`INSERT INTO function_refs (workspace_id, function_id, holder_block_id)
      SELECT $1, 'review', b.id FROM block_nodes b JOIN block_anchors x ON x.anchor_id = b.anchor_id AND x.workspace_id = b.workspace_id
       WHERE b.note_id = $2 AND x.quote = 'A new paragraph only A writes {plan}'`, [a.ws, note]));
    await write(b, note, "First paragraph stays {plan}\n\nSecond paragraph stays, B edited it\n"); // later: its body wins
    await exchange(a, b); await exchange(b, a);
    const card = (p: Peer) => onNode(p.node, async () => (await q<{ cards: number; hidden: boolean | null; status: string | null }>(
      `SELECT (SELECT count(*)::int FROM function_refs r JOIN block_nodes b ON b.id = r.holder_block_id WHERE b.note_id = $1 AND r.function_id = 'review') AS cards,
              (SELECT ${asCompared("block_nodes", "hidden_at", "b.hidden_at")} FROM block_nodes b JOIN block_anchors x ON x.anchor_id = b.anchor_id AND x.workspace_id = b.workspace_id
                WHERE b.note_id = $1 AND x.quote = 'A new paragraph only A writes {plan}') AS hidden,
              (SELECT x.status FROM block_anchors x WHERE x.note_id = $1 AND x.quote = 'A new paragraph only A writes {plan}') AS status`, [note])).rows[0]!);
    const exchanged = [await card(a), await card(b)];
    expect(exchanged[1]).toEqual(exchanged[0]);
    // the card came along with its paragraph row; the paragraph is in the merged text both nodes show, so its row is not hidden (deriveBlockRows reads the shown text)
    expect(exchanged[0]).toEqual({ cards: 1, hidden: false, status: "lost" });
    const shownOn = (p: Peer) => onNode(p.node, async () => (await q<{ m: string }>(`SELECT markdown AS m FROM note_shown_bodies WHERE node_id = $1`, [note])).rows[0]?.m);
    expect([await shownOn(a), await shownOn(b)]).toEqual(Array(2).fill("First paragraph stays {plan}\n\nSecond paragraph stays, B edited it\n\nA new paragraph only A writes {plan}\n"));
    await write(a, note, "First paragraph stays {plan}\n\nSecond paragraph stays, B edited it, A saved\n");
    await exchange(a, b); await exchange(b, a);
    const saved = [await card(a), await card(b)];
    // the save dropped the paragraph: the card stays, on a hidden paragraph row on both (hidden_at is derived on each node, only whether it is set compared:
    // DERIVED_PER_NODE_COLUMNS)
    expect(saved).toEqual([{ cards: 1, hidden: true, status: "lost" }, { cards: 1, hidden: true, status: "lost" }]);
  }, 600_000);

  it("9: the same new task line written on two nodes: one row shown on both, and the kept task reads as one with the twin, the later write of each field, before any save", async () => {
    const { a, b } = await threeNodes(10);
    const { note, twin, kept } = await twinsWritten(a, b, "bebebebe-bebe-4ebe-8ebe-bebebebebebe");
    expect((await taskRows(a, note)).filter((r) => !r.hidden)).toHaveLength(1);
    expect(await taskRows(b, note)).toEqual(await taskRows(a, note));
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) {
      expect(await shownTask(p, kept.task), `${p.name}: the kept task, before any save`).toEqual(JOINED);
      expect(await progressOf(p, kept.id), p.name).toBe('{"reps":3}');
      expect(await ownFields(p, kept.task), `${p.name}: nothing written to the kept task`).toEqual({ _task_deadline: "2026-12-24" });
      expect(await ownFields(p, twin.task), `${p.name}: the twin keeps its own`).toEqual({ _task_deadline: "2026-12-22", _task_remind_at: "2026-12-20T09:00", _task_when: "2026-12-20" });
    }
    // the next save on each keeps the shown row, puts the twin task in the trash and writes the pair down on it; the kept task reads as before
    await write(a, note, "Intro, edited\n\n- [ ] the shared task {task}\n");
    await write(b, note, "Intro, edited\n\n- [ ] the shared task {task}\n");
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) {
      expect((await taskRows(p, note)).map((r) => [r.id, r.hidden, r.trashed]), p.name).toEqual([[twin.id, true, true], [kept.id, false, false]].sort());
      expect(await twinRecord(p, twin.task), p.name).toEqual([kept.task]);
      expect(await shownTask(p, kept.task), p.name).toEqual(JOINED);
      expect(await pairsHere(p), p.name).toEqual([`${twin.task}>${kept.task}`]);
    }
  }, 600_000);

  // The view is a function of the writes a node holds, so who arrives first does not matter: three nodes, the kept task written on A while the twin's writes are on
  // their way from B, and C, which takes the two lines in either order, or nothing until A's save ended the two heads (C never holds two heads: it finds the pair
  // by what that save wrote down).
  for (const order of ["C takes A first", "C takes B first", "C takes only the end"] as const) {
    it(`9, orders (${order}): the kept task reads the same on three nodes, the later write of each field`, async () => {
      const { a, b, c } = await threeNodes(11);
      const { note, twin, kept } = await twinsWritten(a, b, "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc");
      if (order === "C takes A first") { await exchange(a, c); await exchange(b, c); }
      if (order === "C takes B first") { await exchange(b, c); await exchange(a, c); }
      await exchange(b, a); await exchange(a, b);
      await write(a, note, "Intro, edited on A\n\n- [ ] the shared task {task}\n");
      if (order === "C takes only the end") await exchange(a, c);
      for (const [x, y] of [[a, b], [b, c], [c, a], [a, c], [c, b], [b, a]] as const) await exchange(x, y);
      for (const p of [a, b, c]) {
        expect(await shownTask(p, kept.task), `${p.name}: the kept task`).toEqual(JOINED);
        expect(await progressOf(p, kept.id), p.name).toBe('{"reps":3}');
        expect(await pairsHere(p), p.name).toEqual([`${twin.task}>${kept.task}`]);
      }
    }, 600_000);
  }

  // A field the kept task reads from its twin is cleared on the kept task: the removal is the kept task's, the later write from then on, on every node.
  it("9, cleared: a day and a reminder read from the twin, cleared on the kept task: gone on both nodes", async () => {
    const { a, b } = await threeNodes(19);
    const { kept } = await twinsWritten(a, b, "bdbdbdbd-8888-4dbd-8dbd-bdbdbdbdbdbd");
    await exchange(a, b); await exchange(b, a);
    expect(await shownTask(a, kept.task)).toEqual(JOINED);
    await onNode(a.node, () => updateTask(a.owner, kept.task, { when_date: null, remind_at: null }));
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) expect(await shownTask(p, kept.task), p.name).toEqual({ ...JOINED, when: null, remind: null });
  }, 600_000);

  // A node that joins by snapshot reads the pair as the node it joined from does, before any bundle or save of its own.
  it("9, joined: a node that joins from a snapshot reads the kept task as its source does", async () => {
    const { a, b, world } = await threeNodes(21);
    const { note, twin, kept } = await twinsWritten(a, b, "bdbdbdbd-9999-4dbd-8dbd-bdbdbdbdbdbd");
    await exchange(a, b); await exchange(b, a);
    await write(a, note, "Intro, edited\n\n- [ ] the shared task {task}\n");
    const nd = await openNode("d");
    open.push(nd);
    await fillFrom(nd, world, await capture(a.node!, world, 12_000));
    const d = peerOf("D", nd, world);
    expect(await pairsHere(d)).toEqual([`${twin.task}>${kept.task}`]);
    expect(await shownTask(d, kept.task)).toEqual(await shownTask(a, kept.task));
    expect(await shownTask(d, kept.task)).toEqual(JOINED);
  }, 600_000);

  // "Done" is never there without the pairs: a join that stops while they are worked out (here the database refuses that one row, as a killed process would
  // leave it unwritten) is not done, and finishing it again works them out. A finished join is not finished twice, so nothing else would.
  it("9, joined, cut: a join that stops at the twin pairs is not done, and finishing it again reads the kept task as its source does", async () => {
    const { a, b, world } = await threeNodes(22);
    const { twin, kept } = await twinsWritten(a, b, "bdbdbdbd-7777-4dbd-8dbd-bdbdbdbdbdbd");
    await exchange(a, b); await exchange(b, a);
    const cap = await capture(a.node!, world, 12_000);
    const nd = await openNode("d");
    open.push(nd);
    await onNode(nd, async () => {
      await startJoin({ workspaceId: world.ws, sourceNode: cap.summary.source, cutSeq: cap.summary.cut, personActorId: world.owner.id, former: cap.summary.former, brought: cap.summary.brought });
      for (const page of cap.pages) await applyJoinPage(page);
      await q(`CREATE FUNCTION cut_at_the_pairs() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'cut at the twin pairs'; END $$`);
      await q(`CREATE TRIGGER cut_at_the_pairs BEFORE INSERT ON node_attributes FOR EACH ROW WHEN (NEW.key = '_twin_shown_in') EXECUTE FUNCTION cut_at_the_pairs()`);
    });
    const finish = () => onNode(nd, () => finishJoin({ workspaceId: world.ws, pages: cap.pages.length, digest: cap.summary.digest, localLogin: null }));
    await expect(finish()).rejects.toThrow(/cut at the twin pairs/);
    expect((await onNode(nd, () => joinProgress(world.ws)))!.state).toBe("joining");
    await onNode(nd, () => q(`DROP TRIGGER cut_at_the_pairs ON node_attributes`));
    await finish();
    const d = peerOf("D", nd, world);
    expect(await pairsHere(d)).toEqual([`${twin.task}>${kept.task}`]);
    expect(await shownTask(d, kept.task)).toEqual(JOINED);
  }, 600_000);

  // A hold put on the kept line's card keeps the schedule it reads (its twin's progress) when the state is read once and passed on (review/service.ts
  // changeHold: lockReviewState, then saveHold with what it read). Read a second time, the person's own row the first read made is the later one: the
  // schedule would be lost. (A task line is not a `{review}` card today, so this is the state layer the queue's 明天再說 goes through.)
  it("9, hold: a hold on the kept card, the state read once, keeps the twin's schedule on both nodes", async () => {
    const { a, b } = await threeNodes(23);
    const { kept } = await twinsWritten(a, b, "bdbdbdbd-aaaa-4dbd-8dbd-bdbdbdbdbdbd");
    await exchange(a, b); await exchange(b, a);
    expect(await progressOf(a, kept.id)).toBe('{"reps":3}');
    const hold = { suspended: false, until: new Date(Date.now() + 86_400_000).toISOString() };
    await onNode(a.node, () => withEventTransaction(a.ws, async () => {
      await stampTransaction(a.ws, a.owner.id, { system: false, notAPerson: false });
      const target = { kind: "block" as const, id: kept.id };
      await saveHold(a.ws, target, a.owner.id, hold, await lockReviewState(a.ws, target, a.owner.id));
    }));
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) expect(JSON.parse((await progressOf(p, kept.id))!), p.name).toEqual({ reps: 3, hold });
  }, 600_000);

  // A write to the kept task that is newer than the twin's wins, whichever node saves and whenever (a save writes nothing of the twin's to the kept task).
  it("9, newer kept write: B saves while A's newer write to the kept task is on its way: the newer write wins on both", async () => {
    const { a, b } = await threeNodes(12);
    const note = await twinTasks(a, b, "bdbdbdbd-1111-4dbd-8dbd-bdbdbdbdbdbd");
    await exchange(a, b); await exchange(b, a);
    const rows = await taskRows(a, note);
    const [twin, kept] = [rows.find((r) => r.hidden)!, rows.find((r) => !r.hidden)!];
    await onNode(b.node, () => updateTask(b.owner, twin.task, { deadline: "2026-12-22" }));
    await onNode(a.node, () => updateTask(a.owner, kept.task, { deadline: "2026-12-24" }));
    await write(b, note, "Intro, edited on B\n\n- [ ] the shared task {task}\n");
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) expect((await shownTask(p, kept.task))?.deadline, p.name).toBe("2026-12-24");
  }, 600_000);

  // The kept line moved into a child note of its own (its task keeps its identity): the two are no pair any more, on every node alike; the kept task reads its own
  // fields again, and nothing it read before was ever written.
  it("9, moved: the kept line moved into a child note: no pair, the kept task reads its own on both nodes", async () => {
    const { a, b } = await threeNodes(17);
    const { note, twin, kept } = await twinsWritten(a, b, "bdbdbdbd-6666-4dbd-8dbd-bdbdbdbdbdbd");
    await exchange(a, b); await exchange(b, a);
    expect(await shownTask(a, kept.task)).toEqual(JOINED);
    await onNode(a.node, () => a.call("POST", `/api/nodes/${note}/block-to-child`, { block_ref: kept.ref, keep_identity: true }));
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) {
      expect(await pairsHere(p), p.name).toEqual([]);
      expect(await shownTask(p, kept.task), p.name).toMatchObject({ deadline: "2026-12-24", when: null, remind: null });
      expect(await ownFields(p, twin.task), p.name).toEqual({ _task_deadline: "2026-12-22", _task_remind_at: "2026-12-20T09:00", _task_when: "2026-12-20" });
    }
  }, 600_000);

  // The twin task deleted for good after the save that put it in the trash: nothing of the exchange is refused, the kept task reads its own again on both nodes.
  it("9, purged: the twin task deleted for good: no bundle refused, the kept task reads its own on both nodes", async () => {
    const { a, b } = await threeNodes(18);
    const { note, twin, kept } = await twinsWritten(a, b, "bdbdbdbd-7777-4dbd-8dbd-bdbdbdbdbdbd");
    await exchange(a, b); await exchange(b, a);
    await write(a, note, "Intro, edited\n\n- [ ] the shared task {task}\n");
    await exchange(a, b); await exchange(b, a);
    expect(await twinRecord(b, twin.task)).toEqual([kept.task]);
    await onNode(a.node, () => purgeAsOwner(a, [twin.task]));
    await exchange(a, b); await exchange(b, a);
    await onNode(b.node, () => updateTask(b.owner, kept.task, { when_date: "2026-12-30" }));
    await exchange(b, a); await exchange(a, b);
    for (const p of [a, b]) {
      expect(await pairsHere(p), p.name).toEqual([]);
      expect(await shownTask(p, kept.task), p.name).toMatchObject({ deadline: "2026-12-24", when: "2026-12-30", remind: null });
    }
  }, 600_000);

  // Twins are in ONE paragraph. Two nodes write the same words in two paragraphs: one text cannot say whether that is one line put at two places, so it is
  // asked; the line not shown is hidden and its task kept. A person keeps both, and when one is then taken out, its task goes to the trash and the other
  // task reads nothing of it.
  it("9, two paragraphs: the same words added in two places on two nodes, then one taken out: no pair", async () => {
    const { a, b } = await threeNodes(13);
    const note = await newNote(a, "bdbdbdbd-2222-4dbd-8dbd-bdbdbdbdbdbd", "Two places");
    await write(a, note, "One\n\nTwo\n");
    await exchange(a, b);
    await write(a, note, "- [ ] same words {task}\n\nOne\n\nTwo\n");
    await write(b, note, "One\n\nTwo\n\n- [ ] same words {task}\n");
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) {
      const rows = await taskRows(p, note);
      expect(rows.map((r) => r.hidden).sort(), p.name).toEqual([false, true]);
      expect(rows.some((r) => r.trashed), p.name).toBe(false);
    }
    await write(a, note, "- [ ] same words {task}\n\nOne\n\nTwo\n\n- [ ] same words {task}\n"); // both kept
    await exchange(a, b);
    expect((await taskRows(b, note)).map((r) => r.hidden)).toEqual([false, false]);
    const tasks = await onNode(a.node, async () => new Map((await q<{ id: string; mine: boolean }>(
      `SELECT b.task_id::text AS id, EXISTS (SELECT 1 FROM sync_stamps s WHERE s.table_name = 'block_anchors' AND s.row_key = b.anchor_id AND s.field = '*' AND s.origin = (SELECT node_id FROM sync_node LIMIT 1)) AS mine
         FROM block_nodes b WHERE b.note_id = $1 AND b.task_id IS NOT NULL`, [note])).rows.map((r) => [r.mine ? "A" : "B", r.id] as const)));
    await onNode(b.node, () => updateTask(b.owner, tasks.get("B")!, { deadline: "2026-12-22" }));
    await onNode(a.node, () => updateTask(a.owner, tasks.get("A")!, { deadline: "2026-12-23", when_date: "2026-12-19" }));
    await exchange(b, a); await exchange(a, b);
    expect(await unitHeads(a, note), "the anchors unit still has two heads").toBeGreaterThan(0);
    await write(a, note, "One\n\nTwo\n\n- [ ] same words {task}\n"); // A takes its own line out
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) {
      expect(await shownTask(p, tasks.get("B")!), `${p.name}: B's task reads its own`).toMatchObject({ deadline: "2026-12-22", when: null });
      expect(await twinRecord(p, tasks.get("A")!), p.name).toEqual([]);
      expect(await pairsHere(p), p.name).toEqual([]);
      expect((await taskRows(p, note)).find((r) => r.task === tasks.get("A"))?.trashed, p.name).toBe(true);
    }
  }, 600_000);

  // Pairs written down that no save writes: a→b and b→a, a chain, a pair whose kept task is not a task line of the note. No pair is taken from them (twins.ts
  // pairsOf: one rule, checked against the paragraph rows), every task reads its own, and no bundle is refused for them.
  it("9, pairs no save writes: a cycle, a chain and a pair outside the note are no pairs, and stop no bundle", async () => {
    const { a, b } = await threeNodes(15);
    const note = await newNote(a, "bdbdbdbd-4444-4dbd-8dbd-bdbdbdbdbdbd", "Cycle");
    await write(a, note, "- [ ] one {task}\n\n- [ ] two {task}\n\n- [ ] three {task}\n\n- [ ] four {task}\n\n- [ ] five {task}\n");
    const other = await newNote(a, "bdbdbdbd-5555-4dbd-8dbd-bdbdbdbdbdbd", "Elsewhere");
    await write(a, other, "- [ ] six {task}\n");
    await exchange(a, b);
    const [t1, t2, t3, t4, t5] = (await taskRows(a, note)).map((r) => r.task);
    const [t6] = (await taskRows(a, other)).map((r) => r.task);
    for (const [t, d] of [[t1, "21"], [t2, "22"], [t3, "23"], [t4, "24"], [t5, "25"]] as const) await onNode(a.node, () => updateTask(a.owner, t!, { deadline: `2026-12-${d}` }));
    const record = (twin: string, kept: string) => stampedSql(a, `INSERT INTO node_attributes (workspace_id, node_id, key, value, source) VALUES ($1, $2, '_twin_of', $3, 'ui')
      ON CONFLICT (node_id, key) DO UPDATE SET value = EXCLUDED.value`, [a.ws, twin, kept]);
    await record(t1!, t2!); await record(t2!, t1!); // a cycle
    await record(t3!, t4!); await record(t4!, t5!); // a chain
    await record(t5!, t6!); // a kept task in another note
    await exchange(a, b); await exchange(b, a);
    await onNode(b.node, () => updateTask(b.owner, t3!, { deadline: "2026-12-26" })); // a later write still travels
    await exchange(b, a); await exchange(a, b);
    for (const p of [a, b]) {
      expect(await pairsHere(p), p.name).toEqual([]);
      for (const [t, d] of [[t1, "21"], [t2, "22"], [t3, "26"], [t4, "24"], [t5, "25"]] as const) expect((await shownTask(p, t!))?.deadline, p.name).toBe(`2026-12-${d}`);
    }
  }, 600_000);

  // control for A43: a person taking out one of two lines with the same words is a removal, not a twin, in that save and in every save after it: the other task takes nothing of the removed one's, and the other card takes none of its review progress
  it("9, control: one of two task lines with the same words taken out by a person: its task goes to the trash, the other task and card take nothing of it, then or later", async () => {
    const { a } = await threeNodes(16);
    const note = await newNote(a, "bfbfbfbf-bfbf-4fbf-8fbf-bfbfbfbfbfbf", "Same words");
    await write(a, note, "- [ ] the same words {task}\n\n- [ ] the same words {task}\n");
    const lines = await onNode(a.node, async () => (await q<{ id: string; task: string }>(`SELECT id::text, task_id::text AS task FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL ORDER BY id`, [note])).rows);
    expect(lines).toHaveLength(2);
    for (const l of lines) await onNode(a.node, () => updateTask(a.owner, l.task, { deadline: l === lines[0] ? "2026-12-22" : "2026-12-23" }));
    for (const l of lines) await stampedSql(a, `INSERT INTO review_states (workspace_id, block_id, actor_id, state, updated_at) VALUES ($1, $2, $3, $4, now() - interval '1 day')`, [a.ws, l.id, a.owner.id, `{"reps":${l === lines[0] ? 1 : 2}}`]);
    await write(a, note, "- [ ] the same words {task}\n");
    // the removed line's card was reviewed last (its progress is the newer one): a fold would carry it over
    await stampedSql(a, `UPDATE review_states SET updated_at = now() WHERE block_id IN (SELECT id FROM block_nodes WHERE note_id = $1 AND hidden_at IS NOT NULL)`, [note]);
    await write(a, note, "Above\n\n- [ ] the same words {task}\n"); // a later save: the hidden row is still not a twin
    const left = await onNode(a.node, async () => (await q<{ id: string; trashed: boolean }>(
      `SELECT c.id::text, c.deleted_at IS NOT NULL AS trashed FROM content_nodes c WHERE c.id = ANY($1::uuid[]) ORDER BY c.id`, [lines.map((l) => l.task)])).rows);
    expect(left.filter((t) => t.trashed)).toHaveLength(1);
    const kept = left.find((t) => !t.trashed)!;
    const keptLine = lines.find((l) => l.task === kept.id)!;
    // as every reader reads them: no pair, so its own deadline and its own card's progress
    expect(await pairsHere(a)).toEqual([]);
    expect((await shownTask(a, kept.id))?.deadline).toBe(keptLine === lines[0] ? "2026-12-22" : "2026-12-23");
    expect(await progressOf(a, keptLine.id)).toBe(`{"reps":${keptLine === lines[0] ? 1 : 2}}`);
  }, 600_000);

  // Item 10 of the transport proposal (own-node-transport-2026-11-22 §4.2), with every write stamped and the product's delete for good: A links a paragraph row to task
  // note T (a person's stamped write of the row's `task`) while B deletes T for good; both orders, then a third node that took neither until the end. The property on
  // every node: the same stamps give the same rows (the row's task link keeps the id, read as no task: migration 265), one more round stores nothing, a full resend stores nothing,
  // and nothing is refused (settle). A snapshot-joined late node is not tried: a node that took a bundle cannot be a snapshot's source yet (item 7, batch 2).
  for (const order of ORDERS) {
    it(`10 (stamped, product purge; ${order}): a row linked to a task note the other node deletes for good: the same rows and stamps on all three, nothing stored again`, async () => {
      const { a, b, c } = await threeNodes(49);
      const note = await newNote(a, "f9a7f9a7-f9a7-4f9a-8f9a-f9a7f9a7f9a7", "Its line");
      const task = await newNote(a, "f9a8f9a8-f9a8-4f9a-8f9a-f9a8f9a8f9a8", "The task, a note of its own");
      await write(a, note, "A paragraph that becomes a task line {plan}\n");
      for (const p of [b, c]) await exchange(a, p);
      const row = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE note_id = $1`, [note])).rows[0]!.id);
      await stampedSql(a, `UPDATE block_nodes SET task_id = $2 WHERE id = $1`, [row, task]);
      expect(await purge(b, task)).toContain(task);
      await settle(a, b, order);
      await settle(a, c, order); await settle(b, c, order);
      const rowsOf3 = await Promise.all([a, b, c].map(async (p) => (await replicated(p, note)).rows));
      expect(rowsOf3[1]).toEqual(rowsOf3[0]); expect(rowsOf3[2]).toEqual(rowsOf3[0]);
      expect(rowsOf3[0]!.join()).toContain(`"task": "${task}"`);
      const stamps3 = await Promise.all([a, b, c].map((p) => keyStamps(p, [row])));
      expect(stamps3[1]).toEqual(stamps3[0]); expect(stamps3[2]).toEqual(stamps3[0]);
      expect(stamps3[0]!.every((r) => r.endsWith(" -")), "no stamp keeps the id beside it: the column holds it (migration 265)").toBe(true);
    }, 600_000);
  }

  // point 10 (round 9, point 1): a task note deleted for good on B before B receives the paragraph row that names it. B makes the row with its task link as written
  // (migration 265: no foreign key empties it), and A keeps its own when the deletion reaches it: the same rows on both. Pinned as wrong before.
  it("10: a task note deleted for good on the receiver, then the line's row arrives: both nodes hold the same rows", async () => {
    const { a, b } = await threeNodes(11);
    const note = await newNote(a, "cfcfcfcf-cfcf-4fcf-8fcf-cfcfcfcfcfcf", "Purged task");
    const task = await newNote(a, "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0", "The task");
    await exchange(a, b);
    await onNode(a.node, () => seedQ(`INSERT INTO block_nodes (workspace_id, note_id, block_ref, anchor_id, kind, label, text_cache, task_id) VALUES ($1, $2, 'purged1', NULL, 'listItem', 't', 't', $3)`, [a.ws, note, task]));
    await onNode(b.node, () => seedQ(`DELETE FROM content_nodes WHERE id = $1`, [task]));
    await exchange(a, b); await exchange(b, a);
    expect((await replicated(b, note)).rows).toEqual((await replicated(a, note)).rows);
  }, 600_000);

  it("XS5: a parent deleted for good on A leaves the child B made under it naming it on both nodes, read at the top, with no stamp written for it", async () => {
    const { a, b } = await threeNodes(51);
    const p = await newNote(a, "f9d5f9d5-f9d5-4f9d-8f9d-f9d5f9d5f9d5", "A day");
    await exchange(a, b);
    const k = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { title: "Made offline", markdown: "", space_id: b.space, parent_id: p })).id as string);
    const before = await rowStamps(b, "content_nodes", k);
    await purge(a, p);
    await exchange(a, b);
    // B took the delete before A took K: the column keeps P's id, and nothing on B wrote a stamp for it
    expect(await placeOf(b, k), "B").toEqual({ stored: p, shown: null });
    expect(await rowStamps(b, "content_nodes", k), "B: K's stamps as B wrote them").toEqual(before);
    await exchange(b, a);
    expect(await placeOf(a, k), "A").toEqual({ stored: p, shown: null });
    expect(await rowStamps(a, "content_nodes", k)).toEqual(await rowStamps(b, "content_nodes", k));
  }, 600_000);

  it("XS7: a node that joins by snapshot holds the child naming the parent that went, as a node that took the bundles does", async () => {
    const { a, b, world } = await threeNodes(52);
    const p = await newNote(a, "f9d6f9d6-f9d6-4f9d-8f9d-f9d6f9d6f9d6", "A day");
    await exchange(a, b);
    const k = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { title: "Made offline", markdown: "", space_id: b.space, parent_id: p })).id as string);
    await purge(a, p);
    await exchange(b, a);
    await exchange(a, b);
    // D joins from A's snapshot: K's column holds P's id there too (it was not emptied because P is not in the snapshot)
    const nd = await openNode("d");
    open.push(nd);
    await fillFrom(nd, world, await capture(a.node, world, 12_000));
    const d = peerOf("D", nd, world);
    expect(await placeOf(d, k), "D, by snapshot").toEqual({ stored: p, shown: null });
    expect(await placeOf(b, k), "B, by bundle").toEqual({ stored: p, shown: null });
    expect(await rowStamps(d, "content_nodes", k)).toEqual(await rowStamps(b, "content_nodes", k));
  }, 600_000);

  it("a task line whose task is deleted for good: the line keeps the id on both nodes and reads as no task", async () => {
    const { a, b } = await threeNodes(53);
    const note = await newNote(a, "f9d7f9d7-f9d7-4f9d-8f9d-f9d7f9d7f9d7", "Week");
    await write(a, note, "Plan\n\n- [ ] send the draft {task}\n");
    await exchange(a, b);
    const [line] = await taskLineOf(a, note);
    expect(line?.shown).toBeTruthy();
    const t = line!.stored!;
    // the task deleted for good while its line stays (a node that does so: its own purge, which hands the delete the rows that hang on the task, such as the line's
    // function_refs; the product's purge takes the line out of the note first)
    await onNode(a.node, () => purgeAsOwner(a, [t]));
    await exchange(a, b);
    for (const x of [a, b]) expect(await taskLineOf(x, note), x.name).toEqual([{ stored: t, shown: null }]);
    expect(await rowStamps(b, "block_nodes", (await onNode(b.node, async () => (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE task_id = $1`, [t])).rows[0]!.id))))
      .toEqual(await rowStamps(a, "block_nodes", (await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE task_id = $1`, [t])).rows[0]!.id))));
  }, 600_000);

  it("a task line whose task is made again under its id (a new generation): the line reads the new task on both nodes, and the old task's state does not come back", async () => {
    const { a, b } = await threeNodes(54);
    const note = await newNote(a, "f9d8f9d8-f9d8-4f9d-8f9d-f9d8f9d8f9d8", "Week");
    await write(a, note, "Plan\n\n- [ ] send the draft {task}\n");
    await exchange(a, b);
    const t = (await taskLineOf(a, note))[0]!.stored!;
    await stampedSql(a, `UPDATE node_attributes SET value = 'done' WHERE node_id = $1 AND key = '_task_status'`, [t]);
    await exchange(a, b);
    expect(await taskStatus(b, t)).toBe("done");
    await onNode(a.node, () => purgeAsOwner(a, [t]));
    await exchange(a, b);
    // A makes a task again under the same id (a node may: the id is free), a new generation with nothing of the old one
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: t, title: "send the draft", markdown: "", space_id: a.space }));
    await settleOver(bothWays(a, b));
    for (const x of [a, b]) {
      expect(await taskLineOf(x, note), x.name).toEqual([{ stored: t, shown: t }]);
      expect(await taskStatus(x, t), `${x.name}: the done state was the old generation's`).not.toBe("done");
    }
  }, 600_000);

  it("a day's note opened again (#2547): the note another device made under it stays at the top, its old tag does not come back either, the same on both nodes", async () => {
    const { a, b } = await threeNodes(55);
    const tag = await onNode(a.node, async () => (await a.call("POST", "/api/tags", { name: "diary probe" })).id as string);
    const day = await onNode(a.node, async () => (await a.call("POST", "/api/nodes", { id: "f9d9f9d9-f9d9-4f9d-8f9d-f9d9f9d9f9d9", title: "2026-12-03", markdown: "", space_id: a.space, tag_ids: [tag] })).id as string);
    await exchange(a, b);
    const k = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { title: "Meeting notes", markdown: "", space_id: b.space, parent_id: day })).id as string);
    await purge(a, day);
    await exchange(a, b);
    expect(await placeOf(b, k), "B, while the day is gone").toEqual({ stored: day, shown: null });
    const remade = await onNode(a.node, async () => (await a.call("POST", "/api/nodes", { id: day, title: "2026-12-03", markdown: "", space_id: a.space })).id as string);
    expect(remade).toBe(day);
    await settleOver(bothWays(b, a));
    const tagsOf = (x: Peer) => onNode(x.node, async () => (await q<{ t: string }>(`SELECT tag_id::text AS t FROM node_tags WHERE node_id = $1`, [day])).rows.map((r) => r.t));
    for (const x of [a, b]) {
      expect(await placeOf(x, k), `${x.name}: K named the day's first generation`).toEqual({ stored: day, shown: null });
      expect(await tagsOf(x), `${x.name}: the tag was the old day's`).toEqual([]);
    }
    expect(await rowStamps(b, "content_nodes", k)).toEqual(await rowStamps(a, "content_nodes", k));
  }, 600_000);
});
