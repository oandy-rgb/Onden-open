// The one owner of sending typing this device recorded (typingRecord.ts) to the server: which note's turn it is is the write queue's
// (typingDue.ts), what to send is asked of the record at that moment, and every answer ends somewhere: taken, sent again later (the
// call throws as any queued write does), or the words in the recovery panel. A note does not have to be open.
//
//   await typingSender.queueDue();                          // the queue, before a drain: every note with words not sent has its row
//   await typingSender.send(noteId);                        // the queue, at that row. "held": a page that is still there has words
//   const close = typingSender.editorOpened(noteId, { session, show, pace });    // the editor: its own record is sent through it
//   await typingSender.noteTypingDue(noteId);               // the editor, after `session.written()`
//
// No Idempotency-Key is sent: the server knows what it has taken by the record's own marks, and a key replayed would answer without
// saying how far it got.

import { ApiError, api } from "../api";
import { getAccountStorageScope } from "../accountStorage";
import { getAppState, setData } from "../appStore";
import { hostCan } from "../hostCapabilities";
import { noteLocalWrite } from "../liveInvalidation";
import { t } from "../i18n";
import { todayId } from "../localDate";
import { registerModuleState } from "../moduleState";
import { randomUUID } from "../uuid";
import { withTabLock } from "../webLock";
import type { SavedTasks } from "@onden/contract";
import { carriedBy } from "./cardFate";
import { keepWordsAndTell } from "./keptWords";
import { forgetAnswer, showWhenAllSent } from "./sentNoteRow";
import { serverTruth } from "./serverTruthLoad";
import { withNoteText } from "./storeOps";
import { openTyping, strandedTyping, unsentTypingNotes, type TypingSend, type TypingSession } from "./typingRecord";
import { classifyWriteFailure, writeFailureMessage } from "./writeErrors";
import { WRITE_ATTEMPT_DEADLINE_MS, queueTypingDue } from "./writeQueue";
import { getRecoveryWrites, refreshRecoveryWrites, rememberPartlyInNote, removeRecoveryWrite, settleAcceptedSave } from "./writeRecovery";

/** What became of the latest delivery of an open editor's record: "saved" (the server has all of it; `session.text` is what to build
 *  on), "queued" (not sent now, tried again), "rejected" (refused: the words are in the recovery panel). */
export type TypingOutcome = "saved" | "queued" | "rejected";
/** The editor's say in when its words go. It asks for that itself (its pause, its longest wait, an operation). */
type TypingPace = {
  /** It has words it has not asked to have sent: they wait for it, whoever drains the queue. False with nothing to send. */
  holds(): boolean;
  /** A save is about to be made. The answer is called once it has left nothing of what was asked for. */
  taking(): () => void;
};
/** A note open in this page: its record, how to show a text the server made of it, and where its deliveries are told.
 *  Without `pace` nothing waits. */
type OpenEditor = { session: TypingSession; show: (markdown: string) => void; told?: (outcome: TypingOutcome) => void; pace?: TypingPace };
const editors = new Map<string, Set<OpenEditor>>();
/** Notes with a record of this page being opened or closed: its words are not where a delivery looks until that is done. */
const coming = new Map<string, Set<Promise<unknown>>>();
registerModuleState({ name: "typingSender.editors", scope: "page", clear: () => { editors.clear(); coming.clear(); } });

/** The same delivery offered again this often without getting anywhere is left for later. */
const SAME_SEND_TRIES = 3;

const pathOf = (noteId: string) => `/api/nodes/${noteId}`;

type Answer = { markdown: string; updated_at?: string; typing_taken?: { writer: string; n: number }; saved_tasks?: SavedTasks };
type Refusal = { code: "typing_unusable" | "typing_out_of_order"; waiting?: string[]; error: unknown };

/** What a failed send means for the record: a refusal of it, or (thrown again) nothing yet. A refusal that is not about the record
 *  (the note is gone, no permission, too large) ends it the same way as one that is. */
function refusalOf(error: unknown): Refusal {
  if (classifyWriteFailure(error) !== "rejected") throw error;
  const code = error instanceof ApiError && error.code === "typing_out_of_order" ? "typing_out_of_order" : "typing_unusable";
  return { code, waiting: (error as { body?: { waiting?: string[] } }).body?.waiting, error };
}

/** The note's text on the server now; `otherwise` where it cannot be read for good (the note is gone, or is not ours to read). */
async function textNow(noteId: string, otherwise: string): Promise<string> {
  try { return (await api<{ markdown: string }>(pathOf(noteId), { signal: AbortSignal.timeout(WRITE_ATTEMPT_DEADLINE_MS) })).markdown; }
  catch (error) {
    if (classifyWriteFailure(error) !== "rejected") throw error;
    return otherwise;
  }
}

/** The card of the record `writer`'s words. One record keeps one card: giving up again, after more was typed or on a later
 *  page, replaces it. */
const cardKeyOf = (writer: string) => `typing-lost-${writer}-`;

/** Removes the earlier cards of `writer`, once one holding `body` is there (it is stored first, so no moment has none). */
async function dropEarlierCards(writer: string, body: string): Promise<void> {
  await refreshRecoveryWrites();
  const cards = getRecoveryWrites();
  if (!cards.some((card) => card.body === body)) return;
  for (const card of cards) if (card.body !== body && card.idemKey?.startsWith(cardKeyOf(writer))) await removeRecoveryWrite(card.id);
}

/** Puts words that will not go into the note by themselves in the recovery panel and tells the person; resolves once they are kept. */
async function keep(noteId: string, lost: { writer: string; base: string; text: string }[], noteNow: string, { reason, shared, refusal }: Parameters<typeof keepWordsAndTell>[1]): Promise<void> {
  const kept = new Set<string>();
  const cards: { writer: string; body: string; idemKey: string }[] = [];
  for (const { writer, base, text } of lost) {
    // (records built on one another can hold the same text; a text typed back to its base has nothing to keep)
    if (text === base || kept.has(text)) continue;
    kept.add(text);
    const body = JSON.stringify({ markdown: text, base_markdown: base });
    // The same words again (a page closed before it dropped their record): the card they have, not a second one.
    await refreshRecoveryWrites();
    const idemKey = getRecoveryWrites().find((card) => card.body === body && card.idemKey?.startsWith(cardKeyOf(writer)))?.idemKey
      ?? cardKeyOf(writer) + randomUUID().slice(-12);
    // the card says so where the note already holds a line of these words
    if (carriedBy({ base, markdown: text }, { base, markdown: noteNow }) !== "not") rememberPartlyInNote([idemKey]);
    cards.push({ writer, body, idemKey });
  }
  await keepWordsAndTell(cards.map(({ body, idemKey }) => ({ method: "PATCH", path: pathOf(noteId), body, idemKey })), { reason, shared, refusal });
  for (const { writer, body } of cards) await dropEarlierCards(writer, body);
}

/** Gives the person everything `send` carried and what was built on it. False: the record changed meanwhile, ask again. "nothing": it
 *  had no words of theirs, and the note is shown as it is. */
async function giveUp(noteId: string, { session, show }: OpenEditor, send: TypingSend, refusal: Refusal, reason: string): Promise<false | "kept" | "nothing"> {
  const answer = await session.refused(send, refusal);
  if (!answer) return false;
  // (where nothing was refused, the server may not be answering: the words are kept against their own base)
  const current = refusal.error === undefined ? send.typing.record.base : await textNow(noteId, send.typing.record.base);
  if (answer.lost.length) await keep(noteId, answer.lost, current, { reason, shared: send.shared, refusal: refusal.error });
  const shown = answer.discard(current);
  if (shown === false) return false;
  if (shown !== null) show(shown);
  // no editor has the note open here: its row must not keep showing words the server refused
  if (refusal.error !== undefined && !editors.get(noteId)?.size) {
    forgetAnswer(noteId);
    setData((data) => withNoteText(data, noteId, current));
  }
  return answer.lost.length ? "kept" : "nothing";
}

async function patch(noteId: string, send: TypingSend): Promise<Answer> {
  const path = pathOf(noteId);
  const sent = { markdown: send.markdown, base_markdown: send.typing.record.base };
  noteLocalWrite();
  const before = getAppState().data;
  // (not sendWithDeadline: it turns a long text and its base into a patch, and a save with `typing` carries the whole text)
  const answer = await api<Answer>(path, { method: "PATCH", body: JSON.stringify({ ...sent, return_tasks: true, typing: send.typing }), signal: AbortSignal.timeout(WRITE_ATTEMPT_DEADLINE_MS) });
  noteLocalWrite();
  await settleAcceptedSave({ method: "PATCH", path, body: JSON.stringify(sent), idemKey: randomUUID() }, answer);
  if (answer.saved_tasks) {
    // (the save is taken either way; the next sync brings what this could not)
    try {
      const store = { get data() { return getAppState().data; }, setData };
      await (await serverTruth()).takeSavedTasks(store, noteId, before, answer.saved_tasks);
    } catch (error) { console.warn("[onden] the tasks of a taken save could not be shown yet", error); }
  }
  return answer;
}

/** Sends what `editor`'s record has to send, the oldest first. What the editor has not asked to have sent waits for it: a save brings a
 *  sync, which drains the queue, so sent by any drain every save would bring one more while the person types. `stop`: send nothing,
 *  give it all up. */
async function deliver(noteId: string, editor: OpenEditor, stop?: string): Promise<void> {
  let previous = "";
  let again = 0;
  let taken = false;
  for (;;) {
    const answered = editor.pace?.taking();
    const send = await editor.session.toSend();
    // (said only after a delivery of this call: with nothing to send, the record's text may be older than the note's)
    if (!send) { if (taken) editor.told?.("saved"); return; }
    if (stop === undefined && editor.pace?.holds()) return;
    const key = JSON.stringify(send);
    again = key === previous ? again + 1 : 0;
    previous = key;
    if (again >= SAME_SEND_TRIES) {
      // Unlike words another page holds, nothing else will send these: a failed attempt, so the queue tries again
      // and in the end shows its row as stuck. (Giving up, the record is changing under it: left for the next try.)
      if (stop !== undefined) return;
      throw new ApiError(503, JSON.stringify({ error: "typing_no_progress" }));
    }
    if (stop !== undefined) { await giveUp(noteId, editor, send, { code: "typing_unusable", error: undefined }, stop); continue; }
    let answer: Answer;
    try { answer = await patch(noteId, send); }
    catch (error) {
      let refusal: Refusal;
      try { refusal = refusalOf(error); }
      catch (retryable) { editor.told?.("queued"); throw retryable; }
      // (false: the record changed, or an earlier one is still to be sent: nothing is refused yet)
      const gave = await giveUp(noteId, editor, send, refusal, writeFailureMessage(error));
      if (gave) editor.told?.(gave === "kept" ? "rejected" : "saved");
      continue;
    }
    taken = true;
    const grew = editor.session.grownSince(send);
    const shown = editor.session.taken(send, { markdown: answer.markdown, typing_taken: answer.typing_taken, day: (answer.updated_at ?? todayId()).split("T")[0]! });
    if (shown !== null) editor.show(shown);
    // (the ask is answered once nothing is left of it; an earlier page's words can still be ahead of the editor's own)
    if (grew || !editor.session.unsent) answered?.();
    if (grew) return;
  }
}

/** The device would not give a record to send through: no answer of the server's, so no attempt of the queue's. */
class RecordUnavailable extends Error {}

/** Runs the delivery of `noteId` through the editors open here and then a record of its own, which takes in what gone pages left.
 *  One page at a time. */
function withRecords(noteId: string, stop?: string): Promise<void> {
  return withTabLock(`onden-typing-send:${getAccountStorageScope()}`, async () => {
    const closed = await openTyping(noteId, { text: "", day: todayId() }).catch((cause: unknown) => { throw new RecordUnavailable(undefined, { cause }); });
    try {
      for (const editor of [...(editors.get(noteId) ?? []), { session: closed, show: () => {} }]) await deliver(noteId, editor, stop);
      // (on the device before closing, or the close would keep a second copy of what this record took over)
      await closed.written();
    } finally { await closed.close(); }
    const stranded = await strandedTyping(noteId);
    if (!stranded.lost.length) return;
    await keep(noteId, stranded.lost, stop === undefined ? await textNow(noteId, "") : "", { reason: stop ?? t("This change was rejected") });
    stranded.kept();
  });
}

export const typingSender = {
  /** Sends the note's unsent typing. "held": some is left, with a page that is still there. "unreadable": this device cannot open
   *  or list the records now, so nothing was tried: the words stay, and nothing waits behind them. Throws as a queued write's
   *  send does. */
  async send(noteId: string): Promise<"done" | "held" | "unreadable"> {
    await Promise.allSettled(coming.get(noteId) ?? []);
    try { await withRecords(noteId); }
    catch (error) {
      if (!(error instanceof RecordUnavailable)) throw error;
      console.warn("[onden] the typing record could not be opened to send it", error.cause);
      return "unreadable";
    }
    await showWhenAllSent(noteId);
    const left = await unsentTypingNotes().catch(() => null);
    return left === null ? "unreadable" : left.includes(noteId) ? "held" : "done";
  },

  /** The note's typing will not be sent (its create was refused, or it could not be sent for a long time): to the person. */
  giveUp(noteId: string, reason: string): Promise<void> {
    return withRecords(noteId, reason);
  },

  /** Gives every note with words not sent yet its row in the queue (the queue's lane is the caller's). A page whose writes count on
   *  this device has no queue: they go to its backend now. */
  async queueDue(): Promise<void> {
    // one note's failure does not stop the others; the first is thrown once all were tried
    let failed: { error: unknown } | null = null;
    for (const noteId of await unsentTypingNotes()) {
      // (no row while the editor has them: a row would hold back the note's other writes until the editor asks)
      if ([...editors.get(noteId) ?? []].some((editor) => editor.pace?.holds())) continue;
      try {
        if (hostCan("deviceSync")) await typingSender.send(noteId);
        else await queueTypingDue(noteId);
      } catch (error) { failed ??= { error }; }
    }
    if (failed) throw failed.error;
  },

  /** The editor has words of `noteId` on the device to be sent. */
  async noteTypingDue(noteId: string): Promise<void> {
    if (hostCan("deviceSync")) { await typingSender.send(noteId); return; }
    await queueTypingDue(noteId, { andSend: true });
  },

  /** A record of the note is being opened or closed: a send of it waits for `done`. */
  editorComing(noteId: string, done: Promise<unknown>): void {
    const waits = coming.get(noteId) ?? new Set();
    coming.set(noteId, waits.add(done));
    void done.catch(() => {}).then(() => { waits.delete(done); });
  },

  editorOpened(noteId: string, editor: OpenEditor): () => void {
    const open = editors.get(noteId) ?? new Set();
    editors.set(noteId, open.add(editor));
    return () => { open.delete(editor); };
  },
};
