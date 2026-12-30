// What a page that goes away leaves behind, and its end.
//
// What it had to save is in two places written synchronously: its recovery entries, made on the way out
// (writeRecovery.ts `adoptable`), and the copies of pen strokes made at pen-up (PREFS.keptWrites, written by
// keptWrites.ts). A queue row under the same key may hold an earlier, shorter form (typed text, pen strokes) whose
// rewrite the page did not live to finish. The server answers every later request under a key as a repeat of the first,
// so the later form is the one that goes out: the queue asks here when it takes the entries over (leftByEarlierPages)
// and again as it picks a row to send (leftFormOf), since that takeover may not have been able to read the queue, or the
// other page may have ended since.
import { reloadPage } from "../api";
import { keyedPref, keyedPrefIds } from "../keyedPrefs";
import { endLocalCopyWithPage, type PendingWrite } from "../localDb";
import { onPageCached } from "../pageHide";
import { PREFS, getPref, getPrefJson, removePref } from "../prefs";
import { isTemporarySession } from "../temporarySession";
import { stopAllSendingHere } from "./sendingHere";
import type { WriteMethod } from "./writeQueue";
import { adoptable, getRecoveryWrites, removeRecoveryWrite, thisPageLife, type LostWrite } from "./writeRecovery";

/** The writes earlier pages left on their way out, in the order they were made: this page may send them itself. */
export function leftByEarlierPages(kept = getRecoveryWrites()): LostWrite[] {
  return kept.filter((write) => !write.rejection && !write.unpersisted && write.idemKey && adoptable(write));
}

export type KeptCopy = { method: WriteMethod; path: string; body: string | null; life: string; v: number };
export function keptCopy(idemKey: string): KeptCopy | null {
  const raw = getPrefJson(keyedPref(PREFS.keptWrites, idemKey));
  return raw && typeof raw === "object" ? raw as KeptCopy : null;
}
/** The pen-up copies stored now (one keyed entry per row key: a tab writes only its own). */
export function keptCopies(): Array<{ idemKey: string; entry: KeptCopy }> {
  return keyedPrefIds(PREFS.keptWrites).flatMap((idemKey) => {
    const entry = keptCopy(idemKey);
    return entry ? [{ idemKey, entry }] : [];
  });
}
export function dropKeptCopy(idemKey: string): void { removePref(keyedPref(PREFS.keptWrites, idemKey)); }

/** Whether a pen-up copy holds more than the row under its key. Both made from nothing (`base_value` "", as
 *  keepUnsentWrite's callers make them): each holds every stroke kept since the change's last save, so the later one holds
 *  the earlier one's strokes and more, and is the longer. Only a copy that holds more replaces the row: a copy left behind
 *  while a newer version reached the row (its own copy refused by storage, or the page gone before the copy was let go)
 *  must not take strokes out of it. A row the change's save rewrote (not made from nothing) holds everything kept before
 *  it and stays. */
export function holdsMoreThan(copy: KeptCopy, row: Pick<PendingWrite, "body">): boolean {
  let base: unknown;
  try { base = (JSON.parse(row.body ?? "null") as { base_value?: unknown } | null)?.base_value; } catch { return false; }
  return base === "" && (copy.body ?? "").length > (row.body ?? "").length;
}

/** The later form of a queue row, and `taken`: the earlier page's own record of it goes, once the server has answered. */
type LeftForm = { method: WriteMethod; path: string; body: string | null; taken(): Promise<void> };

/** The later form of `row` that an earlier page left, or undefined when the row is current. A recovery entry under the key
 *  answers alone (a save holds everything kept before it); else the pen-up copy. So does a refused form the local copy has
 *  not taken yet: its row may still hold the earlier one, which must not be sent instead. Two creations under one key
 *  (the day's note) are both meant: the first stays. */
export function leftFormOf(row: Pick<PendingWrite, "idem_key" | "body">, kept = getRecoveryWrites()): LeftForm | undefined {
  const refused = kept.find((write) => write.rejection && write.unpersisted && write.idemKey === row.idem_key);
  const entry = (row.idem_key && refused) || leftByEarlierPages(kept).find((write) => write.idemKey === row.idem_key);
  if (entry) {
    if (entry.method === "POST" || entry.body === row.body) return undefined;
    return { method: entry.method, path: entry.path, body: entry.body, taken: () => removeRecoveryWrite(entry.id) };
  }
  const key = row.idem_key;
  const copy = key && getPref(PREFS.keptMade) ? keptCopy(key) : null;
  if (!key || !copy || copy.life === thisPageLife() || !holdsMoreThan(copy, row)) return undefined;
  return { method: copy.method, path: copy.path, body: copy.body, taken: async () => dropKeptCopy(key) };
}

/** A page put into the back/forward cache is over, as if closed, and is opened anew if it comes back: WebKit keeps a
 *  cached page's IndexedDB transaction open (the whole-copy save that leaving starts), and the next page then cannot
 *  open the local copy, so what was typed just before is not sent. Its write locks go too (sendingHere.ts). A temporary
 *  session keeps its page whole: its copy is only in memory (docs/architecture/browser-app.md §3). Called once, as the
 *  workspace loads (components/BuilderWorkspace.tsx). */
export function endPageInBackForwardCache(): void {
  onPageCached({
    leave: () => { if (!isTemporarySession()) { stopAllSendingHere(); endLocalCopyWithPage(); } },
    back: () => { if (!isTemporarySession()) reloadPage(); },
  });
}
