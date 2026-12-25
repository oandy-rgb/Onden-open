// The anchorsReplicated suite, part 2: rows and notes deleted for good while other nodes write them, parents made again (rounds 9
// and 10, #2547). What the suite is about: anchorsReplicated.integration.test.ts.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { onNode } from "./helpers/distSim/realNode.js";
import { exchange, resendAll, type Peer } from "./helpers/stampedBundleWorld.js";
import { seedQ } from "./helpers/seedQ.js";
import { threeNodes, replicated, unitNotRows, writeBodyByRoute as write, newReplicatedNote as newNote, settleBothWays as settle, quiet, purgeByRoute as purge, toChild, firstAnchor, whereIs, goneStamps, ORDERS, stampedSql, keyStamps, paragraphOf, keptOf, keptOutside, wordsOn, shownParent, parentStamps, emptiedThenMadeAgain, emptiedOnTwoMadeAgainOnThird, placeOf, closeOpenNodes } from "./helpers/anchorsReplicatedWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterEach(closeOpenNodes);

describe.skipIf(!isTestDb)("a body write's anchors, paragraph rows and task notes on three nodes", () => {
  for (const field of ["task", "detached"] as const) for (const lower of ["T", "C"] as const) for (const order of ORDERS) {
    it(`round 9, 1: a paragraph row moved into a child note and naming a note under it (${field}), both deleted for good by the product in one statement (${lower}'s key lower; ${order}); a third node's write arrives late: never refused, the same on all three`, async () => {
      const { a, b, c: d } = await threeNodes(41);
      const n1 = await newNote(a, "f8a1f8a1-f8a1-4f8a-8f8a-f8a1f8a1f8a1", "Parent");
      await write(a, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
      const x = await firstAnchor(a, n1);
      const row = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE workspace_id = $1 AND anchor_id = $2`, [a.ws, x])).rows[0]!.id);
      const [low, high] = ["10000000-0000-4000-8000-00000000000" + (field === "task" ? "1" : "2"), "f0000000-0000-4000-8000-00000000000" + (field === "task" ? "1" : "2")];
      const c = await newNote(a, lower === "C" ? low : high, "Child");
      const t = await onNode(a.node, async () => (await a.call("POST", "/api/nodes", { id: lower === "T" ? low : high, title: "Named by the row", markdown: "", space_id: a.space, parent_id: c })).id as string);
      // what carryBlockRow writes, and the field: one stamped write
      await stampedSql(a, field === "task" ? `UPDATE block_nodes SET note_id = $2, task_id = $3 WHERE id = $1` : `UPDATE block_nodes SET note_id = $2, detached_note_id = $3 WHERE id = $1`, [row, c, t]);
      const moved = (await keptOf(a, row)).find((l) => l.startsWith(`${field} `))!.split(" ")[1]!;
      for (const p of [b, d]) { await exchange(a, p); await exchange(p, a); }
      await stampedSql(b, `UPDATE block_nodes SET block_ref = 'r9late' WHERE id = $1`, [row]);
      await exchange(b, d);
      expect((await purge(a, c)).sort()).toEqual([c, t].sort());
      await settle(a, b, order);
      for (const [x1, y1] of [[b, d], [d, b], [a, d], [d, a]] as const) await exchange(x1, y1);
      await quiet([[a, b], [b, a], [b, d], [d, b], [a, d], [d, a]]);
      for (const p of [a, b, d]) expect(await paragraphOf(p, row), p.name).toEqual([]);
      for (const p of [b, d]) expect(await keyStamps(p, [row, x]), p.name).toEqual(await keyStamps(a, [row, x]));
      for (const p of [b, d]) expect(await keptOf(p, row), p.name).toEqual(await keptOf(a, row));
      // the field's stamp is the move's, kept naming T (the written copy) on every node; or, when the product's statement emptied the column before it removed the row
      // (T first), the delete's own write of it (a NULL with a stamp of its own, the same on every node)
      const line = (await keptOf(a, row)).find((l) => l.startsWith(`${field} `))!;
      if (line.split(" ")[1] === moved) expect(line).toContain(t);
      else expect(line).toMatch(field === "task" ? /\{"text": null\}$/ : /"detached_note_id\\": null/);
      for (const p of [a, b, d]) expect(await keptOutside(p), p.name).toBe(0);
    }, 900_000);
  }
  for (const what of ["an attribute's value", "a key of a JSON column"] as const) for (const order of ORDERS) {
    it(`round 9, 2: ${what} written on B where A deletes for good at the same time (${order}): ${what === "an attribute's value" ? "both keep it as the note's rescue" : "A keeps none of its text"}, and nothing changes when everything is sent again`, async () => {
      const { a, b } = await threeNodes(42);
      const words = "words that must not stay";
      {
        const note = await newNote(a, "f9a2f9a2-f9a2-4f9a-8f9a-f9a2f9a2f9a2", "Deleted for good");
        await exchange(a, b);
        // set, then changed: the value has a write of its own (not only the row's creation)
        if (what === "an attribute's value") for (const v of ["first", words]) await onNode(b.node, () => b.call("PUT", `/api/nodes/${note}/attributes/status`, { value: v }));
        else await stampedSql(b, `UPDATE content_nodes SET tag_schema = jsonb_build_object('key', $2::text) WHERE id = $1`, [note, words]);
        await purge(a, note);
      }
      await settle(a, b, order);
      if (what === "an attribute's value") {
        expect(await wordsOn(a, words), "A keeps B's value its delete had not seen").toBe(1);
        expect(await wordsOn(b, words), "B keeps the same").toBe(1);
      } else expect(await wordsOn(a, words)).toBe(0);
      for (const p of [a, b]) expect(await keptOutside(p), p.name).toBe(0);
    }, 600_000);
  }

  // Round 10, point 7: the one unit of another table a full resend stored again in these tests (a probe of every table's stamps around `resendAll`, rounds 5 to 10).
  // B sets an attribute of N and changes it; A deletes N for good; B's writes reach A after (B first). A's delete had not seen the attribute: it is N's rescue
  // (migration 273, the owner's Q10), and both nodes keep its `*` and its fields, values on their stamps, alike (A, which never held the row, as B, which loses
  // it to the cascade). Both hold the same; a resend stores none.
  it("round 10, 7: an attribute written on B, its note deleted for good on A (B first): both nodes hold the same node_attributes stamps, and a full resend stores none", async () => {
    const { a, b } = await threeNodes(48);
    const note = await newNote(a, "f9f2f9f2-f9f2-4f9f-8f9f-f9f2f9f2f9f2", "Its attribute");
    await exchange(a, b);
    for (const v of ["first", "second"]) await onNode(b.node, () => b.call("PUT", `/api/nodes/${note}/attributes/status`, { value: v }));
    await purge(a, note);
    for (let k = 0; k < 3; k++) { await exchange(b, a); await exchange(a, b); } // to the end, without the full resend that `settle` adds
    const attrs = (p: Peer) => onNode(p.node, async () => (await q<{ r: string }>(
      `SELECT row_key || ' ' || field || ' ' || deleted || ' ' || origin || ':' || seq AS r FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_attributes' ORDER BY 1`, [p.ws])).rows.map((x) => x.r));
    expect(await attrs(a)).toEqual(await attrs(b));
    expect((await attrs(a)).filter((r) => r.startsWith(`${note}/`)).map((r) => r.split(" ")[1]), "the attribute's row is N's rescue: its `*` and its fields").toEqual(["*", "inheritable", "type", "value"]);
    expect((await resendAll(a, b)).stored).toBe(0);
  }, 600_000);

  // Round 10, point 3: B and C write the same key of a note's JSON column at once (B holds the other's as a conflict head, with its text); A, which never saw the key,
  // deletes the note for good. B and C remove the note, and keep none of the key's text: compared without values, the head B held was never written again.
  for (const order of ORDERS) {
    it(`round 10, 3: a key of a JSON column in conflict on B and C, the note deleted for good on A (${order}): none of the key's text stays on B or C`, async () => {
      const { a, b, c } = await threeNodes(44);
      const note = await newNote(a, "f9c1f9c1-f9c1-4f9c-8f9c-f9c1f9c1f9c1", "Its key in conflict");
      for (const p of [b, c]) await exchange(a, p);
      await stampedSql(b, `UPDATE content_nodes SET tag_schema = jsonb_build_object('key', 'the words of B') WHERE id = $1`, [note]);
      await stampedSql(c, `UPDATE content_nodes SET tag_schema = jsonb_build_object('key', 'the words of C') WHERE id = $1`, [note]);
      await exchange(b, c); await exchange(c, b);
      expect(await wordsOn(b, "the words of")).toBeGreaterThan(0); // the conflict head, with its text
      await purge(a, note);
      await settle(a, b, order); await settle(a, c, order); await settle(b, c, order);
      for (const p of [a, b, c]) expect(await wordsOn(p, "the words of"), p.name).toBe(0);
      // review of PR #1965, round 1, point 2: the key's units are their own (not a field that follows `*`), and they are the same on A, which took the key's
      // writes only after it had deleted the note (a row it does not hold: copies without values), as on B and C, which lost the note to the purge
      const keyUnits = (p: Peer) => onNode(p.node, async () => (await q<{ r: string }>(
        `SELECT 's ' || field || ' ' || deleted || ' ' || origin || ':' || seq || ' ' || saw::text || ' ' || COALESCE(kept_value::text, '-') AS r FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes.tag_schema' AND row_key = $2
         UNION ALL SELECT 'h ' || field || ' ' || deleted || ' ' || origin || ':' || seq || ' ' || COALESCE(value, '-') || ' ' || valueless FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes.tag_schema' AND row_key = $2 ORDER BY 1`, [p.ws, note])).rows.map((x) => x.r));
      const onA = await keyUnits(a);
      expect(onA.length, "the key keeps its units").toBeGreaterThan(0);
      expect(await keyUnits(b), "B against A").toEqual(onA);
      expect(await keyUnits(c), "C against A").toEqual(onA);
    }, 600_000);
  }

  // Round 10, point 8: a row made again says which old field writes it was made over (sync_rows_made_afresh), origin by origin. A field write of another node left
  // under the key is in it. A creation no longer carries the `seen` of the delete under it (migration 262: an earlier generation's writes never count in a later one),
  // so the third origin a delete had seen is not.
  it("round 10, 8: a row made again says the field writes it was made over, and carries nothing of the delete under it", async () => {
    const { a } = await threeNodes(47);
    const note = await newNote(a, "f9f1f9f1-f9f1-4f9f-8f9f-f9f1f9f1f9f1", "Made again");
    const row = "0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0ef1";
    const make = `INSERT INTO block_nodes (id, workspace_id, note_id, block_ref, kind, label, text_cache) VALUES ($1, $2, $3, 'again1', 'paragraph', 't', 't')`;
    await stampedSql(a, make, [row, a.ws, note]);
    await stampedSql(a, `DELETE FROM block_nodes WHERE id = $1`, [row]);
    await onNode(a.node, async () => {
      await seedQ(`UPDATE sync_stamps SET meta = jsonb_set(COALESCE(meta, '{}'::jsonb), '{seen}', COALESCE(meta -> 'seen', '{}'::jsonb) || '{"label": {"yyyy": 7}}') WHERE workspace_id = $1 AND table_name = 'block_nodes' AND row_key = $2 AND field = '*'`, [a.ws, row]);
      await seedQ(`INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, deleted, origin, seq, hlc_wall, hlc_counter, saw, meta, parts) SELECT workspace_id, table_name, row_key, 'label', false, 'zzzz', 3, hlc_wall, hlc_counter, '{}'::jsonb, NULL, 1 FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'block_nodes' AND row_key = $2 AND field = '*'`, [a.ws, row]);
    });
    await stampedSql(a, make, [row, a.ws, note]);
    const seen = await onNode(a.node, async () => (await q<{ s: Record<string, number> }>(`SELECT meta -> 'seen' AS s FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'block_nodes' AND row_key = $2 AND field = '*'`, [a.ws, row])).rows[0]?.s);
    expect(seen?.yyyy, "the delete's seen is not carried").toBeUndefined();
    expect(seen?.zzzz).toBe(3);
  }, 600_000);
  it("round 10, 4: a parent emptied, then made again with the same id before the child arrives elsewhere: the child is at the top on both nodes", async () => {
    const { a, b } = await threeNodes(45);
    const p = await newNote(a, "f9d1f9d1-f9d1-4f9d-8f9d-f9d1f9d1f9d1", "A day");
    await exchange(a, b);
    const k = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { title: "Made offline", markdown: "", space_id: b.space, parent_id: p })).id as string);
    await purge(a, p);
    await exchange(a, b);
    await newNote(a, p, "The same day again");
    await exchange(b, a); await exchange(a, b);
    expect(await shownParent(a, k), "A took K after P was made again").toBeNull();
    expect(await shownParent(b, k), "B took P's delete, then P made again").toBeNull();
  }, 600_000);
  it("round 10, 4 (stamps): a parent emptied, then made again with the same id before the child arrives elsewhere: both nodes hold the same stamps of K's parent", async () => {
    const { a, b, k } = await emptiedThenMadeAgain();
    expect(await parentStamps(b, k)).toEqual(await parentStamps(a, k));
    expect([await shownParent(a, k), await shownParent(b, k)]).toEqual([null, null]);
  }, 600_000);
  it("round 10, 4 (stamps, three nodes): a parent emptied on two nodes, made again on the third before the child arrives there: all three hold the same stamps of K's parent", async () => {
    const { a, b, c, k } = await emptiedOnTwoMadeAgainOnThird();
    expect(await parentStamps(a, k)).toEqual(await parentStamps(c, k));
    expect(await parentStamps(b, k)).toEqual(await parentStamps(c, k));
    expect([await shownParent(a, k), await shownParent(b, k), await shownParent(c, k)]).toEqual([null, null, null]);
  }, 600_000);

  // Issue #2547, its sequence as written: B, offline, makes K under P; A deletes P for good and makes it again under the same id; only then does K travel (B hears of
  // nothing until both are made). K is at the top on both, in the space it was made in, and both hold the same stamps and the same written parent.
  it("#2547: B makes K under P offline, A deletes P for good and makes it again, then K travels: K at the top of its space on both, the same stamps", async () => {
    const { a, b } = await threeNodes(52);
    const p = await newNote(a, "f9d4f9d4-f9d4-4f9d-8f9d-f9d4f9d4f9d4", "A day");
    await exchange(a, b);
    const k = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { title: "Made offline", markdown: "", space_id: b.space, parent_id: p })).id as string);
    await purge(a, p);
    await newNote(a, p, "The same day again");
    for (let r = 0; r < 3; r++) { await exchange(b, a); await exchange(a, b); }
    expect([await shownParent(a, k), await shownParent(b, k)]).toEqual([null, null]);
    expect(await parentStamps(b, k)).toEqual(await parentStamps(a, k));
    const placeOf = (x: Peer) => onNode(x.node, async () => (await q<{ r: string }>(`SELECT written_parent_id::text || ' ' || space_id::text AS r FROM content_nodes WHERE id = $1`, [k])).rows[0]?.r);
    expect(await placeOf(a)).toBe(`${p} ${b.space}`);
    expect(await placeOf(b)).toBe(`${p} ${b.space}`);
  }, 600_000);

  // The control: the rule is about the generation, not about the id. After the same sequence, B (now holding the P made again) makes a note under it and moves K
  // under it: both are under P on both nodes, since those writes named the generation that is alive.
  it("#2547, the control: a note made under, or moved under, the P made again is under it on both nodes", async () => {
    const { a, b } = await threeNodes(53);
    const p = await newNote(a, "f9d5f9d5-f9d5-4f9d-8f9d-f9d5f9d5f9d5", "A day");
    await exchange(a, b);
    const k = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { title: "Made offline", markdown: "", space_id: b.space, parent_id: p })).id as string);
    await purge(a, p);
    await newNote(a, p, "The same day again");
    for (let r = 0; r < 2; r++) { await exchange(b, a); await exchange(a, b); }
    expect(await shownParent(b, k)).toBeNull();
    const k2 = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { title: "Made under the new day", markdown: "", space_id: b.space, parent_id: p })).id as string);
    // putting K back under the P made again changes only the parent K shows (its written parent is P already): that write is a `parent` write, stamped by
    // content_nodes_sync_stamp_parent_again, not a touch as well (migration 295's `touched` is for a write that moves updated_at and changes no counting unit)
    const stampsOfK = () => onNode(b.node, async () => ({
      at: (await q<{ at: string }>(`SELECT updated_at::text AS at FROM content_nodes WHERE id = $1`, [k])).rows[0]?.at,
      parent: (await q<{ s: string }>(`SELECT seq::text AS s FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'parent'`, [b.ws, k])).rows[0]?.s ?? null,
      touched: (await q<{ s: string }>(`SELECT seq::text AS s FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'touched'`, [b.ws, k])).rows[0]?.s ?? null,
    }));
    const before = await stampsOfK();
    await onNode(b.node, () => b.call("PATCH", `/api/nodes/${k}`, { parent_id: p }));
    const after = await stampsOfK();
    expect(after.at, "control: the write moved K's updated_at").not.toBe(before.at);
    expect(after.parent, "a `parent` write of its own").not.toBe(before.parent);
    expect(after.touched, "no touch besides it").toBe(before.touched);
    for (let r = 0; r < 2; r++) { await exchange(b, a); await exchange(a, b); }
    expect([await shownParent(a, k2), await shownParent(b, k2)]).toEqual([p, p]);
    expect([await shownParent(a, k), await shownParent(b, k)]).toEqual([p, p]);
  }, 600_000);

  // Round 10, point 5 (pinned, before the transport): a row older than the stamps (genesis: every row on the production server today) whose task follows its creation. Moved
  // into C, with its task T under C, and both deleted for good: on the node where the database empties the task before it removes the row, sync_keep_emptied_id adds the
  // task's stamp row (a copy of the genesis creation, keeping T); where the row goes first, there is none. A genesis stamp is never above a `have`, so the exchange
  // never sends it; the whole state sent again does, and the receiver stores it. Nothing is refused. (Here A deletes T, then C; B, taking it, deletes C first: key order.)
  it("round 10, 5: a genesis row whose task follows its creation, its note and task deleted for good: the same stamps on both, even with everything sent again", async () => {
    const { a, b } = await threeNodes(46);
    const parent = await newNote(a, "f9e1f9e1-f9e1-4f9e-8f9e-f9e1f9e1f9e1", "Parent");
    const c = await newNote(a, "10000000-0000-4000-8000-0000000000e1", "Child");
    const t = await onNode(a.node, async () => (await a.call("POST", "/api/nodes", { id: "f0000000-0000-4000-8000-0000000000e1", title: "Its task", markdown: "", space_id: a.space, parent_id: c })).id as string);
    await exchange(a, b);
    const row = "0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0ee1";
    // the same row on both, from before the stamps: inserted, its stamps taken away, and the genesis pass stamps it (the same constants on every node)
    for (const p of [a, b]) await onNode(p.node, async () => {
      await seedQ(`INSERT INTO block_nodes (id, workspace_id, note_id, block_ref, kind, label, text_cache, task_id) VALUES ($1, $2, $3, 'genesis1', 'listItem', 't', 't', $4)`, [row, p.ws, parent, t]);
      await seedQ(`DELETE FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'block_nodes' AND row_key = $2`, [p.ws, row]);
      await seedQ(`SELECT * FROM sync_genesis_pass()`);
    });
    expect(await onNode(a.node, async () => (await q<{ o: string }>(`SELECT origin AS o FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'block_nodes' AND row_key = $2 AND field = '*'`, [a.ws, row])).rows[0]?.o)).toBe("genesis");
    await stampedSql(a, `UPDATE block_nodes SET note_id = $2 WHERE id = $1`, [row, c]);
    await exchange(a, b);
    await stampedSql(a, `DELETE FROM content_nodes WHERE id = $1`, [t]);
    await stampedSql(a, `DELETE FROM content_nodes WHERE id = $1`, [c]);
    await settle(a, b, "A first");
  }, 600_000);

  // Round 9, point 5 c: a key that kept its stamps (a row that went with its note) is made again here (an anchor id adopted into a note: sync_rows_made_afresh clears
  // its fields' old stamps on this node). The other node still holds them; after the exchange both hold the same stamps.
  for (const order of ORDERS) {
    it(`round 9, 5 c: a paragraph row that went with its note, made again with the same id on A (${order}): the same stamps on both after the exchange`, async () => {
      const { a, b } = await threeNodes(43);
      const n1 = await newNote(a, "f9b1f9b1-f9b1-4f9b-8f9b-f9b1f9b1f9b1", "Parent");
      await write(a, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
      const x = await firstAnchor(a, n1);
      const row = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE workspace_id = $1 AND anchor_id = $2`, [a.ws, x])).rows[0]!.id);
      const child = await toChild(a, n1, x, "selection");
      await settle(a, b, order);
      await purge(a, child);
      await settle(a, b, order);
      // the same id made again on A, in the parent (what a write that adopts the id does to the row)
      await stampedSql(a, `INSERT INTO block_nodes (id, workspace_id, note_id, block_ref, kind) VALUES ($1, $2, $3, 'r9again', 'paragraph')`, [row, a.ws, n1]);
      await settle(a, b, order);
      expect(await keyStamps(b, [row])).toEqual(await keyStamps(a, [row]));
      expect(await paragraphOf(b, row)).toEqual(await paragraphOf(a, row));
    }, 600_000);
  }

  // Round 5, point 1 (round 6, point 4: the product's move, both orders): A deletes a note for good while B moves one of its paragraphs, anchor and paragraph row, into a
  // new child note. The anchor lives on in the child on both nodes: on A it went with the note it was made in (nothing left of it), B's move brings it back whole.
  for (const order of ORDERS) {
    it(`round 5, 1: a note deleted for good while another node moves one of its paragraphs into a child note (${order}): the anchor lives on in the child, the same on both nodes`, async () => {
      const { a, b } = await threeNodes(24);
      const n1 = await newNote(a, "fafafafa-fafa-4faf-8faf-fafafafafafa", "Deleted");
      await write(a, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
      await exchange(a, b);
      const x = await firstAnchor(b, n1);
      const child = await toChild(b, n1, x);
      await purge(a, n1);
      await settle(a, b, order);
      // the paragraph row stayed in the deleted note (standing for the child): it went with it
      for (const p of [a, b]) expect(await whereIs(p, x), p.name).toEqual({ anchor: [child], row: [] });
      expect(await replicated(b, child)).toEqual(await replicated(a, child));
      expect(await goneStamps(b)).toEqual(await goneStamps(a));
      for (const p of [a, b]) expect(await unitNotRows(p), p.name).toEqual({ differ: 0, missing: 0 });
    }, 600_000);
  }
});
