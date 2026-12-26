// A change kept on this device before its write is made (docs/architecture/note-writes.md「筆跡：抬筆就記下」), and what an
// earlier page left of one. The handwriting surfaces make one, and so does a note's draft while it is typed
// (draftJournal.ts); a boot takes in the copies left (writeQueue's adoption, only where one was made), so this is not in
// the boot JS.
import { replacePendingWrite, clearPendingWrite, takeBackPendingWrite, getPendingWrites, getRejectedWrites } from "../localDb";
import { setLocalCopyUnavailable } from "../localCopyStatus";
import { keyedPref, keyedPrefIds } from "../keyedPrefs";
import { PREFS, getPrefJson, removePref, setPrefJson } from "../prefs";
import { randomUUID } from "../uuid";
import { markTyping } from "../typingMarks";
import { sendingElsewhere, stopSendingHere } from "./sendingHere";
import { settleUnconfirmed } from "./syncStatus";
import { thisPageLife } from "./writeRecovery";
import { classifyWriteFailure } from "./writeErrors";
import { enqueue, inRowOrder, keptRows, recordWrite, type WriteMethod, type WriteRequest } from "./writeQueue";

/** Kept rows an earlier page life copied at pen-up (keepUnsentWrite's `hold`) whose queue row it never wrote, queued under
 *  their keys. After the recovery entries (writeQueue's adoption): a save left on the way out under the same key holds more,
 *  and the queue takes one row per key. A key another live tab holds is that tab's to write. */
export async function adoptKeptWrites(): Promise<void> {
  const left = keptHeld().filter(({ entry }) => entry.life !== thisPageLife());
  if (!left.length) return;
  // Read now: the recovery entries may have just been queued under the same keys.
  const rows = await getPendingWrites().catch(() => null);
  const refused = await getRejectedWrites().catch(() => null);
  if (!rows || !refused) return;
  const elsewhere = await sendingElsewhere().catch(() => new Set<string>());
  for (const { idemKey, entry } of left) {
    // Refused under this key: the server said no to it; the copy is not a way round that.
    if (refused.some((write) => write.idem_key === idemKey)) { letGoKept(idemKey, Infinity); continue; }
    if (elsewhere.has(idemKey)) continue;
    const row = rows.find((write) => write.idem_key === idemKey);
    try {
      if (!row) await enqueue({ method: entry.method, path: entry.path, body: entry.body, idemKey });
      // Both made from nothing: each holds every stroke kept since the change's last save, so the later one holds the
      // earlier one's strokes and more, and is the longer. Only a copy that holds more replaces the row: a copy left
      // behind while a newer version reached the row (its own copy refused by storage, or the page gone before the copy
      // was let go) must not take strokes out of it. A row the change's save rewrote (not made from nothing) holds
      // everything kept before it and stays.
      else if (madeFromNothing(row.body) && (entry.body ?? "").length > (row.body ?? "").length) {
        await replacePendingWrite(entry.method, entry.path, entry.body, idemKey);
      }
    } catch { return; /* stays held for the next page life */ }
    letGoKept(idemKey, Infinity);
  }
}
/** A kept row's request: a save made from nothing (`base_value` ""), as keepUnsentWrite's callers make it. */
function madeFromNothing(body: string | null): boolean {
  try { return (JSON.parse(body ?? "null") as { base_value?: unknown } | null)?.base_value === ""; } catch { return false; }
}

type HeldKept = { method: WriteMethod; path: string; body: string | null; life: string; v: number };
/** The synchronous copies of kept rows (PREFS.keptWrites, one keyed entry per row key: a tab writes only its own). */
function keptHeld(): Array<{ idemKey: string; entry: HeldKept }> {
  return keyedPrefIds(PREFS.keptWrites).flatMap((idemKey) => {
    const entry = keptEntry(idemKey);
    return entry ? [{ idemKey, entry }] : [];
  });
}
function keptEntry(idemKey: string): HeldKept | null {
  const raw = getPrefJson(keyedPref(PREFS.keptWrites, idemKey));
  return raw && typeof raw === "object" ? raw as HeldKept : null;
}
/** What all copies together may hold (characters): a row holds at most about 32 KB of strokes (KEPT_ROW_MAX_CHARS) and a
 *  copy lives only until its row is written, so this is reached only when the queue has stopped taking rows (its storage
 *  broken while localStorage still works). Past it a copy is refused like a full disk, and the person is told. */
const KEPT_COPIES_MAX_CHARS = 1_500_000;
/** Copy a kept row's request now, in the caller's event handler: it outlasts the page however it ends (localStorage),
 *  while the queue row is still on its way. The copy's version, or 0 when storage cannot take it. */
function holdKept(idemKey: string, request: WriteRequest, v: number): number {
  const others = keptHeld().reduce((sum, held) => sum + (held.idemKey === idemKey ? 0 : held.entry.body?.length ?? 0), 0);
  if (others + (request.body?.length ?? 0) > KEPT_COPIES_MAX_CHARS) return 0;
  const entry: HeldKept = { method: request.method, path: request.path, body: request.body, life: thisPageLife(), v };
  // The mark first: a boot looks for copies only where it is set (writeQueue's adoption).
  return setPrefJson(PREFS.keptMade, true) && setPrefJson(keyedPref(PREFS.keptWrites, idemKey), entry) ? v : 0;
}
/** The queue row holds the copy's content (version `v` or later), or the write has its answer: the copy goes. */
function letGoKept(idemKey: string, v: number): void {
  const entry = keptEntry(idemKey);
  if (!entry || entry.v > v) return;
  removePref(keyedPref(PREFS.keptWrites, idemKey));
}

/** A change kept on this device before its write is made (docs/architecture/note-writes.md「筆跡：抬筆就記下」).
 *  Its queue row is recorded now, under the key its write will be sent with, like any save's row (recordWrite); unlike a
 *  save's, nothing sends it while this page lives (its write lock keeps every drain off it). Until the write is made the
 *  owner keeps the row current (`rewrite`: the same key, the newer request, one journal record); the write is then made
 *  under `idemKey` (it finds its row already there) and `release()` lets go of the kept share of the lock. If the page
 *  dies first, its locks go with it and the next drain sends the row under that key: the server answers a second arrival
 *  of the key from its record, so a write that also left the page (a keepalive save) is never applied twice.
 *  `drop()` takes the row out when no write follows (the change came back to what the server holds).
 *  `recorded`/`rewrite` resolve false when storage could not take the row (then only the page holds the change). */
export type KeptWrite = {
  idemKey: string;
  recorded: Promise<boolean>;
  /** The row's newer content, copied at once (`hold`) and written into the row after the writes before it. `asSave`: the
   *  change's own save (it holds everything kept before it); not copied: its page's exit protection covers it. */
  rewrite(request: WriteRequest, options?: { asSave?: boolean }): Promise<boolean>;
  /** Only the synchronous copy of newer content (a write into the row is still on its way: the caller writes it next). */
  hold(request: WriteRequest): void;
  /** The write made under this key has its answer (the server took or refused it) or its own durable row: the copy goes. */
  answered(): void;
  release(): void;
  /** The row is no longer text being typed: it is (or waits as) the note's save, and shows like any queued text. */
  saving(): void;
  /** `write` is the change's save, made under `idemKey`: the copy and the kept share of the lock go once it has an
   *  outcome (accepted, or queued: its row is durable; or refused). */
  follow(write: Promise<unknown>): void;
  drop(): Promise<void>;
};
/** `copy: false`: no synchronous copy (a note's typed text: a body can be 1 MB and is rewritten every few tens of milliseconds while typing), the
 *  queue row alone; the synchronous copy is for strokes of at most one row's size. `typing`: the row holds text still being
 *  typed, not shown from the queue while this page lives (lib/typingMarks.ts), until `saving`. */
export function keepUnsentWrite(request: WriteRequest, { copy = true, typing = false } = {}): KeptWrite {
  const idemKey = randomUUID();
  // Before the row is written, so no read finds the row unmarked.
  let unmark = typing ? markTyping(idemKey) : null;
  const saving = () => { unmark?.(); unmark = null; };
  // Storage could not take it: until the queue row is written only this page holds the change. The person is told the
  // way any copy this device could not save is told (the device notice, with its retry); the change still goes with its
  // save as before. Told at once when the copy is refused: the queue row may be stuck rather than refused, and then
  // nothing else would say so.
  const told = (kept: boolean) => { if (!kept) setLocalCopyUnavailable(true); return kept; };
  // In the caller's handler, before anything waits: the queue row below waits for every write recorded before it (and
  // for the worker), and a page that ends meanwhile would take the strokes with it.
  // Each copy of this row has a higher version than the one before (one key, one owner).
  let version = 1;
  let heldAt = copy ? holdKept(idemKey, request, version) : 0;
  if (copy && !heldAt) told(false);
  // A refused copy keeps the version of the last copy taken: the row write that follows holds that copy's strokes and
  // more, so once it is durable the older copy goes too, and never outlives a row that holds more than it.
  const hold = (next: WriteRequest) => { if (copy) heldAt = holdKept(idemKey, next, ++version) || (told(false), heldAt); };
  const durable = (v: number) => (ok: boolean) => { if (ok) letGoKept(idemKey, v); return ok; };
  // recordWrite takes this key's kept share of its write lock; release (or drop) gives it back.
  const recorded = recordWrite({ ...request, idemKey }, { keptRow: true }).then(durable(heldAt));
  void recorded.then(told);
  let latest: Promise<boolean> = recorded;
  keptRows.set(idemKey, latest);
  let released = false;
  const release = () => { if (!released) { released = true; saving(); keptRows.delete(idemKey); stopSendingHere(idemKey); } };
  const rewrite = (next: WriteRequest, { asSave = false } = {}): Promise<boolean> => {
    if (!asSave) hold(next);
    const v = asSave ? Infinity : heldAt;
    // On the same chain as every row (recordWrite's order): the write's own record, made after this, finds it current.
    const done = inRowOrder(async () => {
      try { await replacePendingWrite(next.method, next.path, next.body, idemKey); }
      catch (error) {
        // A row with a whole earlier form (a typed note) must not stay under the key of the save: the queue takes one
        // row per key, so the save's own row would be dropped for it. Strokes (`copy`) stay: they are only additions.
        if (asSave && !copy) await takeBackPendingWrite(idemKey);
        throw error;
      }
      return true;
    }).catch(() => false).then(durable(v)).then(told);
    latest = done;
    keptRows.set(idemKey, done);
    return done;
  };
  let dropping: Promise<void> | null = null;
  const drop = () => dropping ??= latest.catch(() => {}).then(async () => {
    try { await clearPendingWrite(0, idemKey); letGoKept(idemKey, Infinity); settleUnconfirmed(idemKey); }
    catch { /* left to the queue: sent once, under its key */ }
    finally { release(); }
  });
  const answered = () => letGoKept(idemKey, Infinity);
  const follow = (write: Promise<unknown>) => {
    void write.then(() => { answered(); release(); }, (error: unknown) => {
      if (classifyWriteFailure(error) === "rejected") answered();
      release();
    });
  };
  return { idemKey, recorded, rewrite, hold, answered, release, saving, follow, drop };
}
