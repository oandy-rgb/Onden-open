// BOUNDARY (old block links, guard oldPartLinks): the one-time upgrade of notes written the old way, run by the system job until
// every note is done (`content_nodes.anchor_form`, migrations 180 and 367); after that it picks nothing.
//
// Gives a tagged paragraph back its row when text typed under its `{…} ^id` left the marker mid-paragraph, then moves
// every remaining `^id` out of the notes' text (./blockIdMigration.ts — the same system job, so one actor), then rewrites the old links
// (./blockLinkRewrite.ts), and last the old `{task}` words (./functionWordRewrite.ts).
//
// 2026-11-07 (Android 注音): `我發現不 {複習} ^18ee1c`, Enter once, then typing — Markdown still reads one
// paragraph, whose tag line is its LAST line, so the `{…} ^id` became plain text and syncBlockNodes hid the
// paragraph's block_nodes row (tags, review card). The editor no longer lets that happen (Enter after `{…}` opens a
// new paragraph); this puts back what it already did, and keeps catching it from older clients.
//
// A candidate is certain, not guessed: a HIDDEN block node (text is in its note: detached_note_id is null) whose
// `^ref` still sits in the body of a note not converted yet. @onden/markdown repairSplitBlockMarker moves the marker, unchanged, to the
// paragraph's last line and checks the result parses as that block with those tags; anything it cannot show is left
// alone and reported. The change is an ordinary NODE_UPDATED by the system job, written with the note's own base so a
// newer edit is merged, never overwritten; the note keeps its `updated_at`. Re-running finds nothing to do.

import { repairSplitBlockMarker } from "@onden/markdown";
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import { systemActorFor } from "../spine/systemJobs.js";
import { BodyConflictError, updateNode } from "./nodeUpdate.js";
import { convertBlockIds, type ConversionReport } from "./blockIdMigration.js";
import { inStep, type JobScope } from "./blockPass.js";
import { rewriteOldBlockLinks, type LinkRewriteReport } from "./blockLinkRewrite.js";
import { rewriteOldFunctionWords } from "./functionWordRewrite.js";
import { markPending } from "./blockIdMigration.js";
import type { ActorCtx } from "../types.js";

import { liveNodeSql } from "../spine/nodeSql.js";
import { presentNoteIdSql } from "../spine/taskIdentity.js";
type SkippedMarker = { workspaceId: string; noteId: string; reason: "cannot_decide" | "note_changed" | "write_failed" };
type MarkerRepairReport = { notesRepaired: number; markersRepaired: number; skipped: SkippedMarker[]; conversion: ConversionReport; links: LinkRewriteReport };

type Candidate = { workspace_id: string; note_id: string; refs: string[] };

export async function repairBlockMarkers(scope: JobScope = {}): Promise<MarkerRepairReport> {
  const candidates = (await inStep(scope, () => sql<Candidate>`SELECT b.workspace_id::text, b.note_id::text, array_agg(b.block_ref ORDER BY b.block_ref) AS refs
       FROM block_nodes b JOIN content_nodes n ON n.id = b.note_id AND n.workspace_id = b.workspace_id
      WHERE b.hidden_at IS NOT NULL AND ${sql.raw(presentNoteIdSql("b.detached_note_id"))} IS NULL AND ${sql.raw(liveNodeSql("n"))} AND n.node_type = 'content'
        AND position('^' || b.block_ref IN n.markdown) > 0 AND n.anchor_form = 0
        ${scope.workspaceId === undefined ? sql`` : sql`AND b.workspace_id = ${scope.workspaceId}`}
      GROUP BY b.workspace_id, b.note_id`.execute(db))).rows;
  const report: MarkerRepairReport = { notesRepaired: 0, markersRepaired: 0, skipped: [], conversion: { notesConverted: 0, anchorsMade: 0, idsChanged: 0, left: [] }, links: { rewrittenNoteIds: [], linksRewritten: 0, left: [], waitingNoteIds: [] } };
  const actor = systemActorFor("block-marker-repair");
  for (const c of candidates) await inStep(scope, async () => {
    const where = { workspaceId: c.workspace_id, noteId: c.note_id };
    const note = await db.selectFrom("content_nodes").select("markdown")
      .where("workspace_id", "=", c.workspace_id).where("id", "=", c.note_id).where("deleted_at", "is", null).executeTakeFirst();
    if (!note) return;
    let fixed = note.markdown;
    let count = 0;
    for (const ref of c.refs) {
      const next = repairSplitBlockMarker(fixed, ref);
      if (next === null) continue;
      fixed = next; count++;
    }
    if (count < c.refs.length) report.skipped.push({ ...where, reason: "cannot_decide" });
    if (count === 0) return;
    try {
      await updateNode(c.workspace_id, c.note_id, { markdown: fixed }, {
        actor, baseMarkdown: note.markdown, keepUpdatedAt: true, onConflict: "refuse",
        event: { uiContext: "system.block_marker_repair", cascadeLabel: "block-marker-repair.cascade", backupPrefix: "NODE_UPDATED" },
      });
      report.notesRepaired++; report.markersRepaired += count;
    } catch (error) {
      // A newer edit overlapped the paragraph: leave the note to the next pass rather than force it.
      const reason = error instanceof BodyConflictError ? "note_changed" : "write_failed";
      report.skipped.push({ ...where, reason });
      if (reason === "write_failed") log.error("block-marker-repair", "could not repair a note", { ...where, err: error });
    }
  });
  // After the repair, so a marker the repair put back on a paragraph's last line is converted with the rest.
  report.conversion = await convertBlockIds(actor, scope);
  // Then the links to those paragraphs: `[[筆記#^id]]` → `[[筆記/段落開頭]]` with its binding (./blockLinkRewrite.ts).
  report.links = await rewriteOldBlockLinks(actor, scope);
  // Last, on text that no longer carries `^id`: `{task}` → `{{task}}`, once per workspace (./functionWordRewrite.ts).
  await rewriteOldFunctionWords(actor, scope);
  if (report.notesRepaired > 0 || report.skipped.length > 0) {
    // Counts only: the skipped notes are listed in the report this returns (a person decides those).
    log.info("block-marker-repair", "pass done", { notes: report.notesRepaired, markers: report.markersRepaired, skipped: report.skipped.length });
    for (const s of report.skipped) log.warn("block-marker-repair", "left as it is", { ...s });
  }
  return report;
}

/** What converting an import's links left: `unmatched` links stay as written; `waiting` notes still have a link that a
 *  later request may answer (only with `moreComing`; their links are not in `unmatched`, the last pass counts them);
 *  `rewritten` notes had a link written anew. */
type IncomingLinks = { unmatched: number; waiting: string[]; rewritten: string[] };

/** Old part links that an import just wrote into `noteIds`, turned into part links. `actor` is the person
 *  bringing them in (a paragraph they cannot read is left alone). With `moreComing`, a link to a note not here yet
 *  is left for a later call: the import's last pass (obsidian/import.ts relations_only) calls again with
 *  `onlyWaiting`, which looks only at the notes still pending (one done already is not counted twice).
 *
 *    const { unmatched } = await convertIncomingLinks(actor, workspaceId, writtenNoteIds, { moreComing: false }); */
export async function convertIncomingLinks(actor: ActorCtx, workspaceId: string, noteIds: readonly string[], options: { moreComing?: boolean; onlyWaiting?: boolean } = {}): Promise<IncomingLinks> {
  if (noteIds.length === 0) return { unmatched: 0, waiting: [], rewritten: [] };
  if (!options.onlyWaiting) await markPending(workspaceId, noteIds);
  const report = await rewriteOldBlockLinks(systemActorFor("block-marker-repair"), { workspaceId }, { only: noteIds, moreComing: options.moreComing, reader: actor });
  const waiting = options.moreComing ? report.waitingNoteIds : [];
  const later = new Set(waiting);
  return { unmatched: report.left.filter((l) => !later.has(l.noteId)).reduce((sum, l) => sum + l.links, 0), waiting, rewritten: report.rewrittenNoteIds };
}
