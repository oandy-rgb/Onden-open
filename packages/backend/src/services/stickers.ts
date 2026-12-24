// A person's stickers (table `stickers`, migration 259; proposal docs/architecture/proposals/stickers-2026-12-06.md §1, §5.5). Each person has their own:
// nobody else reads or writes them (the owner's decision 1 of 2026-12-06). The one entry for every sticker write; routes/stickers.ts only parses requests.
//
//   listStickers(actor, { deleted })            a person's stickers, or the ones in "recently deleted"
//   saveSticker(actor, input)                   「存成貼紙」: the content (a piece of a page), a name and a set   STICKER_SAVED
//   changeSticker(actor, id, { name, set_name, favourite })
//                                               a new name / another set / 收藏 on or off, one event each      STICKER_RENAMED / STICKER_MOVED /
//                                                                                                              STICKER_FAVOURITE_CHANGED
//   deleteSticker / putBackSticker              into "recently deleted" / back out of it                       STICKER_DELETED / STICKER_RESTORED
//   purgeSticker                                gone for good, only from "recently deleted"                    STICKER_PURGED (cannot be undone)
//
// Who: a person only (requirePerson): a temporary session reads its person's stickers (personalDataOwnerId) but never writes one, and a delegated token
// (an AI) neither reads nor writes them. Every write runs under the workspace event lock with the CURRENT actor (resolveCurrentActor) and goes through
// mutate(), so the row, its event and its stamps commit together. The event names the sticker and the field it changed, with the value before (tx_meta
// prev_field_values) and after; never the content (it can be 256 KB and says nothing about what changed).
//
// Undo (History, services/eventRestore restoreEvent): every event but the purge has an inverse here (registerRestoreHandler). An inverse checks that the
// sticker is still the restorer's and still holds what the event wrote; a later change of that field is never overwritten (state_conflict).
// Two devices that change the same field before they meet: the later write wins; a written value also beats one that only came with a later create of the same id
// (spine/stampedMerge/dbUnits.ts `conflicts: "written-wins"`).
//
// Pictures: a sticker names a picture by the sha-256 of its stored bytes and its type (§2.6). Saving reads the file the page shows (it must be one the person
// may read) and stores it through the import path (storeMedia origin "import"), which keeps one file per (person, hash): ten stickers of one picture are one
// file. The picture's file is found again by that hash (stickerImageFile).

import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { z } from "zod";
import { isMediaId, mediaRefs } from "@onden/markdown";
import {
  STICKER_LIMITS, decodeSticker, encodeSticker, stickerImageExts, stickerImageTypeOf, stickerNameLength, stickerReceiveProblem, stickerWriteProblem,
} from "@onden/markdown/ink";
import { getWorkspaceId } from "../db.js";
import { db } from "../dbKysely.js";
import { mutate, requireActor } from "../spine/mutate.js";
import { assertAuthority, isTemporarySessionActor, personalDataOwnerId, requirePerson, type Authority } from "../spine/authority.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { CodedStatusError } from "../statusError.js";
import type { ActorCtx } from "../types.js";
import type { Sticker } from "@onden/contract";
import { sha256Hex } from "../utils.js";
import { canReadMedia } from "./mediaAccess.js";
import { mediaFiles } from "./mediaFiles.js";
import { storeMedia } from "./media.js";
import { registerRestoreHandler, type EventRow, type RestoreContext, type RestoreError, type RestoreResult } from "./restoreContract.js";


/** A refusal of a sticker operation: `{ error: code, detail }` with its status (httpError.ts CodedStatusError). */
class StickerRefusal extends CodedStatusError {}

const name = z.string().transform((s) => s.trim()).refine((s) => stickerNameLength(s) <= STICKER_LIMITS.nameChars, "too long");
/** What 「存成貼紙」 sends. `content.images[]` name the page's pictures by `src` (`/api/media/<id>`); the save turns each into its hash and type. */
export const saveStickerSchema = z.object({
  /** Client-minted, so a retry after a lost answer finds the sticker it made. */
  id: z.string().uuid(),
  name: name.default(""),
  set_name: name.default(""),
  content: z.object({
    box: z.object({ w: z.number(), h: z.number() }).passthrough(),
    images: z.array(z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number(), src: z.string(), alt: z.string().default("") })).default([]), // the limit is saveSticker's, so it answers `sticker_too_many_images`
  }).passthrough(),
});
export const stickerChangeSchema = z.object({ name: name.optional(), set_name: name.optional(), favourite: z.boolean().optional() })
  .refine((c) => c.name !== undefined || c.set_name !== undefined || c.favourite !== undefined, "nothing to change");

type Row = { id: string; actor_id: string; name: string; set_name: string; content: unknown; source: string; author: string; licence: string; favourite: boolean; deleted_at: Date | null; created_at: Date };
const COLUMNS = ["id", "actor_id", "name", "set_name", "content", "source", "author", "licence", "favourite", "deleted_at", "created_at"] as const;

function toSticker(row: Row): Sticker {
  return {
    id: row.id, name: row.name, set_name: row.set_name, content: decodeSticker(row.content) ?? { v: 1, box: { w: 0, h: 0 }, ink: { strokes: [], shapes: [] }, texts: [], images: [] },
    source: row.source, author: row.author, licence: row.licence, favourite: row.favourite,
    deleted_at: row.deleted_at ? new Date(row.deleted_at).toISOString() : null, created_at: new Date(row.created_at).toISOString(),
  };
}

const refuse = (status: 400 | 404 | 409 | 413, code: string, detail: string): never => { throw new StickerRefusal(status, code, detail); };

/** The stickers of the person `actor` acts for (a session: its person's), newest first; `deleted`: the ones in "recently deleted" instead. */
export async function listStickers(authenticated: ActorCtx | null, options: { deleted?: boolean } = {}): Promise<Sticker[]> {
  const actor = requireActor(authenticated);
  // a temporary session reads its person's (personalDataOwnerId); a delegated token reads none, refused as every person-only operation is
  if (!isTemporarySessionActor(actor)) requirePerson(actor, "stickers");
  const workspaceId = await getWorkspaceId();
  const rows = await db.selectFrom("stickers").select([...COLUMNS])
    .where("workspace_id", "=", workspaceId).where("actor_id", "=", personalDataOwnerId(actor))
    .where("deleted_at", options.deleted ? "is not" : "is", null)
    .orderBy("created_at", "desc").orderBy("id").execute();
  return rows.map((r) => toSticker(r as Row));
}

/** The stored file of a sticker's picture (hash and type), when this person's import of it is here. */
export async function stickerImageFile(workspaceId: string, actorId: string, hash: string, type: string): Promise<string | null> {
  const exts = stickerImageExts(type);
  if (!exts.length) return null;
  const row = await db.selectFrom("imported_media").select("filename")
    .where("workspace_id", "=", workspaceId).where("actor_id", "=", actorId).where("content_hash", "=", hash).where("extension", "in", exts).executeTakeFirst();
  return row?.filename ?? null;
}

/** What a page's picture (`src`) will be named by, before anything is stored: the type is the file's, as pictureOf takes it, and every hash is 64 hex
 *  digits, so the limits judged on this are the limits of the content saved. A file that is not a picture a sticker holds: pictureOf's refusal. */
function placeholderPicture(src: string): { hash: string; type: string } {
  const type = stickerImageTypeOf(/\.[^.]+$/.exec(mediaRefs(src)[0] ?? "")?.[0] ?? "");
  return type ? { hash: "0".repeat(64), type } : refuse(404, "sticker_image_not_found", "a picture of the sticker is not a stored picture");
}

/** A page's picture (`src`) as a sticker names it: the hash and type of the bytes stored for this person. */
async function pictureOf(actor: ActorCtx, workspaceId: string, src: string): Promise<{ hash: string; type: string }> {
  const id = mediaRefs(src)[0];
  if (!id || !isMediaId(id) || !(await canReadMedia(actor, id, workspaceId))) return refuse(404, "sticker_image_not_found", "a picture of the sticker is not one this person can read");
  const bytes = await mediaFiles().read(id);
  const ext = (/\.[^.]+$/.exec(id)?.[0] ?? "").toLowerCase();
  const type = stickerImageTypeOf(ext);
  if (!bytes || !type) return refuse(404, "sticker_image_not_found", "a picture of the sticker is not a stored picture");
  const stored = await storeMedia(bytes, ext, { actor, workspaceId, origin: "import", spaceId: null });
  if (!stored.ok) return refuse(400, "sticker_image_unreadable", "a picture of the sticker could not be stored");
  const kept = await mediaFiles().read(stored.filename);
  return { hash: sha256Hex(kept ?? bytes), type };
}

/** 「存成貼紙」. Refusals: 400 `sticker_empty` / `sticker_needs_newer_version` / `invalid_sticker`, 413 `sticker_too_large` / `sticker_too_many_strokes` /
 *  `sticker_too_many_images`, 404 `sticker_image_not_found`, 409 `id_conflict` (the id is someone else's). A replay of the same id answers the sticker it made. */
export async function saveSticker(authenticated: ActorCtx | null, input: z.infer<typeof saveStickerSchema>): Promise<Sticker> {
  const workspaceId = await getWorkspaceId();
  return withEventTransaction(workspaceId, async () => {
    const actor = await resolveCurrentActor(requireActor(authenticated), workspaceId);
    requirePerson(actor, "stickers");
    const replay = await ownOrNone(input.id);
    if (replay) return replay.actor_id === actor.id ? toSticker(replay) : refuse(409, "id_conflict", "this id is another sticker's");
    const contentWith = async (picture: (src: string) => Promise<{ hash: string; type: string }>) => {
      const images = [];
      for (const { src, ...place } of input.content.images) images.push({ ...place, ...(await picture(src)) });
      const content = decodeSticker({ ...input.content, v: 1, images });
      if (!content) return refuse(400, "invalid_sticker", "the content is not a sticker");
      const problem = stickerWriteProblem(content);
      if (problem) return refuse(problem === "sticker_empty" || problem === "sticker_needs_newer_version" ? 400 : 413, problem, problem.replace(/_/g, " "));
      return content;
    };
    // The limits first, on the content as it will be: a refused save stores no picture file nobody uses.
    await contentWith(async (src) => placeholderPicture(src));
    const content = await contentWith((src) => pictureOf(actor, workspaceId, src));
    return mutate({
      actor, workspaceId, authority: OWN,
      event: { type: "STICKER_SAVED", targetType: "sticker", targetId: input.id, payload: { name: input.name, set_name: input.set_name }, txMeta: { ui_context: "sticker.save" } },
      apply: async () => toSticker((await db.insertInto("stickers").values({
        id: input.id, workspace_id: workspaceId, actor_id: actor.id, name: input.name, set_name: input.set_name, content: encodeSticker(content), source: "drawn",
      }).returning([...COLUMNS]).executeTakeFirstOrThrow()) as Row),
    });
  });
}

async function ownOrNone(id: string): Promise<Row | undefined> {
  return (await db.selectFrom("stickers").select([...COLUMNS]).where("id", "=", id).forUpdate().executeTakeFirst()) as Row | undefined;
}

/** The person's own sticker, locked; anyone else's answers as one that is not there. */
async function ownSticker(actor: ActorCtx, id: string): Promise<Row> {
  const row = await ownOrNone(id);
  return row && row.actor_id === actor.id ? row : refuse(404, "sticker_not_found", "no such sticker");
}

/** What a sticker write declares: the person's own data (a temporary session never writes it). A purge says more (purgeSticker). */
const OWN: Authority = { kind: "own_personal" };

type Field = "name" | "set_name" | "favourite" | "deleted";
const EVENT_OF: Record<Field, string> = { name: "STICKER_RENAMED", set_name: "STICKER_MOVED", favourite: "STICKER_FAVOURITE_CHANGED", deleted: "STICKER_DELETED" };

type StickerEvent = { type: string; targetType: "sticker"; targetId: string; payload: Record<string, unknown>; txMeta: Record<string, unknown> };

/** One field of one sticker, through mutate(), returning the row. With `event`: an operation of its own (changeSticker, deleteSticker, putBackSticker),
 *  so the row, its event and its stamps commit together. Without: an undo, nested in restoreEvent's restore cascade, whose event restoreStickerEvent
 *  writes with context.record in the same transaction. Each branch names its column in a literal SET, so the guard that reads every write of a carried
 *  column finds it (carriedColumns.integration.test.ts). */
async function writeField(actor: ActorCtx, workspaceId: string, id: string, field: Field, value: string | boolean, event?: StickerEvent): Promise<Row> {
  return mutate({
    actor, workspaceId, authority: OWN, event,
    apply: async () => {
      const table = db.updateTable("stickers");
      const set = field === "name" ? table.set({ name: String(value) })
        : field === "set_name" ? table.set({ set_name: String(value) })
        : field === "favourite" ? table.set({ favourite: value === true })
        : table.set({ deleted_at: value ? new Date().toISOString() : null });
      return (await set.where("id", "=", id).returning([...COLUMNS]).executeTakeFirstOrThrow()) as Row;
    },
  });
}

/** One field of one sticker as its own operation, with its event. `deleted` true / false: into or out of "recently deleted" (STICKER_DELETED /
 *  STICKER_RESTORED). The event carries the value before (tx_meta prev_field_values), which its undo puts back. */
async function changeField(actor: ActorCtx, workspaceId: string, row: Row, field: Field, value: string | boolean, context: string): Promise<Row> {
  const before = field === "deleted" ? row.deleted_at !== null : row[field];
  const type = field === "deleted" && value === false ? "STICKER_RESTORED" : EVENT_OF[field];
  return writeField(actor, workspaceId, row.id, field, value,
    { type, targetType: "sticker", targetId: row.id, payload: { field, value }, txMeta: { ui_context: context, prev_field_values: { [field]: before } } });
}

/** Run `body` on the person's own sticker under the event lock, as the current actor, once `authority` (what the write will declare to mutate) holds:
 *  it refuses a temporary session, requirePerson a delegated token. */
async function onOwnSticker<T>(authenticated: ActorCtx | null, id: string, authority: Authority, body: (actor: ActorCtx, workspaceId: string, row: Row) => Promise<T>): Promise<T> {
  const workspaceId = await getWorkspaceId();
  return withEventTransaction(workspaceId, async () => {
    const actor = await resolveCurrentActor(requireActor(authenticated), workspaceId);
    await assertAuthority(actor, authority);
    requirePerson(actor, "stickers");
    return body(actor, workspaceId, await ownSticker(actor, id));
  });
}

/** Rename, move to another set, mark as a favourite: each given field is its own event; an unchanged one writes nothing. 404 `sticker_not_found`. */
export async function changeSticker(authenticated: ActorCtx | null, id: string, change: z.infer<typeof stickerChangeSchema>): Promise<Sticker> {
  return onOwnSticker(authenticated, id, OWN, async (actor, workspaceId, start) => {
    let row = start;
    for (const field of ["name", "set_name", "favourite"] as const) {
      const value = change[field];
      if (value !== undefined && value !== row[field]) row = await changeField(actor, workspaceId, row, field, value, `sticker.${field}`);
    }
    return toSticker(row);
  });
}

/** Into "recently deleted" (nothing empties it by itself). Already there: answered as it is. 404 `sticker_not_found`. */
export async function deleteSticker(authenticated: ActorCtx | null, id: string): Promise<Sticker> {
  return onOwnSticker(authenticated, id, OWN, async (actor, workspaceId, row) => toSticker(row.deleted_at ? row : await changeField(actor, workspaceId, row, "deleted", true, "sticker.delete")));
}

/** Back out of "recently deleted". Not there: answered as it is. 404 `sticker_not_found`. */
export async function putBackSticker(authenticated: ActorCtx | null, id: string): Promise<Sticker> {
  return onOwnSticker(authenticated, id, OWN, async (actor, workspaceId, row) => toSticker(row.deleted_at ? await changeField(actor, workspaceId, row, "deleted", false, "sticker.put_back") : row));
}

/** Gone for good, from "recently deleted" only (409 `sticker_not_deleted` otherwise); cannot be undone, so never by a temporary session (`irreversible`).
 *  Its picture files stay: other stickers or notes may use the same file. */
export async function purgeSticker(authenticated: ActorCtx | null, id: string): Promise<void> {
  // it cannot be undone, so a temporary session is refused it as irreversible before anything else is asked
  const purge: Authority = { kind: "irreversible", of: OWN };
  await onOwnSticker(authenticated, id, purge, async (actor, workspaceId, row) => {
    if (!row.deleted_at) refuse(409, "sticker_not_deleted", "only a sticker in recently deleted can be deleted for good");
    await mutate({
      actor, workspaceId, authority: purge,
      event: { type: "STICKER_PURGED", targetType: "sticker", targetId: row.id, payload: {}, txMeta: { ui_context: "sticker.purge" } },
      apply: async () => { await db.deleteFrom("stickers").where("id", "=", row.id).execute(); },
    });
  });
}

// ── A workspace move ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A sticker as a backup's extras carry it (services/backupExtras.ts `stickers`): its row, and the backup file holding each picture. */
type BackupSticker = {
  id: string; name: string; set_name: string; content: unknown; source: string; origin: unknown; author: string; licence: string;
  favourite: boolean; deleted_at: string | null; created_at: string; files: Array<{ hash: string; filename: string }>;
};

/** Put a backup's stickers into the workspace as `by`'s own (a workspace move, inside BACKUP_RESTORED's runCascade: services/backupRestore.ts). The checks
 *  of a received sticker, not a save's limits: a sticker another version saved within its own limits comes across. An id already used here gets a new one.
 *  Its pictures: the backup's file, stored again through the import path, which knows it by its hash for this person (one file per hash; a file left on
 *  disk by a move that then rolled back is an unused file, as for a note's). When no stored file answers the sticker's (hash, type) afterwards (the backup
 *  has none, or its bytes are another hash), the picture did not come across: counted in `picturesLeftOut`, which the restore report tells. */
export async function restoreBackupStickers(
  workspaceId: string, by: ActorCtx, stickers: readonly BackupSticker[], attachment?: (filename: string) => Promise<{ stream: Readable; size: number } | null>,
): Promise<{ written: number; picturesLeftOut: number }> {
  const done = { written: 0, picturesLeftOut: 0 };
  for (const r of stickers) {
    const content = decodeSticker(r.content);
    if (!content || stickerReceiveProblem(content) || !Number.isFinite(Date.parse(r.created_at)) || (r.deleted_at && !Number.isFinite(Date.parse(r.deleted_at)))) continue;
    const taken = await db.selectFrom("stickers").select("id").where("id", "=", r.id).executeTakeFirst();
    // nested in the restore's cascade: BACKUP_RESTORED is the event, and the root already holds the lock, the stamps and the authority
    await mutate({
      actor: by, workspaceId, authority: { kind: "cascade" },
      apply: async () => {
        await db.insertInto("stickers").values({
          id: taken ? randomUUID() : r.id, workspace_id: workspaceId, actor_id: by.id, name: r.name, set_name: r.set_name, content: encodeSticker(content),
          source: r.source, origin: r.origin === null || r.origin === undefined ? null : JSON.stringify(r.origin), author: r.author, licence: r.licence,
          favourite: r.favourite, deleted_at: r.deleted_at, created_at: r.created_at,
        }).execute();
      },
    });
    for (const image of content.images) {
      const file = r.files.find((f) => f.hash === image.hash);
      const ext = stickerImageExts(image.type).find((e) => file?.filename.endsWith(e));
      const source = file && ext && attachment ? await attachment(file.filename) : null;
      if (source && ext) {
        const chunks: Buffer[] = [];
        for await (const chunk of source.stream) chunks.push(chunk as Buffer);
        await storeMedia(Buffer.concat(chunks), ext, { actor: by, workspaceId, origin: "import", spaceId: null });
      }
      if (!(await stickerImageFile(workspaceId, by.id, image.hash, image.type))) done.picturesLeftOut++;
    }
    done.written++;
  }
  return done;
}

// ── Undo ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// What each event wrote, as (field, value it left): STICKER_SAVED left the sticker live, the others their `payload.value`. The inverse puts the value
// before back, when the sticker still holds what the event left (else a later change would be overwritten: state_conflict).

const STICKER_EVENTS = ["STICKER_SAVED", "STICKER_RENAMED", "STICKER_MOVED", "STICKER_FAVOURITE_CHANGED", "STICKER_DELETED", "STICKER_RESTORED"] as const;

type Inverse = { field: Field; left: string | boolean; back: string | boolean };
function inverseOf(row: EventRow): Inverse | null {
  if (row.event_type === "STICKER_SAVED") return { field: "deleted", left: false, back: true };
  const field = row.payload.field as Field;
  const left = row.payload.value as string | boolean;
  const back = (row.tx_meta.prev_field_values as Record<string, unknown> | undefined)?.[field] as string | boolean | undefined;
  if (!(field in EVENT_OF) || (typeof left !== "string" && typeof left !== "boolean") || (typeof back !== "string" && typeof back !== "boolean")) return null;
  return { field, left, back };
}

const now = (row: Row, field: Field): string | boolean => (field === "deleted" ? row.deleted_at !== null : row[field]);

async function restoreStickerEvent(row: EventRow, context: RestoreContext): Promise<RestoreResult | RestoreError> {
  const actor = context.actorContext;
  requirePerson(actor, "stickers");
  await assertAuthority(actor, OWN);
  const inverse = inverseOf(row);
  if (!inverse) return { code: "unsupported", status: 422, detail: "this sticker change has no recorded value to go back to" };
  const current = await ownOrNone(row.target_id);
  if (!current || current.actor_id !== actor.id) return { code: "not_found", status: 404, detail: "the sticker is not there any more" };
  const value = now(current, inverse.field);
  // the same refusals as every inverse (eventRestore/refusals.ts, not imported: that module's entry would load the restore core into this registrant)
  if (value === inverse.back) return { code: "already_in_state", status: 409, detail: "the sticker already holds what it had before" };
  if (value !== inverse.left) return { code: "state_conflict", status: 409, detail: "the sticker was changed again after this", force_available: false };
  await writeField(actor, row.workspace_id, current.id, inverse.field, inverse.back); // its event is written by context.record, in the same restore transaction
  const type = inverse.field === "deleted" ? (inverse.back ? "STICKER_DELETED" : "STICKER_RESTORED") : EVENT_OF[inverse.field];
  return context.record({ eventType: type, payload: { field: inverse.field, value: inverse.back }, inverseOp: `sticker.${inverse.field}`, previous: { [inverse.field]: value } });
}

registerRestoreHandler({
  eventTypes: STICKER_EVENTS,
  restore: restoreStickerEvent,
  async preview(row) {
    const inverse = inverseOf(row);
    if (!inverse) return { code: "unsupported", status: 422, detail: "this sticker change has no recorded value to go back to" };
    const current = await ownOrNone(row.target_id);
    return { kind: "sticker", can_apply_cleanly: !!current && now(current, inverse.field) === inverse.left };
  },
});
