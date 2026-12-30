// Where new day notes go (the 日記 module's one setting): the id of the note
// they are started under, kept per account (lib/accountPrefCore, pref key
// "dayNoteParent") so it follows the person to every device. null is the
// personal space's top level. The id is not checked here: lib/data/dayNotes
// usableDayNoteParent treats a note that is gone, hidden or in another space
// as the top level, without clearing the choice.
//
// Lives in lib/data (not beside navLayoutStore) because dayNotes uses it.
//
// This used to be a plain local pref (PREFS.dayNoteParent, this device only):
// the factory's `legacy` moves a value still there into the account once.

import { createAccountPrefOver } from "../accountPrefCore";
import { PREFS } from "../prefs";
import { accountPrefWriter } from "./accountPrefWriter";
import { reads } from "./reads";

/** A stored value read back, or null when it is not a note id. */
export function parseDayNoteParent(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 64 ? value : null;
}

const dataIo = { read: (key: string) => reads.people.myPref<unknown>(key), save: accountPrefWriter.save };

export const dayNoteParentPref = createAccountPrefOver<string>(dataIo, {
  serverKey: "dayNoteParent",
  follows: "account", // where day notes go: about their notes, not the screen
  copy: PREFS.dayNoteParentCopy,
  parse: parseDayNoteParent,
  legacy: { pref: PREFS.dayNoteParent, parse: parseDayNoteParent },
});

export const dayNoteParentStore = dayNoteParentPref.store;

export const MAX_PARENTS_BEFORE = 32;

function parseParentsBefore(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((id): id is string => parseDayNoteParent(id) !== null).slice(-MAX_PARENTS_BEFORE) : null;
}

/** The notes the setting above named before (written by dayNotes.dayNoteParentSetting.set): without them a diary
 *  started under an earlier choice looks the same as one a person filed. */
export const dayNoteParentsBeforePref = createAccountPrefOver<string[]>(dataIo, {
  serverKey: "dayNoteParentsBefore",
  follows: "account",
  copy: PREFS.dayNoteParentsBeforeCopy,
  parse: parseParentsBefore,
  merge: (theirs, mine) => [...new Set([...(theirs ?? []), ...mine])].slice(-MAX_PARENTS_BEFORE),
});

export const dayNoteParentsBeforeStore = dayNoteParentsBeforePref.store;

export const useDayNoteParentsBefore = dayNoteParentsBeforePref.useValue;

/** The parent note id and a way to change it (lib/syncedPrefStore useSyncedPref). */
export const useDayNoteParent = dayNoteParentPref.useValue;
