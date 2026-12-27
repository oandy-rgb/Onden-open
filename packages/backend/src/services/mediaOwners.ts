// Which note owns an uploaded file (migrations 095, 107 and 344). The first note
// saved with a reference to `/api/media/<file>` claims it, and canReadMedia
// (mediaAccess.ts) asks the owner: a reference added later from another note
// never takes the file over, so pasting a URL one has seen elsewhere grants
// nothing.
//
// "Saved with a reference" is every place a note can hold one, and each write
// claims with the same function: its title or body (nodeCommits
// nodeContentCommitted), an attribute value (nodeCommits nodeAttributeCommitted;
// the site config's raw writes in siteConfig.ts) and its presentation
// (nodeUpdate.ts, siteConfig.ts setChromeBlocks, the undo of either). Before
// D56 only title and body claimed, so a cover uploaded into a media field of a
// private note stayed unclaimed until someone pasted its URL into a note of
// their own, whose save then claimed it for that note's whole space.
//
// A claim is a fact that never changes (media_claims, append-only: proposal
// attachment-replication-2026-12-13 §2.3). Who owns the file NOW is the
// latest claim whose note is still here (mediaOwner below), and nobody once
// the file is released. When the owning
// note is deleted for good, the purge appends a claim for the oldest note of
// the SAME SPACE that still references the file (purgedContent.ts
// forgetUnreferencedMedia), so its readers keep reading it. With no such note
// the file is released: its uploader's alone, and no later save claims it.

import { mediaRefs, mediaUrl } from "@onden/markdown";
import { sql, type RawBuilder } from "kysely";
import { q } from "../db.js";
import { db } from "../dbKysely.js";
import { anotherWorkspacesFile, generatedMedia } from "./mediaCatalog.js";
import { isGeneratedMedia } from "./mediaStore.js";
import { bodyOrShownContainsSql } from "./shownBody.js";

/** Claim the uploads that `text` references and no note here owns, for note
 *  `nodeId` (no claim yet, or the latest claim's note was deleted for good and
 *  no note referenced the file then: fileOwnedNowSql). Call inside the transaction that saved the text (the note's
 *  title and body, an attribute value, or presentationText of its
 *  presentation). An imported file is not claimed: its oldest referencing
 *  note decides (mediaAccess.ts).
 *
 *  Two kinds of file have no owner and must stay that way: one a permanent
 *  delete released (media_files.released_at: services/purgedContent.ts), and
 *  a file the server drew itself (not catalogued at all). Naming their address
 *  in a note, whatever the note's space, whatever the event (a save, a copy,
 *  an undo, a restored version), gives that note and its readers nothing. */
export async function claimUploadedMedia(workspaceId: string, nodeId: string, text: string): Promise<void> {
  const files = mediaRefs(text);
  if (files.length === 0) return;
  await db.insertInto("media_claims").columns(["workspace_id", "filename", "node_id"])
    .expression(db.selectFrom("media_files as f").select(["f.workspace_id", "f.filename", sql<string>`${nodeId}::uuid`.as("node_id")])
      .where("f.workspace_id", "=", workspaceId).where("f.filename", "in", files).where("f.origin", "in", ["upload", "restore"]).where("f.released_at", "is", null)
      .where(({ not }) => not(fileOwnedNowSql("f"))))
    .onConflict((c) => c.doNothing()).execute();
}

/** The strings in a stored presentation (any JSON), one per line, for
 *  claimUploadedMedia. Each string is read on its own: in the serialised JSON
 *  an escaped `\n` right before a URL would hide it from the reference
 *  grammar. */
export function presentationText(presentation: unknown): string {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(presentation);
  return out.join("\n");
}

/** The owner rule of an uploaded file: who uploaded it and the note that owns
 *  it now (null when none does); null for a file that is not an upload (an
 *  imported file, or one from before 090). A generated page belongs to its
 *  note. Otherwise the owner is the latest claim whose note is still here
 *  (live or in the trash); none, so its uploader alone may read it, when no
 *  note has claimed it, every claiming note is gone for good, or a purge
 *  released it (see the header: the purge claims it for the oldest note of the
 *  same space referencing it, and releases it when there is none). */
export async function mediaUpload(workspaceId: string, filename: string): Promise<{ nodeId: string | null; uploader: string } | null> {
  const generated = await generatedMedia(workspaceId, filename);
  if (generated) return generated;
  const file = await db.selectFrom("media_files").select(["uploader_actor_id", "released_at"])
    .where("workspace_id", "=", workspaceId).where("filename", "=", filename).where("origin", "in", ["upload", "restore"])
    .executeTakeFirst();
  if (!file) return null;
  // A released file stays nobody's even when a note with a claiming id comes back (a backup restore, or a create that
  // names the old id): the release is what the purge decided, and only a new claim could undo it — none is allowed.
  const nodeId = file.released_at === null ? await mediaOwner(workspaceId, filename) : null;
  return { nodeId, uploader: file.uploader_actor_id };
}

/** The note that owns the upload `filename` now (mediaUpload), or null: the note of the LATEST claim, when it is still
 *  here (fileOwnedNowSql). A claim is only added while no note owns the file (claimUploadedMedia; the purge's hand-over),
 *  so the latest one is the owner, and when its note is gone for good nobody is. The earliest would let a note deleted for good, then brought back with its old id, take the file back from
 *  the note the purge handed it to — and move it to whatever space the returning note lands in. */
async function mediaOwner(workspaceId: string, filename: string): Promise<string | null> {
  const claim = await db.selectFrom("media_claims as c").leftJoin("content_nodes as n", "n.id", "c.node_id")
    .select(["c.node_id", "n.id as here"])
    .where("c.workspace_id", "=", workspaceId).where("c.filename", "=", filename).orderBy("c.claim_order", "desc").limit(1)
    .executeTakeFirst();
  return claim?.here ? claim.node_id : null;
}

/** SQL true when the file of the `media_files` row aliased `file` has an owner now: its LATEST claim's note is still here
 *  (live or in the trash). The one definition mediaOwner, claimUploadedMedia and the purge's hand-over and release
 *  (purgedContent.ts forgetUnreferencedMedia) all use. Not "any claim whose note is here": an older claim of a note deleted
 *  for good and brought back with its id (a backup restore, a create that names the id) would count again once the note the
 *  file was handed to is deleted for good too — the purge would then neither hand the file on nor release it, and the note
 *  that came back, in whatever space, would own it. */
export function fileOwnedNowSql(file: string): RawBuilder<boolean> {
  const ws = sql.ref(`${file}.workspace_id`);
  const name = sql.ref(`${file}.filename`);
  return sql<boolean>`EXISTS (SELECT 1 FROM content_nodes owner_now WHERE owner_now.id = (
    SELECT latest.node_id FROM media_claims latest WHERE latest.workspace_id = ${ws} AND latest.filename = ${name}
     ORDER BY latest.claim_order DESC LIMIT 1))`;
}

/** Whether a file with this upload record (mediaUpload) is a drawn one that lost its record. A drawn file always
 *  gets one, and its removal keeps a mark until the bytes are gone (media.ts removeMediaFiles), so a drawn file
 *  without a record is one an older version forgot and could not delete: it stays nobody's, or "never uploaded" would
 *  give it to whoever names its address. */
export const drawnFileBeingRemoved = (filename: string, upload: unknown): boolean => !upload && isGeneratedMedia(filename);

/** Every note that references `filename` — body, attribute or page design —
 *  live or trashed, oldest first (the oldest decides who may read an
 *  unclaimed file: services/mediaAccess.ts). */
export async function mediaReferences(workspaceId: string, filename: string): Promise<Array<{ id: string; deleted: boolean }>> {
  const refs = await q<{ id: string; deleted: boolean }>(
    `WITH refs AS (
       SELECT id FROM content_nodes
        WHERE workspace_id = $1
          AND markdown IS NOT NULL
          AND strpos(lower(markdown), lower($2)) > 0
       UNION
       SELECT n.id FROM node_attributes na
         JOIN content_nodes n ON n.id = na.node_id
        WHERE na.workspace_id = $1
          AND strpos(lower(na.value), lower($2)) > 0
       UNION
       SELECT id FROM content_nodes
        WHERE workspace_id = $1
          AND presentation IS NOT NULL
          AND strpos(lower(presentation::text), lower($2)) > 0
     )
     SELECT n.id, n.deleted_at IS NOT NULL AS deleted
       FROM refs JOIN content_nodes n ON n.id = refs.id
      ORDER BY n.created_at, n.id`,
    [workspaceId, mediaUrl(filename)],
  );
  return refs.rows;
}

/** The notes a site visitor's access to `filename` depends on, by the rule
 *  canReadMedia applies (services/mediaAccess.ts): an upload's claimed owner;
 *  none for an upload no note claimed (its uploader's alone), a drawn file being removed, or a file of another
 *  workspace only (mediaCatalog.anotherWorkspacesFile); for a file with
 *  no upload record (imported, or from before 090), every live note that
 *  references it ([] when none does). */
export async function anonymousMediaOwners(workspaceId: string, filename: string): Promise<string[]> {
  const upload = await mediaUpload(workspaceId, filename);
  if (upload) return upload.nodeId ? [upload.nodeId] : [];
  if (drawnFileBeingRemoved(filename, upload)) return [];
  if (await anotherWorkspacesFile(workspaceId, filename)) return [];
  return (await mediaReferences(workspaceId, filename)).filter((r) => !r.deleted).map((r) => r.id);
}

/** The space of the note that decides who reads `filename` (canReadMedia):
 *  an upload's claimed note, else the oldest note referencing the file, live
 *  or trashed. undefined when no note owns it yet. An import reuses an
 *  earlier copy only when this is the space its notes land in (D107). */
export async function mediaOwnerSpace(workspaceId: string, filename: string): Promise<string | null | undefined> {
  const upload = await mediaUpload(workspaceId, filename);
  const ownerId = upload ? upload.nodeId : (await mediaReferences(workspaceId, filename))[0]?.id;
  if (!ownerId) return undefined;
  const r = await q<{ space_id: string | null }>(
    `SELECT space_id::text FROM content_nodes WHERE workspace_id = $1 AND id = $2`, [workspaceId, ownerId]);
  return r.rows[0]?.space_id ?? null;
}

/** SQL true when a field value of a note in `workspaceId` other than `exceptNotes` has `needle` (lower-cased): a cover image, a media
 *  field, a PDF's pages (services/contentReferences.ts asks this for a media file's address). */
export function fieldContainsSql(workspaceId: string, needle: RawBuilder<string>, exceptNotes: string[]): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (SELECT 1 FROM node_attributes a
    WHERE a.workspace_id = ${workspaceId} AND a.node_id <> ALL(${exceptNotes}::uuid[]) AND strpos(lower(coalesce(a.value, '')), ${needle}) > 0)`;
}

/** SQL true when a note of `workspaceId` other than `exceptNotes` has `needle` (lower-cased) in its text, its title or its page design
 *  (services/contentReferences.ts asks this for a media file's address): the body is what the note shows now, and what each head says. */
export function noteTextContainsSql(workspaceId: string, needle: RawBuilder<string>, exceptNotes: string[]): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (SELECT 1 FROM content_nodes n
    WHERE n.workspace_id = ${workspaceId} AND n.id <> ALL(${exceptNotes}::uuid[])
      AND (${bodyOrShownContainsSql(needle)}
           OR strpos(lower(n.title), ${needle}) > 0
           OR strpos(lower(coalesce(n.presentation::text, '')), ${needle}) > 0))`;
}

const MEDIA_MARK = "%/api/media/%";

/** Every media name the bodies, page designs and attributes of `workspaceId` refer to, live or trashed, with the number of
 *  notes it has now. Only rows that carry the address prefix leave the database (a note's handwriting is megabytes of JSON
 *  that never does). One full pass over the workspace: services/workspaceMedia.ts keeps its answer and asks again only
 *  when the workspace changed. */
export async function scanMediaNames(workspaceId: string): Promise<string[]> {
  const found = new Set<string>();
  const nodes = await db.selectFrom("content_nodes").select(["markdown", sql<string | null>`presentation::text`.as("presentation")])
    .where("workspace_id", "=", workspaceId)
    .where((eb) => eb.or([eb("markdown", "like", MEDIA_MARK), eb(sql`presentation::text`, "like", MEDIA_MARK)])).execute();
  for (const row of nodes) for (const text of [row.markdown, row.presentation]) if (text) for (const name of mediaRefs(text)) found.add(name);
  const attributes = await db.selectFrom("node_attributes").select("value")
    .where("workspace_id", "=", workspaceId).where("value", "like", MEDIA_MARK).execute();
  for (const row of attributes) for (const name of mediaRefs(row.value)) found.add(name);
  return [...found];
}

/** How many notes (live or trashed) `workspaceId` has: a snapshot import adds notes without an event, so the count joins
 *  the event head in the key of services/workspaceMedia.ts's kept answer. */
export async function countNotes(workspaceId: string): Promise<string> {
  const row = await db.selectFrom("content_nodes").select(sql<string>`count(*)::text`.as("n")).where("workspace_id", "=", workspaceId).executeTakeFirst();
  return row?.n ?? "0";
}
