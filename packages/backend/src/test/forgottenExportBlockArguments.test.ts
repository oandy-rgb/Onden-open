// The export and block arguments whose absence would silently write or keep less, or reach wider, are required: leaving one out is a compile error. Each
// `@ts-expect-error` below is that error; if one of them compiles again, `tsc --noEmit` fails with "unused '@ts-expect-error' directive". Nothing here runs.
import { it } from "vitest";
import type { syncBlockTasks } from "../modules/tasks/blockTasks.js";
import type { carryEmbeddedPictures } from "../modules/website/publishing/drawingEmbeds.js";
import type { publishedNames, redactPayloadNodes } from "../modules/website/publishing/redaction.js";
import type { buildSingleNoteHtml } from "../modules/website/publishing/singleNoteHtml.js";
import type { buildAndEnqueueSnapshot, buildCandidate } from "../modules/website/publishing/snapshot.js";
import type { pacedArchive } from "../services/archiveStream.js";
import type { buildFullBackup } from "../services/backupArchive.js";
import type { moveAnchorsForBodyChange } from "../services/blockAnchors/index.js";
import type { moveAnchors } from "../services/blockAnchors/mapping.js";
import type { insertAnchors } from "../services/blockAnchors/store.js";
import type { moveBlockToChildNote } from "../services/blockChildNote.js";
import type { convertBlockIds, revertBlockIds } from "../services/blockIdMigration.js";
import type { rewriteOldBlockLinks } from "../services/blockLinkRewrite.js";
import type { blockQuerySql, paragraphRowsOf, syncBlockNodes } from "../services/blockNodes.js";
import type { deriveFromBody } from "../services/bodyDerivation.js";
import type { readLeftOut } from "../services/exportLeftOut.js";
import type { exportedNoteFile, exportedSingleNoteFile, rewriteLinks, writeVault } from "../services/exportZip.js";
import type { syncNoteBlockRefs } from "../services/noteBlockRefs.js";
import type { setChromeBlocks } from "../services/siteConfig.js";
import type { writeZip } from "../services/zip.js";

type Doors = {
  syncBlockTasks: typeof syncBlockTasks; carryEmbeddedPictures: typeof carryEmbeddedPictures; publishedNames: typeof publishedNames; redactPayloadNodes: typeof redactPayloadNodes;
  buildSingleNoteHtml: typeof buildSingleNoteHtml; buildAndEnqueueSnapshot: typeof buildAndEnqueueSnapshot; buildCandidate: typeof buildCandidate; pacedArchive: typeof pacedArchive;
  buildFullBackup: typeof buildFullBackup; moveAnchorsForBodyChange: typeof moveAnchorsForBodyChange; moveAnchors: typeof moveAnchors; insertAnchors: typeof insertAnchors;
  moveBlockToChildNote: typeof moveBlockToChildNote; convertBlockIds: typeof convertBlockIds; revertBlockIds: typeof revertBlockIds; rewriteOldBlockLinks: typeof rewriteOldBlockLinks;
  blockQuerySql: typeof blockQuerySql; paragraphRowsOf: typeof paragraphRowsOf; syncBlockNodes: typeof syncBlockNodes; deriveFromBody: typeof deriveFromBody;
  readLeftOut: typeof readLeftOut; exportedNoteFile: typeof exportedNoteFile; exportedSingleNoteFile: typeof exportedSingleNoteFile; rewriteLinks: typeof rewriteLinks;
  writeVault: typeof writeVault; syncNoteBlockRefs: typeof syncNoteBlockRefs; setChromeBlocks: typeof setChromeBlocks; writeZip: typeof writeZip;
};

export async function neverCalled(any: never, ws: string, doors: Doors): Promise<void> {
  const d = doors;
  // Export: files, archives and backups.
  // @ts-expect-error sha256: the backup's manifest would list no checksum
  d.pacedArchive({});
  // @ts-expect-error sha256
  d.writeZip({});
  // @ts-expect-error history: a backup asked with history would be written without it
  await d.buildFullBackup(any, ws, undefined, {});
  // @ts-expect-error backup: a backup would be written without its sidecars
  await d.writeVault(any, any, ws, any);
  // @ts-expect-error up: the links of a note in a folder would point at files that are not there
  d.rewriteLinks("", any);
  // @ts-expect-error tags: the file would be written without the note's tags
  d.exportedNoteFile({ id: ws, slug: null, title: "", markdown: "", updated_at: "" }, [], "");
  // @ts-expect-error partLinks: the person's choice for part links would be replaced by plain text
  await d.exportedSingleNoteFile(any, ws, ws, any);
  // @ts-expect-error attachments and notes: what the export leaves out would be reported as nothing
  await d.readLeftOut(any, ws);
  // Export: the published site.
  // @ts-expect-error actor: every query block would be published empty
  await d.buildCandidate(ws, { title: "" });
  // @ts-expect-error expectedHash: a publish would not be held to what was previewed
  await d.buildAndEnqueueSnapshot(ws, any, { title: "" });
  // @ts-expect-error base: an old tab's header would replace a newer one
  await d.setChromeBlocks(ws, any, any, {});
  // @ts-expect-error aliases: a link by a note's alias would be published as plain text
  d.publishedNames([]);
  // @ts-expect-error aliases
  d.redactPayloadNodes([], "", undefined);
  // @ts-expect-error aliases: an embed by alias would show no picture
  await d.carryEmbeddedPictures(ws, [], null);
  // @ts-expect-error sitePages and diagrams: the note would be exported without its links and drawings
  d.buildSingleNoteHtml({ title: "", markdown: "", query_blocks: undefined }, any);
  // @ts-expect-error query_blocks: the note's query results would be left out
  d.buildSingleNoteHtml({ title: "", markdown: "" }, any, [], undefined);
  // Blocks.
  // @ts-expect-error within: blocks of notes outside the published set would be listed
  d.blockQuerySql([], { actor: null });
  // @ts-expect-error keepIdentity: the block's task and review schedule would not move with it
  await d.moveBlockToChildNote({ workspaceId: ws, actor: any, noteId: ws, blockRef: "" });
  // @ts-expect-error twinAnchors: one paragraph written on two devices would keep two tasks
  await d.syncBlockNodes({ workspaceId: ws, noteId: ws, markdown: "", actor: any, eventId: ws });
  // @ts-expect-error twins
  await d.syncBlockTasks({ workspaceId: ws, noteId: ws, actor: any, lines: [] });
  // @ts-expect-error notes: the paragraphs of the changed notes would not be read
  await d.paragraphRowsOf(ws, { ids: [] });
  // @ts-expect-error ids
  await d.paragraphRowsOf(ws, { notes: [] });
  // @ts-expect-error anchorsOnText: rows of a merged view would be placed on the stored text, and hidden
  await d.deriveFromBody(ws, ws, "", undefined);
  // @ts-expect-error onText
  await d.syncNoteBlockRefs(ws, ws);
  // @ts-expect-error cause: an anchor would be lost with no record of it
  await d.moveAnchorsForBodyChange({ workspaceId: ws, noteId: ws, before: null, after: "", bodyChange: undefined, placedOnBefore: undefined });
  // @ts-expect-error bodyChange: the editor's own account of the edit would be dropped
  await d.moveAnchorsForBodyChange({ workspaceId: ws, noteId: ws, before: null, after: "", cause: undefined, placedOnBefore: undefined });
  // @ts-expect-error placedOnBefore: anchors measured on a merged view would be moved from the wrong places
  await d.moveAnchorsForBodyChange({ workspaceId: ws, noteId: ws, before: null, after: "", bodyChange: undefined, cause: undefined });
  // @ts-expect-error editorChanges
  d.moveAnchors([], { before: null, after: "", trusted: any, carried: undefined });
  // @ts-expect-error carried: a cut and pasted paragraph would lose its anchor
  d.moveAnchors([], { before: null, after: "", trusted: any, editorChanges: null });
  // @ts-expect-error fixedId: an anchor another note links to would get a new id
  await d.insertAnchors(ws, ws, "", [], any);
  // @ts-expect-error scope: a job asked for one workspace would rewrite all of them
  await d.convertBlockIds(any);
  // @ts-expect-error scope
  await d.revertBlockIds(any);
  // @ts-expect-error scope
  await d.rewriteOldBlockLinks(any);
}

it("forgetting an argument of the export or block paths does not compile", () => {});
