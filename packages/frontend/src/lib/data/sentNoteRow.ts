// What a note's row shows once every word of it is sent: the text of the server's last answer, whoever made the saves (recorded
// typing, the queue, a page whose writes count on this device) and whether an editor still shows the note. Until then the row shows
// unsent words laid on it (draftTyping.ts `lay`), a text the server may never have had: what is typed on it next would be refused.
// The one place that decides it. Loaded with the sender of typing (typingSender.ts), which asks at the end of each round; it asks
// itself when the queue changes.

import { getNode, setData } from "../appStore";
import { getPendingWrites } from "../localDb";
import { registerModuleState } from "../moduleState";
import { applyRemoteNode } from "./draftActions";
import { pendingFields } from "./optimisticFields";
import { withNoteText } from "./storeOps";
import { hasUnconfirmedWrite, onPendingWritesChange } from "./syncStatus";
import { typingDueNote } from "./typingDue";
import { unsentTypingNotes } from "./typingRecord";
import { onNoteSaveTaken } from "./writeRecovery";

type Answered = { markdown: string; at: number };
/** By note: the server's text in its last answer, until the row shows it. */
const answered = new Map<string, Answered>();
registerModuleState({ name: "sentNoteRow.answered", scope: "page", clear: () => answered.clear() });

onNoteSaveTaken((noteId, answer) => {
  // (a replay's answer may be older than what the row shows: the note is read again, writeRecovery.ts `keepCopyText`)
  if (!answer || answer.deduped || typeof answer.markdown !== "string") { answered.delete(noteId); return; }
  answered.set(noteId, { markdown: answer.markdown, at: Date.parse(answer.updated_at ?? "") });
});
onPendingWritesChange(() => { for (const noteId of answered.keys()) void showWhenAllSent(noteId); });

/** The row was given a newer text of the server's another way (read after a refusal). */
export const forgetAnswer = (noteId: string): void => { answered.delete(noteId); };

/** Nothing of the note's text is on its way or waiting on this device. */
async function allSent(noteId: string): Promise<boolean> {
  const waits = () => hasUnconfirmedWrite(noteId) || pendingFields(`node:${noteId}`).has("markdown");
  if (waits()) return false;
  const rows = await getPendingWrites();
  if (rows.some((row) => typingDueNote(row) === noteId || (row.method === "PATCH" && row.path === `/api/nodes/${noteId}`))) return false;
  return !(await unsentTypingNotes()).includes(noteId) && !waits();
}

/** Shows the server's text on the note's row, where all of the note is sent. Offered to an open editor as any row from outside is. */
export async function showWhenAllSent(noteId: string): Promise<void> {
  const answer = answered.get(noteId);
  // (unreadable now: the next round or sync brings it)
  if (!answer || !await allSent(noteId).catch(() => false) || answered.get(noteId) !== answer) return;
  answered.delete(noteId);
  const row = getNode(noteId);
  // (a sync brought a newer text meanwhile)
  if (!row || row.markdown === answer.markdown || Date.parse(row.updated_at ?? "") > answer.at) return;
  setData((data) => withNoteText(data, noteId, answer.markdown));
  applyRemoteNode(getNode(noteId) ?? null);
}
