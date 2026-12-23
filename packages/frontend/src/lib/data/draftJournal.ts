// Typed text on this device soon after it is typed (docs/architecture/note-writes.md「打的字先留在這台裝置」).
//
// A note's draft lives in the editor's memory until its save is made (1.5 s after the last key, 5 s after the first
// unsent one: persistScheduler). A page ended in that window without a page event (a browser closed as a whole, a
// killed process, a tab the system took back), or with one whose work is cut off, loses what was typed, and the
// browser app's state says "saved" because its copy is of the notes, not of the editor. This journal closes it with
// what the app already has for a change kept before its write is made (keptWrites.ts, as the handwriting has): the
// draft's save request, as a row of the offline queue under the key the save will use, rewritten while the text grows.
// The row is what the save becomes (`take`), so nothing is sent twice and there is no second way back: a page that dies
// leaves the row in the queue, the next page sends it (the server merges it with what another device saved meanwhile;
// a refusal lands in the recovery panel like any refused save) and shows its text like any queued text.
//
//   draftJournal.typed(noteId, size, () => request)   // each key; `request` is read when the row is written
//   draftJournal.typed(noteId, size, () => request, true)  // typed back: the row holds removed text, so it goes now
//   draftJournal.keep(noteId, size, () => request)    // the save has to wait for an earlier one: the row is written now
//   const kept = draftJournal.take(noteId)            // the save is made: it is this row, in its last form
//   draftJournal.undurable()                          // typed text that no row holds yet
//
// Pages whose writes count on this device (hostCan("deviceSync")) have no queue, so no row: their text goes with its save.
// A page without Web Locks (plain http, an old browser) cannot keep another tab's drain off a row it is still rewriting:
// that tab would send the earlier text under the save's key and the server would drop the save as a repeat. So typing
// writes no row there; only a save that has to wait does (`keep`).
import { hostCan } from "../hostCapabilities";
import { tellUnkeptTypingBy } from "../localCopyStatus";
import { registerModuleState } from "../moduleState";
import { warnBeforeLeaving } from "../pageHide";
import { canHoldTabLock } from "../webLock";
import { draftKeepDelayMs } from "../persistScheduler";
import type { KeptWrite } from "./keptWrites";
import type { WriteRequest } from "./writeQueue";

type Entry = {
  kept: KeptWrite | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** The number of the newest text typed, and of the one the last row write took. */
  typed: number;
  taken: number;
  /** A row write is under way (one at a time per note). */
  writing: boolean;
  /** The newest text is to be written without waiting (`keep`, typed back): a write under way is followed at once. */
  urgent: boolean;
  /** The note's save waits for an earlier one: the row is that save's, not text being typed. */
  waiting: boolean;
  size: number;
  request: RowRequest;
};
/** The save as it would be sent now (`hasRow`: a row already holds an earlier form); null: there is nothing to save; false: it
 *  must not be queued (the app refuses it). */
type RowRequest = (hasRow: boolean) => WriteRequest | null | false;

const entries = new Map<string, Entry>();
/** Per note whose newest typed text no row holds yet: that text's number. */
const notKept = new Map<string, number>();
let typings = 0;
// Loaded with the first key (the editor is open, so the chunk is there well before the first row is due), not with the
// boot: only a page that is edited makes rows. lib/offlineWarmup fetches it too.
let loading: Promise<typeof import("./keptWrites")> | null = null;
// Notes whose row storage could not take: leaving now would lose their text, so the browser asks first.
const unkeepable = new Set<string>();
let stopWarning: (() => void) | null = null;

/** The row write of text number `typing` ended; `held`: storage took it. */
function rowEnded(noteId: string, typing: number | undefined, held: boolean): void {
  if (!held) {
    if (!notKept.has(noteId)) return; // its save was made meanwhile: that one's exit protection covers it
    unkeepable.add(noteId);
    stopWarning ??= warnBeforeLeaving(() => unkeepable.size > 0);
    return;
  }
  unkeepable.delete(noteId);
  // Text typed after this row's content was taken has no row yet.
  if (notKept.get(noteId) === typing) notKept.delete(noteId);
}

/** The text of `noteId` changed (`size`: its length, which sets how often a row may be written). `request` is called
 *  when the row is written, so the row holds the newest text and no key press copies it. */
function typed(noteId: string, size: number, request: RowRequest, now = false): void {
  const typing = ++typings;
  notKept.set(noteId, typing);
  if (hostCan("deviceSync")) return;
  loading ??= import("./keptWrites");
  const entry = entries.get(noteId) ?? { kept: null, timer: null, typed: typing, taken: 0, writing: false, urgent: false, waiting: false, size, request };
  entry.size = size; entry.request = request; entry.typed = typing;
  entries.set(noteId, entry);
  if (now) writeNow(noteId, entry);
  else arm(noteId, entry);
}

/** Write the newest text without waiting; a write under way does so when it ends. */
function writeNow(noteId: string, entry: Entry): void {
  if (entry.writing) { entry.urgent = true; return; }
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  void write(noteId, entry);
}

/** One row write at a time per note; the first key after one starts the next wait, which does not move with later keys. */
function arm(noteId: string, entry: Entry): void {
  if (entry.timer || entry.writing || entry.typed === entry.taken || !canHoldTabLock()) return;
  entry.timer = setTimeout(() => { entry.timer = null; void write(noteId, entry); }, draftKeepDelayMs(entry.size));
}

/** Put `request` in the note's row: rewrite the one there is, or make it. */
function putRow(module: typeof import("./keptWrites"), { kept, waiting }: Entry, request: WriteRequest): { kept: KeptWrite; held: Promise<boolean> } {
  if (kept) return { kept, held: kept.rewrite(request) };
  const made = module.keepUnsentWrite(request, { copy: false, typing: !waiting });
  return { kept: made, held: made.recorded };
}

async function write(noteId: string, entry: Entry): Promise<void> {
  entry.writing = true;
  try {
    const module = await loading!;
    // The save was made (or the draft dropped) while the module loaded: its row is the save's now.
    if (entries.get(noteId) !== entry) return;
    entry.taken = entry.typed;
    entry.urgent = false;
    const request = entry.request(entry.kept !== null);
    let held = request !== false;
    if (request === null) {
      const kept = entry.kept;
      entry.kept = null;
      await kept?.drop();
    } else if (request) {
      const row = putRow(module, entry, request);
      entry.kept = row.kept;
      held = await row.held;
    }
    rowEnded(noteId, entry.taken, held);
  } catch {
    // The module did not load: the next key asks again (not before); the text goes with its save.
    loading = null; entry.urgent = false; entry.taken = entry.typed;
  } finally {
    entry.writing = false;
    if (entries.get(noteId) === entry) (entry.urgent ? writeNow : arm)(noteId, entry);
  }
}

/** Like `typed`, but the row is written now instead of after the next wait. */
function keep(noteId: string, size: number, request: RowRequest): void {
  const before = entries.get(noteId);
  if (before) { before.waiting = true; before.kept?.saving(); }
  typed(noteId, size, request, true);
  const entry = entries.get(noteId);
  if (entry) entry.waiting = true; // before its write reads it: that waits for the module
}

/** The note's save is being made: the row kept for its text (null when none was made), now the save's to rewrite and settle. */
function take(noteId: string): KeptWrite | null {
  const entry = entries.get(noteId);
  entries.delete(noteId);
  if (entry?.timer) clearTimeout(entry.timer);
  entry?.kept?.saving();
  unkeepable.delete(noteId);
  notKept.delete(noteId);
  return entry?.kept ?? null;
}

/** The draft will not be saved as typed (a refused text lives in recovery, a restore replaced it): no row is kept for it. */
function drop(noteId: string): void {
  void take(noteId)?.drop();
}

/** Typed text that no row of the queue holds: the app must not say it is kept. */
function undurable(): boolean {
  return notKept.size > 0;
}

export const draftJournal = { typed, keep, take, drop, undurable };
tellUnkeptTypingBy(undurable);

registerModuleState({
  name: "draftJournal", scope: "page",
  clear: () => {
    for (const entry of entries.values()) if (entry.timer) clearTimeout(entry.timer);
    entries.clear(); notKept.clear(); unkeepable.clear(); loading = null;
    stopWarning?.(); stopWarning = null;
  },
});
