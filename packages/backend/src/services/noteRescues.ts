// The rescue list of the notes deleted for good, for 「最近刪除」, and what a person does with a row of it (permanent-delete redesign §2.5 option 1; §7 batch 4,
// 「救回接上產品（後半）」). A note one device deleted for good while another device was still writing it keeps those later writes (its rescue: the spine's
// stampedMerge/dbDismiss.ts reads them). Each row offers actions; this file has the two every row has:
//   「不要了」 (dismissNoteRescue)        sets every write of the row aside: it leaves the list on every device (one event, RESCUE_SET_ASIDE).
//   「存成新筆記」 (saveNoteRescueAsNote)  makes a new note of the rescued title and text, in the space the note was in, applies the rescued tags that still exist,
//                                        and sets the row aside, in ONE transaction (the creation's NODE_CREATED and RESCUE_SET_ASIDE).
// The list says what a row holds in plain words (`items`, `with`); it names no field, id or stamp a person would see (the row's `id` is for the actions only).
// A row of the list is readable when its space is (services/readPolicy.ts readableSpaceScopeSql). Both actions need to manage that space, as the delete did:
// 「存成新筆記」 too, because it sets aside what it does not carry (values, a board position), and no set-aside can be undone (RESCUE_SET_ASIDE is irreversible).
// An action reads its row, the space and the current actor under the workspace's event lock, so of two at once the second finds the row gone (404) and writes nothing.
//
// Example: const rows = await listNoteRescues(actor, ws); await saveNoteRescueAsNote(actor, ws, rows[0].id);

import type { RescueItem, RescueRow, RescueWith } from "@onden/contract";
import { cutToGraphemes, isUuid } from "@onden/markdown";
import { db, numberedSql } from "../dbKysely.js";
import type { ActorCtx } from "../types.js";
import { assertAuthority, type Authority } from "../spine/authority.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { mutate } from "../spine/mutate.js";
import { tagNodeSql } from "../spine/nodeSql.js";
import { rescuesOfDeadNotes, setAsideRescue, type NoteRescue } from "../spine/stampedMerge/index.js";
import { CodedStatusError } from "../statusError.js";
import { readableScopeSql, readableSpaceScopeSql } from "./readPolicy.js";
import { createNote } from "./noteCreate.js";

// the row's form is the contract's (packages/contract/src/history.ts RescueRow): one definition for the server and the app

const PREVIEW_CHARS = 120;
const WITH_KIND: Record<string, RescueWith["kind"]> = { node_tags: "tag", node_attributes: "value", node_positions: "card" };
/** The fields a person reads as the note's text; the rest are counted as "other" (a slug is part of the rename that wrote it). */
const textOf = (r: NoteRescue, field: string): string | null => {
  const w = r.writes.find((x) => x.field === field && typeof x.cell.value === "string");
  return w ? (w.cell.value as string) : null;
};

function rowOf(r: NoteRescue): RescueRow {
  const title = textOf(r, "title"), body = textOf(r, "body");
  const items: RescueItem[] = [];
  if (title !== null) items.push({ kind: "title", title });
  if (body !== null && body.trim()) items.push({ kind: "body", preview: cutToGraphemes(body.trim().replace(/\s+/g, " "), PREVIEW_CHARS) });
  const others = new Set(r.writes.map((w) => w.field).filter((f) => f !== "title" && f !== "body" && f !== "slug"));
  if (others.size) items.push({ kind: "other", count: others.size });
  const counts = new Map<RescueWith["kind"], number>();
  for (const h of r.hanging) { const k = WITH_KIND[h.table] ?? "other"; counts.set(k, (counts.get(k) ?? 0) + 1); }
  const order: RescueWith["kind"][] = ["tag", "value", "card", "other"];
  return { id: r.note, title, deleted_at: new Date(r.deletedWall).toISOString(), items, with: order.filter((k) => counts.has(k)).map((kind) => ({ kind, count: counts.get(kind)! })) };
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
  return all.filter((r) => r.space !== null && readable.has(r.space)).map(rowOf);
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

/** Sets the row aside inside the action's transaction, as `actor` (mutate re-reads it under the lock). Nothing set aside is a 404 that rolls the action back. */
async function setAside(actor: ActorCtx, workspaceId: string, r: NoteRescue & { space: string }, how: "dismissed" | "saved", extra: Record<string, unknown> = {}): Promise<number> {
  return mutate({
    actor, workspaceId, authority: setAsideAuthority(r.space),
    event: { type: "RESCUE_SET_ASIDE", targetType: "node", targetId: r.note, payload: { how, ...extra } },
    apply: async () => {
      const n = await setAsideRescue(actor, workspaceId, r.note);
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
