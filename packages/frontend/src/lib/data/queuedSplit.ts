// A split waiting in the write queue (noteSplitWriter.ts) was made from the note's text as it was when it was
// queued, and the person was told: leave the note unchanged until it is sent, or it is not split. This is that
// promise, asked by the queue at the moment a split leaves (writeQueue.ts: sendRecorded and the drain).
//
// Why the split must not go first: an edit made after it was queued is a save whose merge base is the whole text
// (nothing is split until the server says so). Sent after the split, the server merges it like any save from an
// older text, the later write winning where both changed the same lines, and a split changes every line: the
// whole text came back beside the child notes holding the same parts (backend noteSplit.integration.test.ts).
// So the edit wins: the split is not sent, and the edit goes out as usual.
// Loaded with the write queue: no imports beyond what it already has.

import { targetsEntity, writeTargets, type TargetedWrite } from "../pendingWriteTargets";
import { t } from "../i18n";
import { typingDueNote } from "./typingDue";
import { WriteActionError } from "./writeErrors";

/** The note a queued split cuts (POST /api/nodes/<id>/split), or null for any other write. */
function splitNoteId(write: TargetedWrite): string | null {
  if (write.method !== "POST") return null;
  return writeTargets(write).find((target) => target.kind === "node" && target.part === "split")?.id ?? null;
}

/** A save of the note's text: a PATCH of the note itself that carries its body. */
function savesTextOf(write: TargetedWrite, noteId: string): boolean {
  if (write.method !== "PATCH" || !targetsEntity(write, "node", noteId) || !write.body) return false;
  if (typingDueNote(write) !== null) return true;
  try {
    const fields = JSON.parse(write.body) as Record<string, unknown> | null;
    return !!fields && (typeof fields.markdown === "string" || fields.markdown_patch !== undefined);
  } catch { return false; }
}

/** Why `write` is not sent: it is a split, and `later` (the queued writes behind it) changes that note's text.
 *  Null for anything else. The caller handles it as a refusal (nothing typed in it, so nothing goes to recovery).
 *
 *  const refusal = splitEditedSinceQueued(write, writes.slice(index + 1));
 *  if (refusal) throw refusal; */
export function splitEditedSinceQueued(write: TargetedWrite, later: readonly TargetedWrite[]): WriteActionError | null {
  const noteId = splitNoteId(write);
  if (!noteId || !later.some((next) => savesTextOf(next, noteId))) return null;
  return new WriteActionError(t("Not split: the note was edited before the split could be sent. Split it again if you still want to."));
}
