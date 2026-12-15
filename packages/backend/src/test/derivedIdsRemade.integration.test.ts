// A row with a derived id made again after a permanent delete (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.3, §7 batch 6), on real
// databases, each case with its control:
//   - two nodes that both heard of the delete and reopen the same day make the SAME generation of the day note (both start from the even life of the delete), so
//     the exchange keeps one note and reports nothing for rescue; services/derivedIds.ts newIdFor gives the derived id again (not a random one);
//   - the fixed case of §2.3: A deletes the day note for good, B, which never heard of it, opens the same day and writes; after the exchange B's lines are on the
//     rescue list and the day note is gone on both. 「放回 <那一天> 的日記」 (POST /api/history/rescues/:id/put-back-into-day, services/noteRescues.ts
//     putNoteRescueBackIntoDay; the owner's question 8 丙) puts them back under the same id as generation 2, sets aside only the note's own writes (a tag that
//     hung on it stays on the list), and the other node takes that as it is; the same for a day note both nodes had (the day found though the delete held its
//     title) and for a day opened again before the press (appended); refused for a note that is no day's and where the day has nowhere to go.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { DAY_NOTE_NAMESPACE, dayNoteIdName, derivedIdName } from "@onden/markdown";
import { q, withTransaction } from "../db.js";
import type { RescueRow } from "@onden/contract";
import { uuidV5 } from "../utils.js";
import { appendToDayNote } from "../services/dayNotes.js";
import { derivedId, newIdFor } from "../services/derivedIds.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { exchange, expectSame, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const DAY = "2026-12-03";
const personalSpace = (p: Peer) => onNode(p.node, async () => (await q<{ id: string }>(
  `SELECT id::text FROM spaces WHERE workspace_id = $1 AND owner_actor_id = $2 AND kind = 'personal' AND deleted_at IS NULL`, [p.ws, p.owner.id])).rows[0]?.id);
const purge = (p: Peer, note: string, opts: { inTrash?: boolean } = {}) => onNode(p.node, async () => {
  if (!opts.inTrash) await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
});
const write = (p: Peer, line: string) => onNode(p.node, () => appendToDayNote(p.owner, p.ws, DAY, line));
/** The row of the rescue list of 「最近刪除」 for `id` on a node, as the app reads it (undefined: none). */
const rowOn = (p: Peer, id: string) => onNode(p.node, async () => ((await p.call("GET", "/api/history/rescues")) as { rows: RescueRow[] }).rows.find((r) => r.id === id));
/** The day note as a node holds it: shown or not, its generation now (sync_note_gen), and its text. */
const dayNote = (p: Peer, id: string) => onNode(p.node, async () => {
  const row = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0];
  const gen = (await q<{ g: number }>(`SELECT sync_note_gen($1, $2) AS g`, [p.ws, id])).rows[0]!.g;
  return { shown: !!row, gen, markdown: row?.markdown ?? null };
});

describe.skipIf(!isTestDatabase())("a derived id made again after a permanent delete: the next generation", () => {
  it("two nodes that reopen a day deleted for good make the same generation, and keep one note; control: the first generation was 1", async () => {
    const [a, b] = await threePeers(open);
    const space = await personalSpace(a!);
    expect(space, "the owner has a personal space").toBeTruthy();
    const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space!, DAY));
    expect(await write(a!, "A 的第一行")).toBe(true);
    expect((await dayNote(a!, id)).gen, "control: the day note's first generation").toBe(1);
    await exchange(a!, b!);
    await purge(a!, id);
    await exchange(a!, b!);
    expect([(await dayNote(a!, id)).shown, (await dayNote(b!, id)).shown], "deleted for good on both").toEqual([false, false]);
    // both reopen the day, each on its own, before they exchange again
    expect(await write(a!, "A 重開後寫的")).toBe(true);
    expect(await write(b!, "B 重開後寫的")).toBe(true);
    expect([(await dayNote(a!, id)).gen, (await dayNote(b!, id)).gen], "each reopened the day under the derived id, as generation 2").toEqual([2, 2]);
    const reports = [await exchange(a!, b!), await exchange(b!, a!), await exchange(a!, b!)];
    expect(reports.flatMap((r) => r.rejected)).toEqual([]);
    expect(reports.flatMap((r) => r.rescued).filter((r) => r.row === id), "nothing of the day note is for rescue: one generation").toEqual([]);
    const [onA, onB] = [await dayNote(a!, id), await dayNote(b!, id)];
    expect(onA.shown && onB.shown, "the day note is there on both").toBe(true);
    expect([onA.gen, onB.gen]).toEqual([2, 2]);
    expect(onA.markdown).toBe(onB.markdown);
    const count = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(
      `SELECT count(*)::text AS n FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND title = $3 AND deleted_at IS NULL`, [p.ws, space, DAY])).rows[0]!.n));
    expect([await count(a!), await count(b!)], "one day note on each node, not a second under a random id").toEqual([1, 1]);
  }, 600_000);

  it("newIdFor gives the derived id again once its row is deleted for good (a new generation), and a random one while the row is in the trash", async () => {
    const [a] = await threePeers(open);
    const name = derivedIdName.taskSuccessor("c4c4c4c4-0000-4c4c-8c4c-c4c4c4c4c4c4");
    const id = derivedId(name);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id, title: "derived", markdown: "x", space_id: a!.space }));
    await onNode(a!.node, () => a!.call("DELETE", `/api/nodes/${id}`));
    expect(await onNode(a!.node, () => withTransaction(() => newIdFor("content_nodes", name))), "control: in the trash, the id is taken").not.toBe(id);
    await purge(a!, id, { inTrash: true });
    expect(await onNode(a!.node, () => withTransaction(() => newIdFor("content_nodes", name))), "deleted for good: the derived id again").toBe(id);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id, title: "derived again", markdown: "y", space_id: a!.space }));
    expect((await dayNote(a!, id)).gen, "made again: generation 2").toBe(2);
  }, 600_000);

  // §2.3's fixed case and the owner's question 8 丙, through the rescue list of 「最近刪除」 (GET /api/history/rescues) and its 「放回 <那一天> 的日記」
  // (POST /api/history/rescues/:id/put-back-into-day, services/noteRescues.ts putNoteRescueBackIntoDay): the button names only the row; the server reads the
  // lines, puts them into that day's note under the same id (generation 2), and sets aside only the note's own writes. A tag B applied to its day note offline
  // hung on it, and stays on the list.
  it("A deletes the day for good, B (offline) opens it, writes and tags it: 「放回那天的日記」 puts B's lines back as generation 2, and only the tag stays on the list", async () => {
    const [a, b] = await threePeers(open);
    const space = await personalSpace(a!);
    const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space!, DAY));
    expect(await write(a!, "A 寫的")).toBe(true);
    await purge(a!, id);
    expect(await write(b!, "B 離線寫的")).toBe(true); // B never heard of A's day note: it starts the day itself, generation 1 as well
    expect(await write(b!, "B 的第二行")).toBe(true);
    const tag = await onNode(b!.node, async () => String((await b!.call("POST", "/api/tags", { name: "旅行" })).id));
    await onNode(b!.node, () => b!.call("PUT", `/api/nodes/${id}/tags/${tag}`));
    expect([(await dayNote(a!, id)).gen, (await dayNote(b!, id)).gen], "A's delete ended generation 1; B made generation 1 too").toEqual([1, 1]);
    await exchange(b!, a!);
    await exchange(a!, b!);
    expect([(await dayNote(a!, id)).shown, (await dayNote(b!, id)).shown], "generation 1 is dead on both: the day note is gone").toEqual([false, false]);
    for (const p of [a!, b!]) {
      expect(await rowOn(p, id), `${p.name}: B's lines are on the rescue list, offered back into ${DAY}`).toMatchObject({
        title: DAY, day: DAY, items: expect.arrayContaining([{ kind: "body", preview: "B 離線寫的 B 的第二行" }]), with: [{ kind: "tag", count: 1 }],
      });
    }
    expect(JSON.stringify(await rowOn(a!, id)), "control: A's own line, which its delete had held, is not on the list").not.toContain("A 寫的");

    const done = await onNode(a!.node, () => a!.call("POST", `/api/history/rescues/${id}/put-back-into-day`));
    expect(done).toEqual({ day: DAY });
    expect(await dayNote(a!, id), "the lines are in that day's note, under the same id: generation 2").toEqual({ shown: true, gen: 2, markdown: "B 離線寫的\n\nB 的第二行\n" });
    expect(await rowOn(a!, id), "the note's own writes left the list; the tag that hung on it stays, and the row no longer offers the day").toEqual({
      id, title: null, day: null, items: [], with: [{ kind: "tag", count: 1 }], deleted_at: expect.any(String),
    });
    expect(await onNode(a!.node, () => a!.call("POST", `/api/history/rescues/${id}/put-back-into-day`).then(() => "taken", (e: Error) => e.message)),
      "a second press: nothing left to put back, nothing written").toMatch(/409.*not_a_day_note/);
    expect((await dayNote(a!, id)).markdown).toBe("B 離線寫的\n\nB 的第二行\n");
    const report = await exchange(a!, b!);
    expect(report.rejected).toEqual([]);
    await exchange(b!, a!);
    expect(await dayNote(b!, id), "B takes the day note of generation 2 as it was put back").toEqual({ shown: true, gen: 2, markdown: "B 離線寫的\n\nB 的第二行\n" });
    expect(await rowOn(b!, id), "B lists what A's list keeps: the tag only").toMatchObject({ items: [], with: [{ kind: "tag", count: 1 }], day: null });
    // the tag that stayed is set aside with 「不要了」 on the note made again: the list empties on both, the day note is as it was
    await onNode(b!.node, () => b!.call("POST", `/api/history/rescues/${id}/dismiss`));
    await exchange(b!, a!); await exchange(a!, b!);
    for (const p of [a!, b!]) {
      expect(await rowOn(p, id), `${p.name}: nothing left on the list`).toBeUndefined();
      expect(await dayNote(p, id), `${p.name}: the day note is untouched by the 「不要了」`).toEqual({ shown: true, gen: 2, markdown: "B 離線寫的\n\nB 的第二行\n" });
    }
    await expectSame(a!, b!, "after 「放回那天的日記」 and 「不要了」");
  }, 600_000);

  it("B (offline) renamed its day note and wrote in it: 「放回那天的日記」 puts the lines back, and the rename stays on the list on both nodes", async () => {
    const [a, b] = await threePeers(open);
    const space = await personalSpace(a!);
    const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space!, DAY));
    expect(await write(a!, "A 寫的")).toBe(true);
    await purge(a!, id);
    expect(await write(b!, "B 離線寫的")).toBe(true);
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${id}`, { title: "旅行第一天" }));
    await exchange(b!, a!); await exchange(a!, b!);
    expect(await rowOn(a!, id), "the row: the rename and the lines; the day found by the id").toMatchObject({
      title: "旅行第一天", day: DAY, items: expect.arrayContaining([{ kind: "title", title: "旅行第一天" }, { kind: "body", preview: "B 離線寫的" }]),
    });
    expect(await onNode(a!.node, () => a!.call("POST", `/api/history/rescues/${id}/put-back-into-day`))).toEqual({ day: DAY });
    expect(await dayNote(a!, id)).toEqual({ shown: true, gen: 2, markdown: "B 離線寫的\n" });
    const after = await rowOn(a!, id);
    expect(after, "the rename was not put back, so it is not set aside: it stays, without the lines and without the day").toMatchObject({
      title: "旅行第一天", day: null, items: [{ kind: "title", title: "旅行第一天" }], with: [],
    });
    await exchange(a!, b!); await exchange(b!, a!);
    expect(await rowOn(b!, id), "B lists the same").toMatchObject({ title: "旅行第一天", day: null, items: [{ kind: "title", title: "旅行第一天" }] });
    expect(await dayNote(b!, id)).toEqual({ shown: true, gen: 2, markdown: "B 離線寫的\n" });
    await expectSame(a!, b!, "after putting back a renamed day note");
    // and the rename can still be kept as a note of its own
    const saved = await onNode(a!.node, () => a!.call("POST", `/api/history/rescues/${id}/save`, { default_title: "Rescued content" })) as { note_id: string };
    expect(await onNode(a!.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [saved.note_id])).rows[0]?.title)).toBe("旅行第一天");
    expect(await rowOn(a!, id)).toBeUndefined();
  }, 600_000);

  it("a tag B applied offline to the dead day stays on the list when the same tag is applied to the day opened again; 「不要了」 then empties it on both", async () => {
    const [a, b] = await threePeers(open);
    const space = await personalSpace(a!);
    const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space!, DAY));
    const tag = await onNode(a!.node, async () => String((await a!.call("POST", "/api/tags", { name: "旅行" })).id));
    await exchange(a!, b!);
    expect(await write(a!, "A 寫的")).toBe(true);
    await purge(a!, id);
    expect(await write(b!, "B 離線寫的")).toBe(true);
    await onNode(b!.node, () => b!.call("PUT", `/api/nodes/${id}/tags/${tag}`));
    await exchange(b!, a!); await exchange(a!, b!);
    expect(await write(a!, "A 重開後寫的")).toBe(true);
    await onNode(a!.node, () => a!.call("PUT", `/api/nodes/${id}/tags/${tag}`)); // the same tag on the day opened again: the same row key
    expect(await rowOn(a!, id), "the dead generation's tag is still on the list though a tag row with its key is here").toMatchObject({ with: [{ kind: "tag", count: 1 }] });
    await exchange(a!, b!); await exchange(b!, a!);
    expect(await rowOn(b!, id), "B lists it too").toMatchObject({ with: [{ kind: "tag", count: 1 }] });
    await onNode(a!.node, () => a!.call("POST", `/api/history/rescues/${id}/dismiss`));
    await exchange(a!, b!); await exchange(b!, a!);
    for (const p of [a!, b!]) {
      expect(await rowOn(p, id), `${p.name}: nothing left`).toBeUndefined();
      expect(await onNode(p.node, async () => (await q(`SELECT 1 FROM node_tags WHERE node_id = $1 AND tag_id = $2`, [id, tag])).rowCount), `${p.name}: the day's own tag is kept`).toBe(1);
    }
    await expectSame(a!, b!, "after letting the dead generation's tag go");
  }, 600_000);

  it("a day note both had, written on B offline and deleted for good on A: the row names the day though the delete had held its title; put back, the lines are in it", async () => {
    const [a, b] = await threePeers(open);
    const space = await personalSpace(a!);
    const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space!, DAY));
    expect(await write(a!, "兩邊都有的一行")).toBe(true);
    await exchange(a!, b!);
    expect(await write(b!, "B 離線補的")).toBe(true);
    await purge(a!, id);
    await exchange(b!, a!); await exchange(a!, b!);
    const row = await rowOn(a!, id);
    expect(row, "only B's text is rescued (A's delete held the title), and the row still offers the day").toMatchObject({ title: null, day: DAY });
    expect(await onNode(a!.node, () => a!.call("POST", `/api/history/rescues/${id}/put-back-into-day`))).toEqual({ day: DAY });
    expect(await dayNote(a!, id)).toEqual({ shown: true, gen: 2, markdown: "兩邊都有的一行\n\nB 離線補的\n" });
    expect(await rowOn(a!, id), "the row left the list: it held nothing else").toBeUndefined();
  }, 600_000);

  it("the day opened again before the press: the lines are appended to the day note that is there, and the row leaves the list", async () => {
    const [a, b] = await threePeers(open);
    const space = await personalSpace(a!);
    const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space!, DAY));
    expect(await write(a!, "A 寫的")).toBe(true);
    await purge(a!, id);
    expect(await write(b!, "B 離線寫的")).toBe(true);
    await exchange(b!, a!);
    expect(await write(a!, "A 重開後寫的")).toBe(true); // A opens the day again: generation 2, before anyone acts on the list
    expect(await dayNote(a!, id)).toMatchObject({ shown: true, gen: 2 });
    expect(await rowOn(a!, id), "the day made again keeps the dead generation's rescue on the list").toMatchObject({ day: DAY, items: expect.arrayContaining([{ kind: "body", preview: "B 離線寫的" }]) });
    expect(await onNode(a!.node, () => a!.call("POST", `/api/history/rescues/${id}/put-back-into-day`))).toEqual({ day: DAY });
    expect(await dayNote(a!, id), "appended after what the day has now; still generation 2").toEqual({ shown: true, gen: 2, markdown: "A 重開後寫的\n\nB 離線寫的\n" });
    expect(await rowOn(a!, id)).toBeUndefined();
    await exchange(a!, b!); await exchange(b!, a!);
    expect(await dayNote(b!, id)).toEqual({ shown: true, gen: 2, markdown: "A 重開後寫的\n\nB 離線寫的\n" });
    expect(await rowOn(b!, id)).toBeUndefined();
    await expectSame(a!, b!, "after putting back into a day opened again");
  }, 600_000);

  it("only the person's own day note offers it: a note that is no day's, and a day with the 日記 module off and no note, are refused and write nothing", async () => {
    const [a, b] = await threePeers(open);
    const space = await personalSpace(a!);
    const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space!, DAY));
    const other = "d4d4d4d4-0000-4d4d-8d4d-d4d4d4d4d4d4";
    expect(await write(a!, "A 寫的")).toBe(true);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: other, title: DAY, markdown: "x", space_id: space }));
    await exchange(a!, b!);
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${other}`, { markdown: "x\n\nB 補的" }));
    expect(await write(b!, "B 補的")).toBe(true);
    await purge(a!, other);
    await purge(a!, id);
    await exchange(b!, a!);
    expect(await rowOn(a!, other), "a note titled as a day is no day note: its id is not the day's").toMatchObject({ day: null });
    expect(await onNode(a!.node, () => a!.call("POST", `/api/history/rescues/${other}/put-back-into-day`).then(() => "ok", (e: Error) => e.message))).toMatch(/409.*not_a_day_note/);
    await onNode(a!.node, () => q(`UPDATE workspaces SET modules_off = modules_off || '["daily"]'::jsonb WHERE id = $1`, [a!.ws]));
    expect(await onNode(a!.node, () => a!.call("POST", `/api/history/rescues/${id}/put-back-into-day`).then(() => "ok", (e: Error) => e.message)),
      "the module off and no day note: nowhere to put them").toMatch(/409.*no_day_note/);
    expect(await dayNote(a!, id), "nothing was written").toMatchObject({ shown: false });
    expect(await rowOn(a!, id), "the set-aside rolled back with it: the row is still there").toMatchObject({ day: DAY });
  }, 600_000);
});
