// The order saves were handed over in: the ONE place that stamps a save and compares two. A new stamp is later than
// every stamp already kept, whatever the clock says: a clock can be set back between two page loads, and two tabs of one
// browser can read different times (a page clock that stood still while the machine slept).
//
// Neither a row's number (a refused save that had no queue row gets a new, higher one; each tab numbers its own rows),
// its place in the queue (`made_at`: a row written late, after its send failed, is placed after saves handed over after
// it) nor the time of a refusal (the app refuses some saves at once, while an earlier one is still on the wire) says
// which save came first. So every record of a save carries `handed_at`, the moment it was handed over (microseconds
// since 1970): the queue row, the refused row, the recovery entry in browser storage. `handOf` reads it.
//
// A record of a build without `handed_at` says nothing about when its save was handed over: its `made_at` is its place in
// the queue, not that. A save's base is followed through such records in the
// order given, and by their text alone where that ends on a refused one. A queued row without it is compared
// with the dated records by their place in the queue, the one thing both builds write: an older build runs before this
// one, and also after it when a deploy is rolled back (writeRecovery.withoutRefusedBase).
//
// The clock only seeds the number. Its highest value is kept in browser storage, which every tab of this browser reads
// at once, also while leaving the page. What that mark does not cover (a record of a build without it, a mark storage
// would not take) is counted when the record is read (`seenSaves`, called where stored records enter the page:
// lib/localDb, lib/data/writeRecovery).

import { registerModuleState } from "./moduleState";
import { getPref, PREFS, setPref } from "./prefs";

let newest = 0;

/** A stamp later than every one made or read in this browser, even if the clock steps back. */
function saveStamp(): number {
  const now = typeof performance === "undefined" ? Date.now() * 1000 : Math.floor((performance.timeOrigin + performance.now()) * 1000);
  newest = Math.max(newest + 1, (Number(getPref(PREFS.saveStampMark)) || 0) + 1, now);
  setPref(PREFS.saveStampMark, String(newest));
  return newest;
}

/** What a record of a save says about when it was handed over. */
export type SaveRecord = { handed_at?: number | null };

/** When the save of a stored record was handed over; undefined when the record says nothing (an older build's).
 *  `inSaveOrder` puts such records first, in the order given. */
export function handOf(record: SaveRecord): number | undefined {
  return record.handed_at ?? undefined;
}

/** Stored records of saves the page has just read: what is stamped from now on comes after them. */
export function seenSaves<T extends SaveRecord>(records: T[]): T[] {
  for (const record of records) newest = Math.max(newest, handOf(record) ?? 0);
  return records;
}

/** How many saves' stamps are remembered; a key is asked about again only while its write is under way. */
const REMEMBERED = 2000;
const stamps = new Map<string, number>();
registerModuleState({ name: "saveOrder.stamps", scope: "page", clear: () => stamps.clear() });

/** When the save of `idemKey` was handed over: stamped at the first call, the same ever after. `recorded`: what a record
 *  kept by an earlier page says. */
export function handedAt(idemKey: string | null | undefined, recorded?: number): number {
  if (!idemKey) return recorded ?? saveStamp();
  const at = recorded ?? stamps.get(idemKey) ?? saveStamp();
  stamps.set(idemKey, at);
  if (stamps.size > REMEMBERED) stamps.delete(stamps.keys().next().value!);
  return at;
}

/** The stamp of a save this page handed over; undefined when it has none. Never stamps. */
export function saveStampOf(idemKey: string | null | undefined): number | undefined {
  return idemKey ? stamps.get(idemKey) : undefined;
}

/** The records of saves, the earliest handed over first. */
export function inSaveOrder<T extends SaveRecord>(records: readonly T[]): T[] {
  return [...records].sort((a, b) => (handOf(a) ?? 0) - (handOf(b) ?? 0));
}
