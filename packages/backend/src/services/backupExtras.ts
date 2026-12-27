// What a workspace move carries besides the notes: `.onden/extras.json`
// (format 2). The notes, tags and attachments are the sidecars'; this file is the
// person's own state and the workspace's settings that no note holds.
//
//   always written, for the person who made the backup:
//     review      spaced-repetition progress on notes (review_states)
//     blockReview the same on paragraph cards, each named by its note and its block's id in that note. A list of its own: a reader that does not
//                 know it drops it, where a new field on a `review` row would be dropped and the row written on the whole note.
//     focus       focus-timer records, each pointing at a task
//     rss         the subscriptions of the spaces they belong to
//     prefs       personal settings that follow them between devices (actor_prefs)
//     moduleSettings   their per-tag module settings (actor_module_settings)
//     stickers    their stickers (stickers, migration 259), the ones in "recently deleted" too. A sticker names its pictures by hash;
//                 `files` says which stored file holds each, and the backup puts those files in attachments/ (backupArchive.ts).
//   written for the workspace, for the notes, tags and spaces the backup holds:
//     functionRefs     the functions a tag or space provides (function_refs rows with no view id). NOT the saved views (a
//                      note's or tag's `views`), a task's own reference or a card's review reference: their carriers
//                      restore those. A backup made before this was written has none; restoring it is as before.
//   written only for the workspace owner (workspace-level):
//     modules     which built-in modules are on or off
//     site        the latest publish snapshot (the published site as it was)
//
// Stickers have no bound on how many: what does not fit one file goes on in `.onden/stickers-<n>.json` (backupSidecars.ts).
//
// An ordinary restore ignores the file. A workspace move (backupWorkspaceMove.ts)
// writes it into the new workspace, with note and space ids mapped. NOT in it, and
// told to the person after a move: version history and the operation log,
// AI keys (encrypted with the source server's secret), push subscriptions
// and reading progress of feeds (rss_seen). Progress of a paragraph whose card
// word was taken out stays behind too: the new workspace has no block for it.

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { carriedActorId } from "../spine/authority.js";
import type { ActorCtx } from "../types.js";
import { isPrefKey, parsePref } from "./actorPrefs.js";
import { STICKER_LIMITS, decodeSticker } from "@onden/markdown/ink";
import type { Readable } from "node:stream";
import { restoreBackupStickers, stickerImageFile } from "./stickers.js";
import { reviewSeam } from "./reviewSeam.js";
import { blockAddresses, blockIdOfRef } from "./blockNodes.js";
import { ownRefId } from "./functionRefs.js";

export const EXTRAS_VERSION = 1;

export type BackupExtras = {
  version: number;
  review: Array<{ node_id: string; state: string; previous_state: string | null; updated_at: string }>;
  /** `card`: the block holds a review reference. */
  blockReview: Array<{ node_id: string; block_ref: string; card: boolean; state: string; previous_state: string | null; updated_at: string }>;
  focus: Array<{ task_id: string | null; started_at: string; ended_at: string | null; note: string }>;
  rss: Array<{
    id: string; space_id: string; title: string; url: string; fetch_interval_minutes: number; embed: boolean; always_fulltext: boolean;
    auto_dismiss_days: number | null; auto_tag_id: string | null; default_tag_ids: string[] | null; default_parent_id: string | null;
  }>;
  prefs: Array<{ key: string; value: unknown }>;
  moduleSettings: Array<{ tag_id: string; settings: unknown }>;
  stickers: Array<{
    id: string; name: string; set_name: string; content: unknown; source: string; origin: unknown; author: string; licence: string; favourite: boolean;
    deleted_at: string | null; created_at: string;
    /** The stored file of each of its pictures (imported_media: hash and extension → file), for the backup to carry. */
    files: Array<{ hash: string; filename: string }>;
  }>;
  functionRefs: Array<{ holder_node_id: string | null; holder_space_id: string | null; function_id: string; config: Record<string, unknown> }>;
  modules: { modules: string[] | null; modules_off: string[]; modules_confirmed: string[] | null } | null;
  site: { title: string; home_node_id: string | null; payload: unknown; artifact_ref: string | null; created_at: string } | null;
};

const iso = (value: Date | string): string => new Date(value).toISOString();
/** The references a note's own restore carries already: a task's (`tasks`) and a card's (`review`). */
const CARRIED_BY_THE_NOTE = ["tasks", "review"];
const strings = (value: unknown): string[] | null => (Array.isArray(value) && value.every((v) => typeof v === "string") ? value as string[] : null);

/** `actorId`'s own state, and the workspace's when `owner`. `inBackup` is the set of
 *  note ids the backup holds: a row naming any other is left out. */
export async function collectExtras(workspaceId: string, actorId: string, owner: boolean, inBackup: Set<string>, spaceIds: string[]): Promise<BackupExtras> {
  const review = (await db.selectFrom("review_states").select(["node_id", "state", "previous_state", "updated_at"])
    .where("workspace_id", "=", workspaceId).where("actor_id", "=", actorId).where("node_id", "is not", null).execute())
    .flatMap((r) => (r.node_id !== null && inBackup.has(r.node_id) ? [{ ...r, node_id: r.node_id, updated_at: iso(r.updated_at as Date) }] : []));
  // Oldest first, so that rows written back keep which was graded later.
  const graded = await db.selectFrom("review_states").select(["block_id", "state", "previous_state", "updated_at"])
    .where("workspace_id", "=", workspaceId).where("actor_id", "=", actorId).where("block_id", "is not", null).orderBy("updated_at").execute();
  const addresses = await blockAddresses(workspaceId, graded.map((r) => r.block_id!));
  const blockReview: BackupExtras["blockReview"] = [];
  for (const { block_id, state, previous_state, updated_at } of graded) {
    const at = addresses.get(block_id!);
    if (!at || !inBackup.has(at.noteId)) continue;
    const card = (await ownRefId({ kind: "block", id: block_id! }, "review")) !== null;
    blockReview.push({ node_id: at.noteId, block_ref: at.ref, card, state, previous_state, updated_at: iso(updated_at as Date) });
  }
  const focus = (await db.selectFrom("focus_sessions").select(["task_id", "started_at", "ended_at", "note"])
    .where("workspace_id", "=", workspaceId).where("actor_id", "=", actorId).orderBy("started_at").execute())
    .map((r) => ({ task_id: r.task_id && inBackup.has(r.task_id) ? r.task_id : null, note: r.note, started_at: iso(r.started_at as Date), ended_at: r.ended_at ? iso(r.ended_at as Date) : null }));
  const rss = spaceIds.length ? (await db.selectFrom("rss_subscriptions")
    .select(["id", "space_id", "title", "url", "fetch_interval_minutes", "embed", "always_fulltext", "auto_dismiss_days", "auto_tag_id", "default_tag_ids", "default_parent_id"])
    .where("workspace_id", "=", workspaceId).where("space_id", "in", spaceIds).orderBy("created_at").execute()) : [];
  const prefs = (await db.selectFrom("actor_prefs").select(["key", "value"]).where("actor_id", "=", actorId).orderBy("key").execute())
    .map((r) => ({ key: r.key, value: r.value }));
  const moduleSettings = (await db.selectFrom("actor_module_settings").select(["tag_id", "settings"]).where("actor_id", "=", actorId).execute())
    .map((r) => ({ tag_id: r.tag_id, settings: r.settings }));
  const stickers = (await db.selectFrom("stickers")
    .select(["id", "name", "set_name", "content", "source", "origin", "author", "licence", "favourite", "deleted_at", "created_at"])
    .where("workspace_id", "=", workspaceId).where("actor_id", "=", actorId).orderBy("created_at").orderBy("id").execute())
    .map((r) => ({ ...r, deleted_at: r.deleted_at ? iso(r.deleted_at as Date) : null, created_at: iso(r.created_at as Date), files: [] as Array<{ hash: string; filename: string }> }));
  for (const sticker of stickers) {
    for (const image of decodeSticker(sticker.content)?.images ?? []) {
      const filename = await stickerImageFile(workspaceId, actorId, image.hash, image.type);
      if (filename && !sticker.files.some((f) => f.hash === image.hash)) sticker.files.push({ hash: image.hash, filename });
    }
  }

  const functionRefs = (await db.selectFrom("function_refs").select(["holder_node_id", "holder_space_id", "function_id", "config"])
    .where("workspace_id", "=", workspaceId).where("instance", "=", "").where("function_id", "not in", CARRIED_BY_THE_NOTE)
    .orderBy("created_at").orderBy("id").execute())
    .flatMap((r) => ((r.holder_node_id && inBackup.has(r.holder_node_id)) || (r.holder_space_id && spaceIds.includes(r.holder_space_id))
      ? [{ holder_node_id: r.holder_node_id, holder_space_id: r.holder_space_id, function_id: r.function_id, config: r.config as Record<string, unknown> }] : []));

  let modules: BackupExtras["modules"] = null;
  let site: BackupExtras["site"] = null;
  if (owner) {
    const row = await db.selectFrom("workspaces").select(["modules", "modules_off", "modules_confirmed"]).where("id", "=", workspaceId).executeTakeFirst();
    if (row) modules = { modules: strings(row.modules), modules_off: strings(row.modules_off) ?? [], modules_confirmed: strings(row.modules_confirmed) };
    const snap = await db.selectFrom("publish_snapshots").select(["title", "home_node_id", "payload", "artifact_ref", "created_at"])
      .where("workspace_id", "=", workspaceId).orderBy("created_at", "desc").orderBy("id", "desc").limit(1).executeTakeFirst();
    if (snap) site = { title: snap.title, home_node_id: snap.home_node_id, payload: snap.payload, artifact_ref: snap.artifact_ref, created_at: iso(snap.created_at as Date) };
  }
  return { version: EXTRAS_VERSION, review, blockReview, focus, rss, prefs, moduleSettings, stickers, functionRefs, modules, site };
}

const rowsOf = <T extends z.ZodType>(shape: T) => z.array(shape).max(200_000).catch([]);
const extrasSchema = z.object({
  version: z.number(),
  review: rowsOf(z.object({ node_id: z.string(), state: z.string(), previous_state: z.string().nullable(), updated_at: z.string() })),
  // a backup made before paragraph cards' progress was carried has none
  blockReview: rowsOf(z.object({ node_id: z.string(), block_ref: z.string(), card: z.boolean(), state: z.string(), previous_state: z.string().nullable(), updated_at: z.string() })).default([]),
  focus: rowsOf(z.object({ task_id: z.string().nullable(), started_at: z.string(), ended_at: z.string().nullable(), note: z.string().max(500) })),
  rss: rowsOf(z.object({
    id: z.string(), space_id: z.string(), title: z.string(), url: z.string(), fetch_interval_minutes: z.number().int().min(1), embed: z.boolean(), always_fulltext: z.boolean(),
    auto_dismiss_days: z.number().int().min(1).nullable(), auto_tag_id: z.string().nullable(), default_tag_ids: z.array(z.string()).nullable(), default_parent_id: z.string().nullable(),
  })),
  prefs: rowsOf(z.object({ key: z.string(), value: z.unknown() })),
  moduleSettings: rowsOf(z.object({ tag_id: z.string(), settings: z.unknown() })),
  // a backup made before stickers has none
  stickers: rowsOf(z.object({
    id: z.string().uuid(), name: z.string(), set_name: z.string(), content: z.unknown(), source: z.string(), origin: z.unknown(), author: z.string(), licence: z.string(),
    favourite: z.boolean(), deleted_at: z.string().nullable(), created_at: z.string(),
    files: z.array(z.object({ hash: z.string(), filename: z.string() })).max(STICKER_LIMITS.images * 4).catch([]),
  })).default([]),
  functionRefs: rowsOf(z.object({
    holder_node_id: z.string().nullable(), holder_space_id: z.string().nullable(), function_id: z.string().min(1).max(64),
    config: z.record(z.string(), z.unknown()).catch({}),
  })),
  modules: z.object({ modules: z.array(z.string()).nullable(), modules_off: z.array(z.string()), modules_confirmed: z.array(z.string()).nullable() }).nullable().catch(null),
  site: z.object({ title: z.string(), home_node_id: z.string().nullable(), payload: z.unknown(), artifact_ref: z.string().nullable(), created_at: z.string() }).nullable().catch(null),
});

/** A further file of stickers (backupSidecars.ts) as an upload gave it, or null when it is not one. */
export function parseStickers(raw: unknown): BackupExtras["stickers"] | null {
  const parsed = z.object({ stickers: extrasSchema.shape.stickers }).safeParse(raw);
  return parsed.success ? parsed.data.stickers as BackupExtras["stickers"] : null;
}

/** The file as an upload gave it, or null when it is not an extras file. A row
 *  of a shape this code does not know is dropped, not the whole file. */
export function parseExtras(raw: unknown): BackupExtras | null {
  const parsed = extrasSchema.safeParse(raw);
  return parsed.success ? parsed.data as BackupExtras : null;
}

export type ExtrasImport = { review: number; focus: number; rss: number; prefs: number; moduleSettings: number; stickers: number; modules: boolean; site: boolean; /** Functions of tags or spaces that did not come across. */ functionsLeftOut: number;
  /** Pictures of stickers that did not come across: the backup has no file for one, or the file stored here is not the one the sticker names (another hash). */
  stickerPicturesLeftOut: number };

/** Write the functions a backup's tags (and, in a move, spaces) provided. `ids` maps a backup tag id to its id here, `spaces`
 *  a backup space id to the new one; `only` limits it to holders the restore just made (an ordinary restore never touches a
 *  tag that was already here). A function whose settings name the tag they come from (`source_tag_id`) follows that tag to
 *  its new id, or, when it was not restored, becomes the holder's own. A row whose holder did not come across is counted in
 *  `left_out`, so the restore can say so instead of dropping it. */
export async function importFunctionRefs(
  workspaceId: string, by: ActorCtx, refs: BackupExtras["functionRefs"], ids: Map<string, string>, spaces: Map<string, string>, only: ReadonlySet<string> | null,
): Promise<{ written: number; left_out: number }> {
  const result = { written: 0, left_out: 0 };
  for (const r of refs) {
    if (only && !(r.holder_node_id && only.has(r.holder_node_id))) continue;
    const holderNode = r.holder_node_id ? ids.get(r.holder_node_id) ?? null : null;
    const holderSpace = r.holder_space_id ? spaces.get(r.holder_space_id) ?? null : null;
    if ((holderNode === null) === (holderSpace === null)) { result.left_out++; continue; } // exactly one holder, and it came across
    // The tag a function takes its settings from is one of the restored ones, else the function has its own.
    const { source_tag_id: source, ...rest } = r.config;
    const sourceHere = typeof source === "string" ? ids.get(source) ?? null : null;
    const config = sourceHere ? { ...rest, source_tag_id: sourceHere } : rest;
    // A reference the restore already made for this holder (a tag's own module function) is kept as it is.
    await db.insertInto("function_refs").values({
      workspace_id: workspaceId, function_id: r.function_id, holder_node_id: holderNode, holder_space_id: holderSpace,
      config: JSON.stringify(config), created_by: carriedActorId(by),
    }).onConflict((c) => c.doNothing()).execute();
    result.written++;
  }
  return result;
}

/** The id each of the backup's subscriptions has in the new workspace: its own when no subscription here holds it, else a new one
 *  (on the server it came from it is always held, by the subscription that was left behind). Only subscriptions whose space came
 *  across are listed. Decided before the notes are written, because a note saved from a feed names it in `_rss_source`. */
export async function planRssIds(extras: BackupExtras, spaces: ReadonlyMap<string, string>): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const r of extras.rss) {
    if (!spaces.has(r.space_id)) continue;
    const taken = await db.selectFrom("rss_subscriptions").select("id").where("id", "=", r.id).executeTakeFirst();
    ids.set(r.id, taken ? randomUUID() : r.id);
  }
  return ids;
}

/** Write `extras` into the workspace of `by` (a move into a new workspace,
 *  inside the restore's transaction). `ids` maps a backup note id to its id here,
 *  `spaces` a backup space id to the new one; a row naming one that was not
 *  restored is skipped. `anchorRemap` (`<new note id>:<backup block id>`) names the
 *  blocks that have another id here than in the backup. */
export async function importExtras(
  workspaceId: string, by: ActorCtx, extras: BackupExtras, ids: Map<string, string>, spaces: Map<string, string>, owner: boolean,
  rssIds: ReadonlyMap<string, string>, anchorRemap: ReadonlyMap<string, string>,
  attachment?: (filename: string) => Promise<{ stream: Readable; size: number } | null>,
  stickerRuns: AsyncIterable<BackupExtras["stickers"]> | Iterable<BackupExtras["stickers"]> = [extras.stickers],
): Promise<ExtrasImport> {
  // `actorId` keys the restorer's own personal rows (whose they are); a carried "who did this" column records carriedActorId(by) (spine/authority.ts).
  const actorId = by.id;
  const done: ExtrasImport = { review: 0, focus: 0, rss: 0, prefs: 0, moduleSettings: 0, stickers: 0, modules: false, site: false, functionsLeftOut: 0, stickerPicturesLeftOut: 0 };
  const mapped = (id: string | null) => (id ? ids.get(id) ?? null : null);

  // Cards are notes or paragraphs. A restored note's text has made its blocks by now; a paragraph's progress goes on the block with the same id.
  const cards = [...extras.review.map((r) => ({ ...r, block_ref: null, card: false })), ...extras.blockReview];
  for (const r of cards) {
    const noteId = mapped(r.node_id);
    if (!noteId || !Number.isFinite(Date.parse(r.updated_at))) continue;
    const cardId = r.block_ref === null ? noteId : await blockIdOfRef(noteId, anchorRemap.get(`${noteId}:${r.block_ref}`) ?? r.block_ref);
    if (!cardId) continue;
    const column = r.block_ref === null ? "node_id" : "block_id";
    // the row's id comes from the card and the person (migration 236 review_state_id): the same row on every node that makes it
    await db.insertInto("review_states").values({ id: sql<string>`review_state_id(${cardId}::uuid, ${actorId})`, workspace_id: workspaceId, [column]: cardId, actor_id: actorId, state: r.state, previous_state: r.previous_state, updated_at: r.updated_at })
      .onConflict((c) => c.columns([column, "actor_id"]).doUpdateSet({ state: r.state, previous_state: r.previous_state, updated_at: r.updated_at })).execute();
    // A card made by the word in its text is one already; one that held its reference some other way gets it back.
    if (r.card) await reviewSeam()?.markCards({ workspaceId, holders: [{ kind: "block", id: cardId }], actor: by, via: "restore" });
    done.review++;
  }
  for (const r of extras.focus) {
    if (!Number.isFinite(Date.parse(r.started_at)) || (r.ended_at && (!Number.isFinite(Date.parse(r.ended_at)) || Date.parse(r.ended_at) < Date.parse(r.started_at)))) continue;
    await db.insertInto("focus_sessions").values({ id: randomUUID(), workspace_id: workspaceId, actor_id: actorId, task_id: mapped(r.task_id), started_at: r.started_at, ended_at: r.ended_at, note: r.note }).execute();
    done.focus++;
  }
  for (const r of extras.rss) {
    const spaceId = spaces.get(r.space_id);
    const subscriptionId = rssIds.get(r.id);
    if (!spaceId || !subscriptionId) continue;
    // The id was decided with the notes (planRssIds): the notes saved from this feed name it.
    await db.insertInto("rss_subscriptions").values({
      id: subscriptionId, workspace_id: workspaceId, space_id: spaceId, title: r.title, url: r.url, created_by_actor_id: carriedActorId(by),
      fetch_interval_minutes: r.fetch_interval_minutes, embed: r.embed, always_fulltext: r.always_fulltext, auto_dismiss_days: r.auto_dismiss_days,
      auto_tag_id: mapped(r.auto_tag_id), default_tag_ids: r.default_tag_ids ? r.default_tag_ids.map((t) => mapped(t)).filter((t): t is string => !!t) : null,
      default_parent_id: mapped(r.default_parent_id),
    }).execute();
    done.rss++;
  }
  for (const r of extras.prefs) {
    if (!isPrefKey(r.key)) continue;
    const checked = parsePref(r.key, r.value);
    if (!checked.ok) continue;
    const value = JSON.stringify(checked.value);
    await db.insertInto("actor_prefs").values({ actor_id: actorId, workspace_id: workspaceId, key: r.key, value, edited_at: new Date().toISOString() })
      .onConflict((c) => c.columns(["actor_id", "key"]).doUpdateSet({ value, updated_at: new Date().toISOString(), edited_at: new Date().toISOString() })).execute();
    done.prefs++;
  }
  for (const r of extras.moduleSettings) {
    const tagId = mapped(r.tag_id);
    if (!tagId || !r.settings || typeof r.settings !== "object") continue;
    const settings = JSON.stringify(r.settings);
    await db.insertInto("actor_module_settings").values({ actor_id: actorId, tag_id: tagId, settings })
      .onConflict((c) => c.columns(["actor_id", "tag_id"]).doUpdateSet({ settings, updated_at: new Date().toISOString() })).execute();
    done.moduleSettings++;
  }
  // a run at a time, so that stickers from several files are never all held
  for await (const run of stickerRuns) {
    const stickers = await restoreBackupStickers(workspaceId, by, run, attachment);
    done.stickers += stickers.written;
    done.stickerPicturesLeftOut += stickers.picturesLeftOut;
  }
  done.functionsLeftOut = (await importFunctionRefs(workspaceId, by, extras.functionRefs, ids, spaces, null)).left_out;
  if (owner && extras.modules) {
    await db.updateTable("workspaces").set({
      modules: extras.modules.modules ? JSON.stringify(extras.modules.modules) : null,
      modules_off: JSON.stringify(extras.modules.modules_off),
      modules_confirmed: extras.modules.modules_confirmed ? JSON.stringify(extras.modules.modules_confirmed) : null,
    }).where("id", "=", workspaceId).execute();
    done.modules = true;
  }
  if (owner && extras.site) {
    const cursor = (await db.selectFrom("domain_events").select(db.fn.max("id").as("last")).where("workspace_id", "=", workspaceId).executeTakeFirst())?.last ?? 0;
    await db.insertInto("publish_snapshots").values({
      workspace_id: workspaceId, title: extras.site.title, home_node_id: mapped(extras.site.home_node_id), event_cursor: String(cursor),
      payload: JSON.stringify(extras.site.payload ?? {}), artifact_ref: extras.site.artifact_ref, created_at: extras.site.created_at,
    }).execute();
    done.site = true;
  }
  return done;
}
