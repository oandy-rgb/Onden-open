// The rescue list of the notes deleted for good, for 「最近刪除」, and what a person does with a row of it (permanent-delete redesign §2.5 option 1; §7 batch 4,
// 「救回接上產品（後半）」). A note one device deleted for good while another device was still writing it keeps those later writes (its rescue: the spine's
// stampedMerge/dbDismiss.ts reads them). Each row offers actions; this file has them:
//   「不要了」 (dismissNoteRescue)        sets every write of the row aside: it leaves the list on every device (one event, RESCUE_SET_ASIDE).
//   「存成新筆記」 (saveNoteRescueAsNote)  makes a new note of the rescued title and text, in the space the note was in, applies the rescued tags that still exist,
//                                        and sets the row aside, in ONE transaction (the creation's NODE_CREATED and RESCUE_SET_ASIDE).
//   「放回 <那一天> 的日記」 (putNoteRescueBackIntoDay)  only on a row that is the reader's own day note (`day`; §2.3, the owner's question 8 丙): the rescued
//                                        lines go into that day's note, under the same id (made again, the next generation, when it is gone; appended when the day
//                                        was opened again), and only what is put back is set aside: the text, and the note's writes the day note now says again
//                                        (its title, the day); a rename or a value it does not say, and the rows that hung on it (a tag, a value), stay on the
//                                        list, in ONE transaction (the day note's NODE_CREATED or NODE_UPDATED, and RESCUE_SET_ASIDE).
// The list says what a row holds in plain words (`items`, `with`); it names no field, id or stamp a person would see (the row's `id` is for the actions only).
// A row of the list is readable when its space is (services/readPolicy.ts readableSpaceScopeSql). Every action needs to manage that space, as the delete did:
// 「存成新筆記」 too, because it sets aside what it does not carry (values, a board position), and no set-aside can be undone (RESCUE_SET_ASIDE is irreversible).
// An action reads its row, the space and the current actor under the workspace's event lock, so of two at once the second finds the row gone (404) and writes nothing.
//
// Example: const rows = await listNoteRescues(actor, ws); await saveNoteRescueAsNote(actor, ws, rows[0].id);
//          if (rows[1].day) await putNoteRescueBackIntoDay(actor, ws, rows[1].id);

import type { RescueItem, RescueRow, RescueWith } from "@onden/contract";
import { cutToGraphemes, isUuid } from "@onden/markdown";
import { db, numberedSql } from "../dbKysely.js";
import type { ActorCtx } from "../types.js";
import { assertAuthority, type Authority } from "../spine/authority.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { mutate } from "../spine/mutate.js";
import { tagNodeSql } from "../spine/nodeSql.js";
import { noteUnitTexts, rescuesOfDeadNotes, setAsideRescue, type NoteRescue } from "../spine/stampedMerge/index.js";
import { CodedStatusError } from "../statusError.js";
import { localDayId } from "../localDay.js";
import { readableScopeSql, readableSpaceScopeSql } from "./readPolicy.js";
import { createNote } from "./noteCreate.js";
import { appendToDayNote, dayOfOwnDayNote } from "./dayNotes.js";

// the row's form is the contract's (packages/contract/src/history.ts RescueRow): one definition for the server and the app

const PREVIEW_CHARS = 120;
const WITH_KIND: Record<string, RescueWith["kind"]> = { node_tags: "tag", node_attributes: "value", node_positions: "card" };
/** The fields a person reads as the note's text; the rest are counted as "other" (a slug is part of the rename that wrote it). */
const textOf = (r: NoteRescue, field: string): string | null => {
  const w = r.writes.find((x) => x.field === field && typeof x.cell.value === "string");
  return w ? (w.cell.value as string) : null;
};
/** The rescued lines of the note's text: every head of it (two devices that each wrote are both rescued), each once, without trailing blank lines. "" when none. */
const rescuedLines = (r: NoteRescue): string =>
  [...new Set(r.writes.filter((x) => x.field === "body" && typeof x.cell.value === "string").map((x) => (x.cell.value as string).replace(/\s+$/, "")).filter((x) => x.trim()))].join("\n\n");
/** The day the row is the reader's own day note of, when it has lines to put back (the row then offers 「放回 <那一天> 的日記」); else null. Which day: the
 *  one whose derived id is the note's (dayNotes.ts dayOfOwnDayNote), the rescued title or slug first (a day note's are its date; when the delete had held
 *  them, as for a day note both devices had, the day is looked for outward from the workspace's day of the delete, localDay.ts; it is only where the
 *  search starts: the answer is whichever day's derived id matches). */
const dayOfRescue = (r: NoteRescue, dayOf: Awaited<ReturnType<typeof dayOfOwnDayNote>>): string | null =>
  rescuedLines(r) ? dayOf(r.note, { space: r.space, hints: [textOf(r, "title"), textOf(r, "slug")], around: localDayId(new Date(r.deletedWall)) }) : null;

function rowOf(r: NoteRescue, day: string | null): RescueRow {
  const title = textOf(r, "title"), body = textOf(r, "body");
  const items: RescueItem[] = [];
  if (title !== null) items.push({ kind: "title", title });
  if (body !== null && body.trim()) items.push({ kind: "body", preview: cutToGraphemes(body.trim().replace(/\s+/g, " "), PREVIEW_CHARS) });
  const others = new Set(r.writes.map((w) => w.field).filter((f) => f !== "title" && f !== "body" && f !== "slug"));
  if (others.size) items.push({ kind: "other", count: others.size });
  const counts = new Map<RescueWith["kind"], number>();
  for (const h of r.hanging) { const k = WITH_KIND[h.table] ?? "other"; counts.set(k, (counts.get(k) ?? 0) + 1); }
  const order: RescueWith["kind"][] = ["tag", "value", "card", "other"];
  return { id: r.note, title, deleted_at: new Date(r.deletedWall).toISOString(), items, with: order.filter((k) => counts.has(k)).map((kind) => ({ kind, count: counts.get(kind)! })), day };
}

/** The spaces `actor` may read, among `spaces`. */
async function readableSpaces(actor: ActorCtx, spaces: readonly string[]): Promise<Set<string>> {
  if (!spaces.length) return new Set();
  const params: unknown[] = [spaces];
  const text = `SELECT x.space_id::text AS id FROM (SELECT id AS space_id FROM spaces WHERE id = ANY($1::uuid[])) x WHERE ${readableSpaceScopeSql(actor, "x", params)}`;
  return new Set((await numberedSql<{ id: string }>(text, params).execute(db)).rows.map((r) => r.id));
}

/** Of `ids`, the live tags `actor` may read (readableScopeSql: the same rule as any read of a node). */
async function liveReadableTags(actor: ActorCtx, workspaceId: string, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const params: unknown[] = [workspaceId, [...ids]];
  const text = `SELECT n.id::text AS id FROM content_nodes n WHERE n.workspace_id = $1 AND n.id = ANY($2::uuid[]) AND ${tagNodeSql("n")} AND ${readableScopeSql(actor, "n", params)}`;
  return (await numberedSql<{ id: string }>(text, params).execute(db)).rows.map((x) => x.id);
}

/** The rows of the rescue list `actor` may read, the latest delete first. */
export async function listNoteRescues(actor: ActorCtx, workspaceId: string): Promise<RescueRow[]> {
  const all = await rescuesOfDeadNotes(workspaceId);
  const readable = await readableSpaces(actor, [...new Set(all.map((r) => r.space).filter((s): s is string => !!s))]);
  const dayOf = await dayOfOwnDayNote(actor, workspaceId);
  return all.filter((r) => r.space !== null && readable.has(r.space)).map((r) => rowOf(r, dayOfRescue(r, dayOf)));
}

/** The row `id` as `actor` may act on it: 404 `rescue_not_found` when there is none (gone, set aside already, or not readable). Call under the event lock with
 *  the current actor (resolveCurrentActor), so the row and the space read here are the ones the action writes against. */
async function rescueFor(actor: ActorCtx, workspaceId: string, id: string): Promise<NoteRescue & { space: string }> {
  const [r] = await rescuesOfDeadNotes(workspaceId, [id]);
  if (!r || r.space === null || !(await readableSpaces(actor, [r.space])).has(r.space)) throw rescueNotFound();
  return r as NoteRescue & { space: string };
}

const rescueNotFound = () => new CodedStatusError(404, "rescue_not_found", "no rescue of that note");
const setAsideAuthority = (space: string): Authority => ({ kind: "irreversible", of: { kind: "space", spaceId: space, need: "manage" } });

/** Sets the row aside inside the action's transaction, as `actor` (mutate re-reads it under the lock): every write of it, or only the note's own writes `only`
 *  says yes to (dbDismiss.ts setAsideRescue). Nothing set aside is a 404 that rolls the action back. */
async function setAside(actor: ActorCtx, workspaceId: string, r: NoteRescue & { space: string }, how: "dismissed" | "saved" | "put_back", extra: Record<string, unknown> = {},
  only?: (x: NoteRescue["writes"][number]) => boolean): Promise<number> {
  return mutate({
    actor, workspaceId, authority: setAsideAuthority(r.space),
    event: { type: "RESCUE_SET_ASIDE", targetType: "node", targetId: r.note, payload: { how, ...extra } },
    apply: async () => {
      const n = await setAsideRescue(actor, workspaceId, r.note, only);
      if (n === 0) throw rescueNotFound();
      return n;
    },
  });
}

/** 「不要了」: every write of the row is set aside; nothing of it comes back. */
export async function dismissNoteRescue(actor: ActorCtx, workspaceId: string, id: string): Promise<{ set_aside: number }> {
  return withEventTransaction(workspaceId, async () => {
    const current = await resolveCurrentActor(actor, workspaceId);
    const r = await rescueFor(current, workspaceId, id);
    return { set_aside: await setAside(current, workspaceId, r, "dismissed") };
  });
}

/** 「存成新筆記」: a new note with the rescued title and text in the note's space, the rescued tags that still exist applied to it, and the row set aside. `defaultTitle` (already in the person's language) is the title when the rescue kept none. */
export async function saveNoteRescueAsNote(actor: ActorCtx, workspaceId: string, id: string, defaultTitle: string): Promise<{ note_id: string }> {
  return withEventTransaction(workspaceId, async () => {
    const current = await resolveCurrentActor(actor, workspaceId);
    const r = await rescueFor(current, workspaceId, id);
    // refused before the note is made: the set-aside below needs it, and a refusal there would only roll the note back
    await assertAuthority(current, setAsideAuthority(r.space));
    // the tags another device had applied to it (`with`): each one that is still a tag and that the person may apply to the new note (createNote applies them
    // under the tag endpoint's policy, each its own TAG_APPLIED)
    const candidateTags = r.hanging.filter((h) => h.table === "node_tags").map((h) => h.row.split("/")[1] ?? "").filter(isUuid);
    const tagIds = await liveReadableTags(current, workspaceId, candidateTags);
    const created = await createNote({
      actor: current, workspaceId, title: textOf(r, "title") ?? defaultTitle, markdown: textOf(r, "body") ?? "", spaceId: r.space, tagIds,
      event: { uiContext: "history.rescue.save" },
    });
    const noteId = created.node.id;
    await setAside(current, workspaceId, r, "saved", { note_id: noteId });
    return { note_id: noteId };
  });
}

/** 「放回 <那一天> 的日記」 (permanent-delete redesign §2.3, the owner's question 8 丙; the core's putRescueBack): one device deleted a day note for good while
 *  another, which had not heard of it, opened the same day and wrote in it. The row is that day's note in the reader's own personal space (its `day`); its
 *  rescued lines go into that day's note, appended when the day was opened again, or starting it under the same derived id, the next generation (a person's
 *  write, through appendToDayNote: createNote / updateNode and their checks). Only what is put back is set aside (the core's putRescueBack sets aside the
 *  writes it was given): the text, and each of the note's own writes whose value the day note now holds (the title and slug that are the day, what a new
 *  note starts with); a write it does not say again (a rename on the other device) and the rows that hung on it stay on the list. The day note is written
 *  first, then the set-aside, judged by what the day note holds then: one transaction, under the event lock, as the reader now is, so a second press finds nothing to put back (409, or 404 once nothing of the
 *  row is left) and writes nothing.
 *  409 `not_a_day_note`: the row is no day note of the reader's own, or has no lines (the row does not offer it); 409 `no_day_note`: the day has no note and
 *  the 日記 module is off (nothing is written).
 *  Example: await putNoteRescueBackIntoDay(actor, ws, row.id)  // { day: "2026-12-03" } */
export async function putNoteRescueBackIntoDay(actor: ActorCtx, workspaceId: string, id: string): Promise<{ day: string }> {
  return withEventTransaction(workspaceId, async () => {
    const current = await resolveCurrentActor(actor, workspaceId);
    const r = await rescueFor(current, workspaceId, id);
    // refused before anything else is asked or written, as 「存成新筆記」 is: what it sets aside cannot be undone
    await assertAuthority(current, setAsideAuthority(r.space));
    const day = dayOfRescue(r, await dayOfOwnDayNote(current, workspaceId));
    if (!day) throw new CodedStatusError(409, "not_a_day_note", "this is not the day note of one of your days, with lines to put back");
    if (!(await appendToDayNote(current, workspaceId, day, rescuedLines(r), "history.rescue.put_back"))) {
      throw new CodedStatusError(409, "no_day_note", "there is no day note to put the lines in, and day notes are off");
    }
    const now = await noteUnitTexts(workspaceId, r.note);
    await setAside(current, workspaceId, r, "put_back", { day }, (x) => x.field === "body" || (now.has(x.field) && now.get(x.field) === x.cell.value));
    return { day };
  });
}
