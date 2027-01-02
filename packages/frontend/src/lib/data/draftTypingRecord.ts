// The part of the editor's typing (draftTyping.ts) that needs this device's record of it: opening the record and sending what is in
// it. Loaded with the draft and not at boot, as the record (typingRecord.ts) and the sender (typingSender.ts) it brings are.

import { hostCan } from "../hostCapabilities";
import type { Editor, TypingCore } from "./draftTyping";
import { lines } from "./typingDue";
import { leavingBeforeOpen, openTyping, unsentScreens } from "./typingRecord";
import { typingSender, type TypingOutcome } from "./typingSender";
import { flushPendingWrites, queueTypingDue } from "./writeQueue";

/** The editor takes the record's text, between compositions. */
function converge(core: TypingCore, noteId: string, editor: Editor): void {
  if (core.editorOf(noteId) !== editor || !editor.session) return;
  const text = lines(editor.session.text);
  if (text === editor.shown) return;
  const busy = core.seam.composing(noteId);
  if (busy) { void busy.then(() => converge(core, noteId, editor)); return; }
  editor.shown = text;
  core.seam.show(noteId, text);
}

function told(core: TypingCore, noteId: string, editor: Editor, outcome: TypingOutcome): void {
  // the editor left while this was on its way: what the note shows now may lack these words, and is not said to be the server's text
  if (core.editorOf(noteId) !== editor) return;
  if (outcome === "queued") return core.mark(noteId, editor, "queued");
  if (outcome === "rejected") editor.refusals++;
  // (words still unsent, typed here on another record than a refused one, keep the status they have until they are sent)
  if (!editor.session || editor.session.unsent) return;
  core.mark(noteId, editor, "saved");
  // (a refusal is not the server taking anything: only the card has those words)
  if (outcome === "saved") core.seam.stored(noteId, editor.session.text);
}

/** Lays what the records of gone pages hold unsent, and forgets the notes that have nothing unsent any more. */
async function relay(core: TypingCore): Promise<void> {
  if (core.reading) return;
  core.reading = true;
  try {
    const screens = await unsentScreens();
    for (const [id, note] of core.held) if (!screens.has(id) && !note.editor && !note.left) note.laid = undefined;
    for (const [id, text] of screens) if (!core.editorOf(id)) core.lay(id, lines(text));
  } catch (error) {
    core.relayed = false;
    throw error;
  } finally { core.reading = false; }
}

/** The store's rows changed: unsent words are laid on them again. */
export async function rowsChanged(core: TypingCore): Promise<void> {
  // the first rows of the page: what an earlier one left unsent is not on them yet
  if (!core.relayed) { core.relayed = true; return relay(core); }
  for (const [noteId, note] of core.held) if (note.laid !== undefined && !note.editor && core.seam.differs(noteId, note.laid)) return relay(core);
}

export async function openRecord(core: TypingCore, noteId: string, editor: Editor, text: string, day: string, after: Promise<void>): Promise<void> {
  if (!editor.session && !editor.givenBack) {
    try { editor.leaving = leavingBeforeOpen(noteId, day); }
    catch (error) { console.warn("[onden] typing cannot be kept for a leaving page yet", error); }
  }
  await after;
  if (editor.givenBack) return;
  const attempt = () => openTyping(noteId, { text, day, resume: editor.resume });
  const session = await attempt().catch(attempt);
  if (editor.givenBack) { await session.close(); return; }
  editor.session = session;
  editor.converge = () => converge(core, noteId, editor);
  const left = session.unsent;
  // (one by one: the record may hold another text, and one change from the first to the last would also carry what lies between)
  editor.early.splice(0).reduce((before, after) => { session.typed(before, after); return after; }, editor.start);
  await session.written();
  if (editor.givenBack) { await session.close(); return; }
  // (the record holds them now: the note is no longer one of those typed on text nothing holds)
  const note = core.held.get(noteId)!;
  note.unrecorded.delete(editor);
  if (session.onDevice) note.base = undefined;
  editor.leaving?.drop();
  // the editor left while the record opened: what was typed is in it now, and closing it is `leave`'s
  if (core.editorOf(noteId) !== editor) return;
  editor.unregister = typingSender.editorOpened(noteId, {
    session, show: editor.converge, told: (outcome) => told(core, noteId, editor, outcome),
    pace: {
      holds: () => editor.asks === editor.answered && session.unsent,
      taking: () => { const asks = editor.asks; return () => { editor.answered = asks; }; },
    },
  });
  // (the open editor's record shows the note: what a closed one had is not shown from here any more)
  note.left = undefined;
  editor.converge();
  // words an earlier page left (what was typed while this one opened has its own wait, as any key has)
  if (left) void deliver(core, noteId, editor);
}

/** Nothing of the note is sent until `done`: an editor of it is opening. */
export function holdSends(noteId: string, done: Promise<unknown>): void { typingSender.editorComing(noteId, done); }

/** Has the note's recorded words sent: now, or by the queue's row for them. */
export async function sendOut(noteId: string): Promise<void> {
  if (hostCan("deviceSync")) await typingSender.send(noteId);
  else await queueTypingDue(noteId, { andSend: true });
}

export async function deliver(core: TypingCore, noteId: string, editor: Editor): Promise<void> {
  editor.asks += 1;
  await editor.opening;
  const { session } = editor;
  if (!session || editor.givenBack) return;
  await session.written();
  if (!session.unsent) { core.mark(noteId, editor, "saved"); return; }
  core.mark(noteId, editor, !session.onDevice ? "unsaved" : core.seam.online() ? "saving" : "queued");
  if (session.onDevice && core.editorOf(noteId) === editor) core.lay(noteId, editor.shown);
  await sendOut(noteId);
}

/** Closes the record of an editor that left; true where it holds words still to be sent. */
export async function closeRecord(editor: Editor): Promise<boolean> {
  const { session } = editor;
  if (!session) return false;
  const { unsent } = session;
  // (this page's sender no longer offers it: the next delivery takes the closed record in)
  editor.unregister?.();
  await session.close();
  return unsent;
}

/** `draftTyping.settle`'s answer, once what is typed was delivered. */
export async function settled(editor: Editor): Promise<{ ok: boolean; text: string }> {
  // (with a queue, the row's turn comes after the writes made before it: wait for that round)
  if (!hostCan("deviceSync")) await flushPendingWrites().catch(() => {});
  const { session, shown } = editor;
  if (!session) return { ok: shown === editor.start, text: shown };
  const kept = session.onDevice && !hostCan("deviceSync");
  return { ok: !session.unsent || kept, text: shown };
}
