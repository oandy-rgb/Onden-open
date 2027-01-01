// BOUNDARY (old block links, guard oldPartLinks): old part links → new ones
// (docs/architecture/proposals/block-anchors-batch3-inventory-2026-11-07.md §切換設計 2).
//
// `[[筆記#^id]]` named a paragraph by the `^id` written in its note. The id is now the paragraph's anchor id, and this
// writes such a link the way the app writes a part link, `[[筆記/段落開頭]]`, with the binding (`block_link_bindings`:
// the link as written → the anchor id) saved beside the text. The paragraph is still found by identity; the words
// after the `/` are only what people read. The app itself never reads the old form.
//
// A note is looked at ONCE (`content_nodes.anchor_form`, migration 367): 1 / 2 = not yet looked at, 3 / 4 = done.
// It stays pending only when a later try can do better: the save met a newer edit or failed, the paragraph's note is
// in the trash or still has its `^id` marks, or (an import sent as several requests) it has not arrived yet.
// One note per transaction, a plain edit (updateNode: version, event, derived state) by the system job's actor that
// leaves `updated_at` alone, restartable and idempotent.
//
// What it will not guess — each is left as it was and counted in the report:
//   target_not_found  the anchor id is not an anchor (the note it was in was not converted, or the paragraph is gone)
//   target_not_valid  the anchor is `maybe` or `lost`: no certain place whose words could be written
//   other_space       the paragraph is in another space: its first words would be shown to readers of this note
//   no_words          the paragraph has no words (a picture, a code block)
//   unsafe_title      the note that holds the paragraph has a title that cannot sit inside `[[…]]`
//   target_in_trash   the paragraph's note is in the trash (tried again)

import { oldPartLinkIds, writePartLinks } from "@onden/markdown";
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import type { ActorCtx } from "../types.js";
import { inStep, walkNotes, type JobScope } from "./blockPass.js";
import { markDone, markPending } from "./blockIdMigration.js";
import { nodeAliasesSql } from "./wikilinkEdges.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { anchorsByIds } from "./blockAnchors/index.js";
import { bindingsOfNote, saveBinding } from "./blockLinks.js";
import { partLinkDecider, type LinkLeftReason } from "./oldLinkDecide.js";
import { canReadNode } from "./readPolicy.js";
import { BodyConflictError, updateNode } from "./nodeUpdate.js";

type LinkRewriteLeft = { workspaceId: string; noteId: string; reason: LinkLeftReason; links: number };
/** `waitingNoteIds`: notes looked at that stay pending (a later pass may do better: see the module comment). */
export type LinkRewriteReport = { rewrittenNoteIds: string[]; linksRewritten: number; left: LinkRewriteLeft[]; waitingNoteIds: string[] };

const NOTE_EVENT = { uiContext: "system.block_link_rewrite", cascadeLabel: "block-link-rewrite.cascade", backupPrefix: "NODE_UPDATED" } as const;


/** What must move with a note this pass rewrites, in the same transaction: asked before the write, and the answer (if
 *  any) run after it. The importer registers one (its "as imported" baseline); the core does not depend on it. */
type RewriteFollower = (workspaceId: string, noteId: string) => Promise<(() => Promise<void>) | null>;
let follower: RewriteFollower | null = null;
export function followLinkRewrites(next: RewriteFollower): void { follower = next; }

type Pass = {
  /** The paragraph's note may still arrive (an import of several requests): a link to it is tried again. */
  moreComing?: boolean;
  /** The person whose import or restore brought the link: a paragraph they cannot read is not written into their note. */
  reader?: ActorCtx;
};

async function rewriteNote(actor: ActorCtx, workspaceId: string, noteId: string, batch: string, pass: Pass): Promise<{ rewritten: number; left: Map<LinkLeftReason, number>; waiting: boolean } | null> {
  return withEventTransaction(workspaceId, async () => {
    const note = await db.selectFrom("content_nodes").select(["markdown", "space_id", "anchor_form"])
      .where("workspace_id", "=", workspaceId).where("id", "=", noteId).where("deleted_at", "is", null).where("node_type", "=", "content")
      .forUpdate().executeTakeFirst();
    if (!note || (note.anchor_form !== 1 && note.anchor_form !== 2)) return null;
    const ids = [...new Set(oldPartLinkIds(note.markdown))];
    const done = () => markDone(workspaceId).where("id", "=", noteId).execute();
    if (ids.length === 0) { await done(); return null; }

    const anchors = await anchorsByIds(workspaceId, ids);
    const holderIds = [...new Set([...anchors.values()].map((a) => a.noteId))];
    const holders = new Map((holderIds.length === 0 ? [] : await db.selectFrom("content_nodes")
      .select(["id", "title", "slug", "markdown", "space_id", "deleted_at", sql<string[]>`${sql.raw(nodeAliasesSql("content_nodes"))}`.as("aliases")])
      .where("workspace_id", "=", workspaceId).where("id", "in", holderIds).where("node_type", "=", "content").execute())
      .map((h) => [h.id, h]));
    if (pass.reader) for (const id of holders.keys()) if (!(await canReadNode(pass.reader, id))) holders.delete(id);
    const unconverted = await db.selectFrom("content_nodes").select("id").where("workspace_id", "=", workspaceId)
      .where("anchor_form", "=", 0).where("deleted_at", "is", null).limit(1).executeTakeFirst();
    const taken = await bindingsOfNote(workspaceId, noteId);

    const { decide, bound, left } = partLinkDecider({ id: noteId, spaceId: note.space_id }, (id) => {
      const anchor = anchors.get(id);
      const holder = anchor ? holders.get(anchor.noteId) : undefined;
      return anchor && holder ? {
        note: { id: holder.id, title: holder.title, slug: holder.slug, aliases: holder.aliases, spaceId: holder.space_id, deleted: !!holder.deleted_at },
        valid: anchor.status === "valid", text: holder.markdown.slice(anchor.from, anchor.to),
      } : undefined;
    }, taken);
    const out = writePartLinks(note.markdown, decide);
    const again = left.has("target_in_trash") || (left.has("target_not_found") && (!!pass.moreComing || !!unconverted));
    if (out.count === 0) { if (!again) await done(); return { rewritten: 0, left, waiting: again }; }
    const follow = await follower?.(workspaceId, noteId);
    try {
      await updateNode(workspaceId, noteId, { markdown: out.markdown }, {
        actor, baseMarkdown: note.markdown, onConflict: "refuse", keepUpdatedAt: true,
        event: { ...NOTE_EVENT, txMeta: { conversion_batch: batch } },
        within: async () => {
          for (const b of bound) await saveBinding(workspaceId, noteId, b.key, b.anchorId, b.holderId, actor);
          if (!again) await done();
        },
      });
    } catch (error) {
      if (error instanceof BodyConflictError) return { rewritten: 0, left: new Map([["note_changed", out.count]]), waiting: true };
      throw error;
    }
    await follow?.();
    return { rewritten: out.count, left, waiting: again };
  });
}

/** Every note not yet looked at: its old part links rewritten, and the note marked done. Call from the system job
 *  only (`pass` is how the import and the restore call it, through convertIncomingLinks). */
export async function rewriteOldBlockLinks(actor: ActorCtx, scope: JobScope, pass: Pass & { only?: readonly string[] } = {}): Promise<LinkRewriteReport> {
  const report: LinkRewriteReport = { rewrittenNoteIds: [], linksRewritten: 0, left: [], waitingNoteIds: [] };
  // Notes with nothing to rewrite are marked without being read, per workspace in its event transaction (a flag, not a
  // change: no event, no new version, `updated_at` untouched).
  const workspaces = await inStep(scope, () => db.selectFrom("content_nodes").select("workspace_id").distinct().where("anchor_form", "in", [1, 2])
    .$if(scope.workspaceId !== undefined, (qb) => qb.where("workspace_id", "=", scope.workspaceId!)).execute());
  for (const { workspace_id: workspaceId } of workspaces) {
    await inStep(scope, () => withEventTransaction(workspaceId, async () => {
      await markDone(workspaceId).where((eb) => eb.or([eb("node_type", "<>", "content"), sql<boolean>`position('#^' IN markdown) = 0`])).execute();
    }));
  }
  // A note whose own `^id` marks are not converted yet (0) waits (its text may still change shape).
  const which = pass.only === undefined ? sql<boolean>`anchor_form IN (1, 2)` : sql<boolean>`anchor_form IN (1, 2) AND id = ANY(${[...pass.only]}::uuid[])`;
  await walkNotes(scope, which, async (workspaceId, noteId, batch) => {
    const done = await rewriteNote(actor, workspaceId, noteId, batch, pass);
    if (done === null) return;
    if (done.rewritten > 0) { report.rewrittenNoteIds.push(noteId); report.linksRewritten += done.rewritten; }
    if (done.waiting) report.waitingNoteIds.push(noteId);
    for (const [reason, links] of done.left) report.left.push({ workspaceId, noteId, reason, links });
  }, (workspaceId, noteId, error) => {
    report.left.push({ workspaceId, noteId, reason: "write_failed", links: 0 });
    log.error("block-link-rewrite", "could not rewrite a note's links", { workspaceId, noteId, err: error });
  });
  if (report.rewrittenNoteIds.length > 0 || report.left.length > 0) {
    // The notes left keep their link as written: each is named here for a person to decide.
    log.info("block-link-rewrite", "pass done", { notes: report.rewrittenNoteIds.length, links: report.linksRewritten, left: report.left.length });
    for (const l of report.left) log.warn("block-link-rewrite", "left as written", { ...l });
  }
  return report;
}
