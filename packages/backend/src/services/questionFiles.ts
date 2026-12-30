// The files a person adds to a question in the info panel's AI tab: a PDF or a text file. They belong to that person's
// conversation about the note (panelChat.ts), not to the note: private to the person and the AI answering them, served at no
// address, and deleted with the conversation. The app reads a file's text itself (frontend infoAi/questionFile.ts), so what
// arrives is the text of each page, and a PDF's bytes to draw a page from.
//
//   saveQuestionFile(ws, nodeId, file, { actor })     → kept, before the question that names it is sent
//   assertQuestionFiles(ws, nodeId, actorId, ids)     → refuses a question naming a file that is not this conversation's
//   (what the model reads of them is questionFileReads.ts)
//   deleteQuestionFiles(ws, nodeId, actor)          → 「清除這段對話」
import { QUESTION_FILES_MAX, QUESTION_PDF_MAX_BYTES, QUESTION_TEXT_MAX_BYTES } from "@onden/markdown/contract";
import { storablePdfText } from "@onden/markdown/note-pages";
import { sql } from "kysely";
import { withTransaction } from "../db.js";
import { db } from "../dbKysely.js";
import { assertUndoableBy } from "../spine/authority.js";
import { withIdempotencyClaim } from "../spine/idempotency.js";
import type { ActorCtx } from "../types.js";
import { AgentSessionError } from "./agentSessionError.js";
import { assertPersonMayStart } from "./aiSessionStart.js";
import { filesOf } from "./questionFileReads.js";
import { canReadNode } from "./readPolicy.js";

/** Files one conversation may hold. */
const CONVERSATION_FILES_MAX = 10;
/** The text of all pages together, in UTF-16 units (a text file never holds more of them than bytes), and the number of pages. */
export const QUESTION_TEXT_MAX = QUESTION_TEXT_MAX_BYTES;
export const QUESTION_PAGES_MAX = 5_000;

/** Keep a file for this person's conversation about the note. The same id again (a lost reply) keeps the first. Files
 *  whose question was never asked go here: those older than a day, and all but the newest that fit in one question with this one.
 *  They go and this one comes in one transaction, with the request's key: a failure leaves neither. */
export async function saveQuestionFile(
  workspaceId: string, nodeId: string, file: { id: string; name: string; pages: string[]; pdf: Buffer | null }, { actor }: { actor: ActorCtx },
): Promise<void> {
  assertPersonMayStart(actor, file.id);
  if (!(await canReadNode(actor, nodeId))) throw new AgentSessionError("not_found", "note not found", 404);
  if (file.pdf && (file.pdf.length > QUESTION_PDF_MAX_BYTES || !file.pdf.subarray(0, 1024).includes("%PDF-"))) throw new AgentSessionError("question_file_unreadable", "not a PDF file, or too large", 422);
  const conversation = { workspaceId, nodeId, actorId: actor.id };
  assertUndoableBy(actor);
  await withIdempotencyClaim(workspaceId, (claim) => withTransaction(async () => {
    await claim();
    const unasked = await filesOf(conversation).where("id", "<>", file.id)
      .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE question_files.id = ANY(s.question_file_ids))`)
      .select(["id", sql<boolean>`created_at < now() - interval '1 day'`.as("old")]).orderBy("created_at", "desc").execute();
    const dropped = unasked.filter((f, i) => f.old || i >= QUESTION_FILES_MAX - 1).map((f) => f.id);
    if (dropped.length > 0) await db.deleteFrom("question_files").where("id", "in", dropped).execute();
    const others = await filesOf(conversation).select("id").where("id", "<>", file.id).execute();
    if (others.length >= CONVERSATION_FILES_MAX) throw new AgentSessionError("too_many_files", `a conversation holds at most ${CONVERSATION_FILES_MAX} files`, 422);
    await db.insertInto("question_files").values({
      id: file.id, workspace_id: workspaceId, node_id: nodeId, actor_id: actor.id,
      name: storablePdfText(file.name), kind: file.pdf ? "pdf" : "text", pages: file.pages.map(storablePdfText), pdf: file.pdf,
    }).onConflict((c) => c.column("id").doUpdateSet({ created_at: sql`now()` }) // sent again with a question: among the newest
      .where("question_files.actor_id", "=", actor.id).where("question_files.node_id", "=", nodeId)).execute();
  }));
}

export async function assertQuestionFiles(workspaceId: string, nodeId: string, actorId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const kept = await filesOf({ workspaceId, nodeId, actorId }).select("id").where("id", "in", [...ids]).execute();
  if (ids.length > QUESTION_FILES_MAX || kept.length !== new Set(ids).size) throw new AgentSessionError("not_found", "a file of the question is not here", 404);
}

/** The names of the conversation's files, by id. */
export async function questionFileNames(workspaceId: string, nodeId: string, actorId: string): Promise<Map<string, string>> {
  return new Map((await filesOf({ workspaceId, nodeId, actorId }).select(["id", "name"]).execute()).map((f) => [f.id, f.name]));
}

export async function deleteQuestionFiles(workspaceId: string, nodeId: string, actor: ActorCtx): Promise<void> {
  assertUndoableBy(actor); // nothing brings them back
  await db.deleteFrom("question_files").where("workspace_id", "=", workspaceId).where("node_id", "=", nodeId).where("actor_id", "=", actor.id).execute();
}
