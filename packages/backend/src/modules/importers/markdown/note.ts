import { basename } from "node:path";
import { q } from "../../../db.js";
import { db } from "../../../dbKysely.js";
import { syncFrontmatterAttributes } from "../../../services/nodes.js";
import { canResolveOrCreateTagPath, resolveOrCreateTagPath } from "../../../services/tagHierarchy.js";
import { attachTagInTx } from "../../../services/tagMembershipWrites.js";
import { assertAuthority, AuthorityError } from "../../../spine/authority.js";
import { ScopeError } from "../../../spine/toolScope.js";
import { withEventTransaction } from "../../../spine/eventTransaction.js";
import { canReadNode } from "../../../services/readPolicy.js";
import { hasPlaceAt, setImportedPlace, takePlaceEntries, withFrontmatter, type ImportedPlace } from "../shared/place.js";
import { findImportedNotes, importedStateHashes, stampImportedNote, stampKeptOffApplied, keptOffAppliedFor, linksConvertedFor, isAsImported, importSourceMeta } from "../shared/identity.js";
import { KEPT_OFF_SITE, PUBLISHED_KEY } from "../../../services/systemAttributes.js";
import { setNodeAttribute } from "../../../services/attributeWrites.js";
import { PAGE_TEXT_ATTRIBUTE, decodePageText, emptyPageText, encodePageText } from "@onden/markdown/page-text";
import { PAGE_IMAGES_ATTRIBUTE, decodePageImages, emptyPageImages, encodePageImages } from "@onden/markdown/page-images";
import type { ActorCtx } from "../../../types.js";
import { canPlaceUnder } from "../../../services/nodePlacement.js";
import { exportedLinkReader } from "../../../services/vaultPath.js";
import { updateNode, NodeUpdateError } from "../../../services/nodeUpdate.js";
import { createNote, NoteCreateError } from "../../../services/noteCreate.js";
import { clampNoteTitle, HANDWRITING_LAYOUT, fieldList, fieldValue, noteSizeProblem, normalizeText, readFrontmatter, writeFrontmatter, type FrontmatterEntry, isUuid, keepsOffSite, PUBLISH_OFF_FALLBACK_KEY, stripLegacyIds } from "@onden/markdown";
import { createNoteView } from "../../../services/noteViews.js";
import { viewRecordsOf } from "../../../services/functionRefs.js";
import { viewCreateSchema } from "../../../services/tagViews.js";
import { drawingAsPagedNote, NOTE_INK_ATTR } from "@onden/markdown/ink";
import { NOTE_PAGES_ATTR } from "@onden/markdown/contract";
import type { AdoptAnchor } from "../../../services/blockAnchors/index.js";
import type { ImportSource } from "@onden/contract";

/** An Excalidraw drawing converted in the browser: the note's title, its
 *  handwriting page (an encoded ink_data value), and the page's text boxes
 *  (page_text) and pictures (page_images; their `src` already the stored
 *  media address) — "" when the drawing has none. Converted at import only —
 *  the original file is not kept. `tabName`: what the note's 「手寫」 tab is
 *  called (the importing person's language). The note is made with that one
 *  page (@onden/markdown drawingAsPagedNote); only a note imported before,
 *  still in the older shape, is updated in that shape. */
export type ImportedDrawing = { title: string; inkData: string; pageText: string; pageImages: string; tabName?: string };

const PAGED_KEYS = [NOTE_PAGES_ATTR, NOTE_INK_ATTR];

/** The attributes a drawing sets on a note of this shape, with the value each takes, and the tabs a paged note is made
 *  with. `older`: the note already holds the drawing as `ink_data` (or it cannot be read as a page), and stays that way. */
function drawingShape(drawing: ImportedDrawing, markdown: string, older: boolean) {
  const paged = older ? null : drawingAsPagedNote({ inkData: drawing.inkData, pageText: drawing.pageText, pageImages: drawing.pageImages, tabName: drawing.tabName ?? "Handwriting", showContent: markdown.trim() !== "" });
  const value = (key: string, fallback: string) => (paged ? paged.attributes.find((a) => a.key === key)?.value ?? "" : fallback);
  return {
    tabs: paged?.tabs ?? [],
    attributes: [
      ...(paged ? PAGED_KEYS.map((key) => ({ key, value: value(key, ""), empty: () => false })) : [{ key: "ink_data", value: drawing.inkData, empty: () => false }]),
      { key: PAGE_TEXT_ATTRIBUTE, value: value(PAGE_TEXT_ATTRIBUTE, drawing.pageText), empty: (stored: string) => Object.values(decodePageText(stored).pages).every((page) => page.boxes.length === 0) },
      { key: PAGE_IMAGES_ATTRIBUTE, value: value(PAGE_IMAGES_ATTRIBUTE, drawing.pageImages), empty: (stored: string) => Object.values(decodePageImages(stored).pages).every((page) => page.images.length === 0) },
    ],
  };
}
type DrawingShape = ReturnType<typeof drawingShape>;

async function currentDrawingValues(workspaceId: string, nodeId: string): Promise<Map<string, string>> {
  const rows = await q<{ key: string; value: string }>(
    `SELECT key, value FROM node_attributes WHERE workspace_id=$1 AND node_id=$2 AND key = ANY($3)`,
    [workspaceId, nodeId, ["ink_data", ...PAGED_KEYS, PAGE_TEXT_ATTRIBUTE, PAGE_IMAGES_ATTRIBUTE]]);
  return new Map(rows.rows.map((row) => [row.key, row.value]));
}

/** Whether the note already is the drawing: every attribute the drawing sets holds its value (a drawing with no text or pictures: none stored). */
function drawingMatches(stored: Map<string, string>, shape: DrawingShape): boolean {
  return shape.attributes.every(({ key, value, empty }) => {
    const current = stored.get(key);
    return value === "" ? current === undefined || empty(current) : current === value;
  });
}

/** Write the drawing's attributes. On an existing note a layer the new drawing no longer has is emptied, not left behind. */
async function setDrawingAttributes(options: { workspaceId: string; actor: ActorCtx; nodeId: string; shape: DrawingShape; eventId: string; existing: boolean }): Promise<void> {
  const { workspaceId, actor, nodeId, shape, eventId, existing } = options;
  const stored = existing ? await currentDrawingValues(workspaceId, nodeId) : new Map<string, string>();
  for (const { key, value, empty } of shape.attributes) {
    const current = stored.get(key);
    if (value === "" && (current === undefined || empty(current))) continue;
    const written = value === "" ? (key === PAGE_TEXT_ATTRIBUTE ? encodePageText(emptyPageText()) : encodePageImages(emptyPageImages())) : value;
    await setNodeAttribute({ workspaceId, actor, nodeId, attribute: { key, value: written }, triggeredBy: eventId });
  }
}

async function hasPublishedFlag(nodeId: string): Promise<boolean> {
  return !!(await db.selectFrom("node_attributes").select("key").where("node_id", "=", nodeId).where("key", "=", PUBLISHED_KEY).executeTakeFirst());
}

/** too_large: the body is over the note cap (services/noteSize.ts).
 *  invalid_text: the text holds U+0000 or a lone surrogate, which cannot be stored. */
export type ImportConflictReason = "local_changes" | "history_incomplete" | "ambiguous" | "unavailable" | "too_large" | "invalid_text" | "site_mark";
/** `nodeId`: the note the file now is (created, updated or already equal).
 *  titleTruncated: the title (frontmatter or file name) was cut to the cap. */
export type NoteImportResult = { status: "imported" | "updated" | "unchanged"; nodeId: string; titleTruncated?: boolean; tagsSkipped?: string[] } | { status: "refused"; reason: ImportConflictReason };

/** Import one Markdown file from an explicitly selected source. A changed file
 * updates only a unique, readable/writable target whose current state still
 * equals its last committed import baseline. Refusals commit no changes; unknown
 * failures throw after rollback. Callers neither find nodes nor build events.
 * Example: importMarkdownNote({ actor, workspaceId, source, file: { path, content }, parentId, reuse: true }). */
export async function importMarkdownNote(options: {
  actor: ActorCtx; workspaceId: string; source: ImportSource;
  file: { path: string; content: string; drawing?: ImportedDrawing; bom?: boolean }; parentId: string | null; reuse: boolean;
  /** exportedLinks of the files sent together; left out, an export's links stay as written in the file. */
  readLinks?: (markdown: string) => string;
}): Promise<NoteImportResult> {
  const { actor, workspaceId, source, file, parentId, reuse } = options;
  const { drawing } = file;
  // `keptOff`: `publish: false` (what the export writes for a note kept off the site) is that note's own 「不發布」 again.
  const { title: fmTitle, tags, markdown: asWritten, keptOff, place } = importedNoteContent(file.content, options.readLinks);
  // A vault's own `^id` marks (Obsidian block ids) are not kept in the text: each becomes an anchor of the same id
  // (stripLegacyIds). What is stored — and compared with the next import of the same file — is the text without them;
  // a body that cannot be shown to read the same without its marks keeps them as written.
  const converted = stripLegacyIds(asWritten);
  const bodyMarkdown = "refused" in converted ? asWritten : converted.markdown;
  const adoptAnchors: AdoptAnchor[] = "refused" in converted ? [] : converted.anchors.filter((a) => !a.repeat)
    .map((a) => ({ anchorId: a.id, text: bodyMarkdown.slice(a.from, a.to), at: a.from, kind: "new" as const }));
  // In NFC (D58): a macOS zip names its files decomposed, and the title must
  // match a [[link]] typed anywhere else (createNote normalises a new note's
  // title too; an update writes this one directly).
  const fullTitle = normalizeText(drawing?.title ?? fmTitle ?? basename(file.path).replace(/\.md$/i, ""));
  // A body is never cut; a derived title is (services/noteSize.ts).
  const sizeProblem = noteSizeProblem({ markdown: bodyMarkdown, title: fullTitle });
  if (sizeProblem === "too_large") return { status: "refused", reason: "too_large" };
  if (sizeProblem === "contains_nul" || sizeProblem === "invalid_text") return { status: "refused", reason: "invalid_text" };
  const title = clampNoteTitle(fullTitle);
  const truncated = title !== fullTitle ? { titleTruncated: true } : {};
  try {
    return await withEventTransaction(workspaceId, async () => {
      await assertAuthority(actor, { kind: "any_space_write" });
      if (parentId && !(await canPlaceUnder(actor, workspaceId, parentId))) {
        throw new AuthorityError("node", "parent is not available in this workspace");
      }
      const matches = reuse ? await findImportedNotes(workspaceId,source,file.path) : [];
      if (matches.length > 1) return { status: "refused", reason: "ambiguous" };
      const existing = matches[0];
      // A name no tag can have stays in the note's own text instead; the rest of the note comes in.
      const unusable = await unusableTags(workspaceId, tags);
      // The note is stored without the list and holds a tag for every name the file writes: it came in when those names
      // could still be used (a tag since renamed), so the file says nothing new.
      const held = !!existing && unusable.length > 0 && existing.markdown === bodyMarkdown
        && (await tagCount(existing.id)) >= new Set(tags.map((t) => t.trim()).filter(Boolean)).size;
      const badTags = held ? [] : unusable;
      const markdown = badTags.length ? withUnimportedTags(bodyMarkdown, badTags) : bodyMarkdown;
      // The list grows the body: the cap holds for what is stored.
      if (badTags.length && noteSizeProblem({ markdown, title: fullTitle }) === "too_large") return { status: "refused", reason: "too_large" };
      const anchors = adoptAnchors.map((a) => ({ ...a, at: a.at! + markdown.length - bodyMarkdown.length }));
      const skippedTags = badTags.length ? { tagsSkipped: badTags } : {};
      if (existing) {
        if (existing.deleted_at || !(await canReadNode(actor,existing.id))) return { status: "refused", reason: "unavailable" };
        const stored = drawing ? await currentDrawingValues(workspaceId, existing.id) : new Map<string, string>();
        // A place the file names and the note lacks is a change too, but only to a note still as imported: one a person
        // has since taken the place off stays as they left it.
        const placeDue = !!place && !(await hasPlaceAt(existing.id, place))
          && (await isAsImported(workspaceId, existing.id));
        if (existing.title === title && existing.markdown === markdown && !placeDue
          && (!drawing || drawingMatches(stored, drawingShape(drawing, markdown, stored.has("ink_data"))))) {
          // A file imported before the mark was read, unchanged since: the note still lacks it (public in a space that
          // publishes). Only a note with no answer yet is marked, and only if this file version was never marked:
          // a 「發布」 the person gave it since stays, and so does a note they put back on the site (mark removed).
          if (keptOff && !(await hasPublishedFlag(existing.id)) && !(await keptOffAppliedFor(existing.id, file.content))) {
            // The baseline moves with the mark only when the note was as imported until now: a no-op re-import must not
            // approve other edits (stampImportedNote), but a note refused later only for lacking the mark would be a trap.
            const asImported = await isAsImported(workspaceId, existing.id);
            await setNodeAttribute({ workspaceId, actor, nodeId: existing.id, attribute: KEPT_OFF_SITE });
            if (asImported) await stampImportedNote(workspaceId, existing.id, source, file.path, file.content, file.bom);
            else await stampKeptOffApplied(workspaceId, existing.id, file.content);
            return { status: "updated", nodeId: existing.id };
          }
          return { status: "unchanged", nodeId: existing.id };
        }
        // The same file as before, its old links since turned into part links, the note untouched since.
        if (existing.title === title && (await linksConvertedFor(existing.id, file.content)) && (await isAsImported(workspaceId, existing.id))) {
          return { status: "unchanged", nodeId: existing.id };
        }
        await assertAuthority(actor, { kind: "node", nodeId: existing.id, op: "write_node" });
        if (!existing.baseline) return { status: "refused", reason: "history_incomplete" };
        const state = await importedStateHashes(workspaceId,existing.id);
        if (!state.accepted.includes(existing.baseline)) return { status: "refused", reason: "local_changes" };
      }
      // Resolve tags only after overwrite checks. These writes join the same
      // transaction, so rejection/storage failure cannot leave imported tags.
      const tagIds = await resolveFrontmatterTagIds(workspaceId,tags.filter((t) => !unusable.includes(t.trim())),actor);
      if (!existing) {
        // services/noteCreate.ts: the creator's space, slug and the create
        // chain; the import's tags and stamp ride the same NODE_CREATED.
        const shape = drawing ? drawingShape(drawing, markdown, false) : null;
        const created = await createNote({
          actor, workspaceId, title, markdown, parentId, adoptAnchors: anchors,
          // A drawing is a handwriting note: its page, and the tab it opens on.
          ...(shape ? { views: shape.tabs.map((tab) => viewCreateSchema.parse(tab)) } : {}),
          event: { uiContext: "import.obsidian", txMeta: importSourceMeta(source) },
          within: async ({ nodeId, eventId }) => { await attachTags(workspaceId, nodeId, tagIds, actor, eventId); },
          // The baseline hashes the note as created, so what the file sets (the handwriting page, 「不發布」) is written
          // first: a re-import of the unchanged file must find the state it recorded.
          afterDerived: async ({ nodeId, eventId, newNote }) => {
            if (shape) await setDrawingAttributes({ workspaceId, actor, nodeId, shape, eventId, existing: false });
            if (place) await setImportedPlace({ workspaceId, actor, nodeId, place, triggeredBy: eventId });
            // the note createNote just made (its proof): the file's 「不發布」 is what the new note takes, written for anyone
            if (keptOff) await setNodeAttribute({ workspaceId, actor, nodeId, attribute: KEPT_OFF_SITE, triggeredBy: eventId, newNote });
            await stampImportedNote(workspaceId, nodeId, source, file.path, keptOff ? file.content : null, file.bom);
          },
        });
        return { status: "imported", nodeId: String(created.node.id), ...truncated, ...skippedTags };
      }
      // The same save as an edit (services/nodeUpdate.ts): slug, inverse
      // history and derived state follow the new title and body; the import's
      // tags, frontmatter and stamp ride the same NODE_UPDATED.
      const id = existing.id;
      await updateNode(workspaceId, id, { markdown, ...(existing.title !== title ? { title } : {}) }, {
        actor, adoptAnchors: anchors,
        event: {
          uiContext: "import.obsidian.update", txMeta: importSourceMeta(source),
          cascadeLabel: "import.obsidian.cascade", backupPrefix: "IMPORT (update)",
        },
        // The stamp hashes the body as the file has it (see the create path).
        within: async ({ eventId }) => {
          await attachTags(workspaceId,id,tagIds,actor,eventId);
          // Frontmatter lands in-tx so the import result already shows it; the
          // shared chain re-derives the rest after commit.
          await syncFrontmatterAttributes(workspaceId,id,markdown,actor,eventId);
          // An earlier import of the same drawing as Markdown becomes the
          // handwriting note (same note: identity is the source path).
          if (drawing) {
            const stored = await currentDrawingValues(workspaceId, id);
            const shape = drawingShape(drawing, markdown, stored.has("ink_data"));
            await setDrawingAttributes({ workspaceId, actor, nodeId: id, shape, eventId, existing: true });
            if (shape.tabs.length > 0 && !(await viewRecordsOf("note", workspaceId, id)).some((view) => view.layout === HANDWRITING_LAYOUT)) {
              for (const tab of shape.tabs) await createNoteView(actor, workspaceId, id, viewCreateSchema.parse(tab));
            }
          }
          if (place) await setImportedPlace({ workspaceId, actor, nodeId: id, place, triggeredBy: eventId });
          // An existing note: its 「不發布」 is a choice of the mark (a person's), not something a new note takes (PR #1856 round 6). A token or
          // a session is refused (publish_mark): this file is answered `site_mark` below and nothing of it is written; the other files go on.
          if (keptOff) await setNodeAttribute({ workspaceId, actor, nodeId: id, attribute: KEPT_OFF_SITE, triggeredBy: eventId });
          await stampImportedNote(workspaceId,id,source,file.path, keptOff ? file.content : null, file.bom);
        },
      });
      return { status: "updated", nodeId: id, ...truncated, ...skippedTags };
    });
  } catch (error) {
    // The file asks to take an existing note off the website, and only a person chooses that: this file is refused and says so, nothing of it is
    // written (the transaction rolls back), the import goes on with the next file.
    if (error instanceof AuthorityError && error.reason === "publish_mark") return { status: "refused", reason: "site_mark" };
    if (error instanceof AuthorityError || error instanceof ScopeError || error instanceof NoteCreateError || error instanceof NodeUpdateError) return { status: "refused", reason: "unavailable" };
    throw error;
  }
}

/** The reader of the export's links among `files` (vaultPath.ts exportedLinkReader): those an Onden export wrote. */
export function exportedLinks(files: ReadonlyArray<{ path: string; content: string }>): (markdown: string) => string {
  return exportedLinkReader(files.flatMap((file) => {
    const entries = readFrontmatter(file.content)?.entries;
    const title = entries && isOndenExport(entries) ? fieldValue(entries, "title") : undefined;
    return title === undefined ? [] : [{ path: file.path, title }];
  }));
}

/** What a Markdown file becomes (@onden/markdown frontmatter.ts, the codec export
 *  writes with): `title` and `tags` turn into the note's title and tags; in an
 *  Onden export, `id`, `slug` and `updated_at` describe the copy and are
 *  dropped (in other notes they are the author's own and stay). Every
 *  other frontmatter line stays in the stored body byte for byte (nested maps,
 *  multi-line strings and empty keys included), where it keeps feeding the
 *  note's attributes. A `location` holding coordinates is the exception: it is
 *  the note's place (shared/place.ts). Export → import → export is stable. */
export function importedNoteContent(content: string, readLinks: (markdown: string) => string = (markdown) => markdown): { title?: string; tags: string[]; markdown: string; keptOff?: boolean; place?: ImportedPlace } {
  const fm = readFrontmatter(content);
  if (!fm) return { tags: [], markdown: content };
  // id, slug and updated_at describe an Onden export (a UUID id and an
  // updated_at timestamp, both written by services/exportZip.ts); in anyone else's note they
  // are the author's own fields and stay, as attributes.
  const fromOnden = isOndenExport(fm.entries);
  const consumed = fromOnden ? ONDEN_EXPORT_KEYS : NOTE_KEYS;
  const { entries: others, place } = takePlaceEntries(fm.entries);
  const kept = others.filter((e) => !e.key || !consumed.has(e.key));
  const removed = kept.length !== fm.entries.length;
  const body = fromOnden ? readLinks(fm.body) : fm.body;
  return {
    title: fieldValue(fm.entries, "title"),
    tags: fieldList(fm.entries, "tags"),
    ...(keepsOffSite(fm.entries) ? { keptOff: true } : {}),
    ...(place ? { place } : {}),
    // Untouched when nothing was consumed; otherwise the kept lines, verbatim.
    markdown: !removed && body === fm.body ? content : withFrontmatter(kept, body),
  };
}

/** title and tags become the note's own; an Onden export's id, slug and
 *  updated_at are dropped too. */
const NOTE_KEYS = new Set(["title", "tags", PUBLISH_OFF_FALLBACK_KEY]);
export const ONDEN_EXPORT_KEYS = new Set(["title", "tags", "id", "slug", "updated_at", PUBLISH_OFF_FALLBACK_KEY]);
/** A full timestamp as Postgres writes updated_at (date, time to the second). */
const ONDEN_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/;

/** Whether a frontmatter block is an Onden export's (services/exportZip.ts):
 *  a UUID `id` and an `updated_at` timestamp, both written by the export. */
export function isOndenExport(entries: FrontmatterEntry[]): boolean {
  return isUuid(fieldValue(entries, "id") ?? "") && ONDEN_TIMESTAMP_RE.test(fieldValue(entries, "updated_at") ?? "");
}

/** The written tags that name no existing tag and could not be made (tagHierarchy.ts decides). */
async function unusableTags(workspaceId: string, tags: string[]): Promise<string[]> {
  const unusable: string[] = [];
  for (const name of tags.map((t) => t.trim())) {
    if (!(await canResolveOrCreateTagPath(workspaceId, name))) unusable.push(name);
  }
  return unusable;
}

async function tagCount(nodeId: string): Promise<number> {
  return (await db.selectFrom("node_tags").select("tag_id").where("node_id", "=", nodeId).execute()).length;
}

/** `markdown` with `names` listed in its `unimported_tags` property (added to what the file already lists there). */
function withUnimportedTags(markdown: string, names: string[]): string {
  const { entries, body } = readFrontmatter(markdown) ?? { entries: [], body: markdown };
  const key = "unimported_tags";
  const all = [...new Set([...fieldList(entries, key), ...names])];
  return withFrontmatter([...entries.filter((e) => e.key !== key), { key, lines: [`${key}: ${JSON.stringify(all)}`] }], body);
}

// Resolve a list of frontmatter tag NAMES to class_tag ids, creating any that
// don't exist (idempotent). Reuses the same hierarchy service the tag UI + the
// /resolve-path route use, so an Obsidian nested tag like "projects/onden"
// produces the proper parent→child chain — never a parallel tag path.
//
// Tag creation joins the enclosing import event transaction. Membership and
// TAG_APPLIED dispatch happen inside the node's create or update event; any failure
// rolls the whole note back. Empty paths need no lookup; other errors propagate.
async function resolveFrontmatterTagIds(
  workspaceId: string,
  tags: string[],
  actor: ActorCtx,
): Promise<string[]> {
  const ids: string[] = [];
  for (const name of tags) {
    const trimmed = name.trim();
    if (!trimmed.split("/").some(part => part.trim())) continue;
    const { leafId } = await resolveOrCreateTagPath(workspaceId, trimmed, actor);
    ids.push(leafId);
  }
  return ids;
}

// Attach resolved tag ids to a node, atomic with the node's create or update event.
// The full apply contract (attachTagInTx) for each new link, chained to the
// node's own event.
async function attachTags(
  workspaceId: string,
  nodeId: string,
  tagIds: string[],
  actor: ActorCtx,
  causeEventId: string,
): Promise<void> {
  for (const tagId of tagIds) {
    await attachTagInTx({ workspaceId, nodeId, tagId, actor, causeEventId });
  }
}
