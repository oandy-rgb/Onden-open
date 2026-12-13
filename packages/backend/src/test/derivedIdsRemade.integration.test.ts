// A row with a derived id made again after a permanent delete (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.3, §7 batch 6), on real
// databases, each case with its control:
//   - two nodes that both heard of the delete and reopen the same day make the SAME generation of the day note (both start from the even life of the delete), so
//     the exchange keeps one note and reports nothing for rescue; services/derivedIds.ts newIdFor gives the derived id again (not a random one);
//   - the fixed case of §2.3: A deletes the day note for good, B, which never heard of it, opens the same day and writes; after the exchange B's lines are on the
//     rescue list and the day note is gone on both. 「放回 <那一天> 的日記」 (POST /api/nodes/:id/put-back-into-day, services/dayNotes.ts putBackIntoDayNote; the owner's question 8 丙) puts them back
//     under the same id as generation 2, and the other node takes that as it is.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { DAY_NOTE_NAMESPACE, dayNoteIdName, derivedIdName } from "@onden/markdown";
import { q, withTransaction } from "../db.js";
import { uuidV5 } from "../utils.js";
import { appendToDayNote, putBackIntoDayNote } from "../services/dayNotes.js";
import { derivedId, newIdFor } from "../services/derivedIds.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { exchange, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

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

  // §2.3's fixed case and the owner's question 8 丙. Until batch 4 stores the values of a dead generation, the rescue list is what the node that TAKES the
  // unseen writes reports (stampedGenerationsMerge.integration.test.ts says the same of a note made again): here A, taking B's day note after its own delete. The
  // same person acts on it there; the put-back is a write of generation 2 that B then takes as any write.
  it("A deletes the day for good, B (offline) opens it and writes: B's lines are on the rescue list; 「放回那天的日記」 puts them back as generation 2 on both", async () => {
    const [a, b] = await threePeers(open);
    const space = await personalSpace(a!);
    const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space!, DAY));
    expect(await write(a!, "A 寫的")).toBe(true);
    await purge(a!, id);
    expect(await write(b!, "B 離線寫的")).toBe(true); // B never heard of A's day note: it starts the day itself, generation 1 as well
    expect(await write(b!, "B 的第二行")).toBe(true);
    expect([(await dayNote(a!, id)).gen, (await dayNote(b!, id)).gen], "A's delete ended generation 1; B made generation 1 too").toEqual([1, 1]);
    const onA = await exchange(b!, a!);
    await exchange(a!, b!);
    expect([(await dayNote(a!, id)).shown, (await dayNote(b!, id)).shown], "generation 1 is dead on both: the day note is gone").toEqual([false, false]);
    const rescued = onA.rescued.filter((r) => r.row === id).flatMap((r) => r.writes);
    const body = rescued.filter((w) => w.field === "body").map((w) => String(w.cell.value));
    expect(body, "B's lines are on the rescue list").toEqual(["B 離線寫的\n\nB 的第二行\n"]);
    expect(body.join(""), "control: A's own line, which its delete had held, is not").not.toContain("A 寫的");
    // the action: the lines go back into that day's note, under the same id. (Which day: the row's title, a value of its creation, which the rescue list carries
    // once batch 4 stores a dead generation's values; here the test names it.)
    const done = await onNode(a!.node, () => a!.call("POST", `/api/nodes/${id}/put-back-into-day`, { date: DAY, lines: body.join("") }));
    expect(done).toEqual({ result: "put_back" });
    expect(await dayNote(a!, id)).toEqual({ shown: true, gen: 2, markdown: "B 離線寫的\n\nB 的第二行\n" });
    const report = await exchange(a!, b!);
    expect(report.rejected).toEqual([]);
    expect(await dayNote(b!, id), "B takes the day note of generation 2 as it was put back").toEqual({ shown: true, gen: 2, markdown: "B 離線寫的\n\nB 的第二行\n" });
    // control: the action is only for that day's note (another day, or another row, is refused and writes nothing)
    await expect(onNode(a!.node, () => a!.call("POST", `/api/nodes/${id}/put-back-into-day`, { date: "2026-12-04", lines: "x" }))).rejects.toThrow(/409.*not_a_day_note/);
    await expect(onNode(a!.node, () => a!.call("POST", `/api/nodes/${a!.space}/put-back-into-day`, { date: DAY, lines: "x" }))).rejects.toThrow(/409.*not_a_day_note/);
    expect(await onNode(a!.node, () => putBackIntoDayNote(a!.owner, a!.ws, { noteId: id, date: "not a day", lines: "x" }))).toBe("not_a_day_note");
    expect((await dayNote(a!, id)).markdown).toBe("B 離線寫的\n\nB 的第二行\n");
  }, 600_000);
});
