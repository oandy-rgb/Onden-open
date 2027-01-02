// `{task}` → `{{task}}` in the notes written before functions had their own braces (owner 2026-12-31, #4002), run by
// the system job that upgrades old notes (./blockMarkerRepair.ts).
//
// What counts is what the save counts now (./lineWords.ts): a task word on a checkbox line with the tasks module on, a
// review word with the review module on. A person's own tag, code, quoted text and formulas stay, and so does every
// other character (@onden/markdown rewriteFunctionWords). A note is saved like any edit (updateNode: version, event,
// derived state) with `updated_at` left alone; history lists the pass as one 「系統整理」 row. The trash and old versions
// are not touched, nor is a skill. `{task}` stays readable for ever: what arrives later is not rewritten.
//
// Once per workspace. The first pass writes down which notes it will look at; each later one takes what is left: a note
// being edited (a live room, or a change in the last minutes), one whose save was refused, one in the trash. So a note
// made afterwards is never looked at, and stopping half way loses nothing (a rewritten note has no word left to move).
// A node that joined another one's workspace looks at nothing: its notes are rewritten where they came from and arrive, and
// its own list, made later, would hold what people wrote since.
// The list is a row of `owner_member_migration_log` (this node's own record of one-time conversions; newest row wins).

import { randomUUID } from "node:crypto";
import { rewriteFunctionWords, type FunctionOfTag } from "@onden/markdown/function-rewrite";
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { ActorCtx } from "../types.js";
import { beforeSystemRewrite, inStep, type JobScope } from "./blockPass.js";
import { skillHolderTagIds } from "./functionRefs.js";
import { writtenTagName } from "./lineWordRules.js";
import { withLineWords } from "./lineWords.js";
import { noteTextForJob } from "./nodeReads.js";
import { BodyConflictError, updateNode } from "./nodeUpdate.js";
import { isSkillNote } from "./skillNotes.js";

const STEP = "function_word_rewrite";
const NOTE_EVENT = { uiContext: "system.function_word_rewrite", cascadeLabel: "function-word-rewrite.cascade", backupPrefix: "NODE_UPDATED" } as const;
/** A note changed this recently may still be under someone's hands. */
const QUIET_MS = 10 * 60 * 1000;

type OpenCheck = (workspaceId: string, noteId: string) => boolean;
let isOpen: OpenCheck = () => false;
/** Whoever holds notes open for typing says so (the live-editing rooms): such a note waits for a later pass. */
export function leaveOpenNotes(check: OpenCheck): void { isOpen = check; }

/** Which function a `{…}` word makes a block here, by the words the editor is given. Null: the modules are not loaded,
 *  so nothing can be decided. */
async function countingWords(workspaceId: string): Promise<FunctionOfTag | null> {
  const { line_words: words } = await withLineWords(workspaceId, {});
  const { tasks, review } = words;
  if (!tasks && !review) return null;
  return (block, written) => {
    const name = writtenTagName(written).toLowerCase();
    const task = !!block.checkbox && !!tasks?.on && tasks.words.includes(name);
    const card = !!review?.on && review.words.includes(name);
    // one word that is both cannot become one function: it stays
    return task === card ? null : task ? "task" : "review";
  };
}

async function pendingNotes(workspaceId: string): Promise<string[] | null> {
  const row = await db.selectFrom("owner_member_migration_log").select("before")
    .where("workspace_id", "=", workspaceId).where("step", "=", STEP).orderBy("id", "desc").limit(1).executeTakeFirst();
  return row ? (row.before as { pending: string[] }).pending : null;
}

const recordPending = (workspaceId: string, pending: readonly string[]) => db.insertInto("owner_member_migration_log")
  .values({ workspace_id: workspaceId, step: STEP, subject_type: "workspace", subject_id: workspaceId, before: JSON.stringify({ pending }) })
  .execute();

/** True: the note needs no later look. */
async function rewriteNote(actor: ActorCtx, workspaceId: string, noteId: string, batch: string, quietMs: number, functionOfTag: FunctionOfTag): Promise<boolean> {
  if (isOpen(workspaceId, noteId)) return false;
  return withEventTransaction(workspaceId, async () => {
    const note = await noteTextForJob(workspaceId, noteId, { lock: true });
    if (!note) return true;
    const skillTags = await skillHolderTagIds(workspaceId);
    const row = await db.selectFrom("content_nodes")
      .select(["anchor_form", sql<boolean>`updated_at > now() - ${quietMs} * interval '1 millisecond'`.as("fresh"),
        sql<boolean>`EXISTS (SELECT 1 FROM node_tags nt WHERE nt.node_id = content_nodes.id AND nt.tag_id = ANY(${skillTags}::uuid[]))`.as("tagged_skill")])
      .where("workspace_id", "=", workspaceId).where("id", "=", noteId).executeTakeFirstOrThrow();
    // anchor_form 0: its `^id` marks are still in the text, and move first
    if (note.inTrash || row.fresh || row.anchor_form === 0) return false;
    const markdown = rewriteFunctionWords(note.markdown, functionOfTag);
    if (markdown === null) return true;
    // saved by the system, a skill is no longer its author's own words and the AI stops using it (harness/noteSkills.ts)
    if (isSkillNote(row.tagged_skill, note.markdown)) return true;
    const follow = await beforeSystemRewrite(workspaceId, noteId);
    await updateNode(workspaceId, noteId, { markdown }, {
      actor, baseMarkdown: note.markdown, onConflict: "refuse", keepUpdatedAt: true,
      event: { ...NOTE_EVENT, txMeta: { conversion_batch: batch } },
    });
    await follow?.();
    return true;
  });
}

/** Call from the system job only. `quietMs`: how long a note must have been left alone (tests pass 0). */
export async function rewriteOldFunctionWords(actor: ActorCtx, scope: JobScope = {}, quietMs = QUIET_MS): Promise<void> {
  const workspaces = await inStep(scope, () => db.selectFrom("workspaces").select("id")
    .$if(scope.workspaceId !== undefined, (qb) => qb.where("id", "=", scope.workspaceId!)).orderBy("id").execute());
  const batch = randomUUID();
  for (const { id: workspaceId } of workspaces) {
    const work = await inStep(scope, async () => {
      const functionOfTag = await countingWords(workspaceId);
      if (!functionOfTag) return null;
      if (await db.selectFrom("sync_join").select("workspace_id").where("workspace_id", "=", workspaceId).executeTakeFirst()) return null;
      const pending = await withEventTransaction(workspaceId, async () => {
        const known = await pendingNotes(workspaceId);
        if (known) return known;
        const found = (await db.selectFrom("content_nodes").select("id").where("workspace_id", "=", workspaceId)
          .where("node_type", "=", "content").where("deleted_at", "is", null).where(sql<boolean>`position('{' IN markdown) > 0`)
          .orderBy("id").execute()).map((r) => r.id);
        await recordPending(workspaceId, found);
        return found;
      });
      return { pending, functionOfTag };
    });
    if (!work || work.pending.length === 0) continue;
    const left: string[] = [];
    for (const noteId of work.pending) {
      try {
        if (!(await inStep(scope, () => rewriteNote(actor, workspaceId, noteId, batch, quietMs, work.functionOfTag)))) left.push(noteId);
      } catch (error) {
        left.push(noteId);
        if (!(error instanceof BodyConflictError)) log.error("function-word-rewrite", "could not rewrite a note", { workspaceId, noteId, err: error });
      }
    }
    if (left.length < work.pending.length) {
      await inStep(scope, () => withEventTransaction(workspaceId, async () => { await recordPending(workspaceId, left); }));
      log.info("function-word-rewrite", "pass done", { looked: work.pending.length - left.length, left: left.length });
    }
  }
}
