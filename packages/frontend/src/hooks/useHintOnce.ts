// A hint shown once per account, on whichever device meets it first.
//
//   const { show, markSeen } = useHintOnce("hashtag-to-scope");
//   if (show) …render the hint; call markSeen() when it is shown or closed.
//
// `show` is false until this page has the server's list (or, offline, this
// device's copy), so a hint another device already showed never shows again.
// Marking is written to this device at once and to the server when it can be
// reached (lib/hintsSeenStore).
//
// `legacy` is the device flag the hint used before it was per account. A flag
// of "1" means it was already seen: it is carried into the account list once
// and the old key removed, so a hint someone closed does not return. Without
// an account to write to (before sign-in) the flag is only read.
//
// While the database waits for another device's notes (lib/data
// reads.workspace.waitingForJoin), a mark is kept on this device only
// (PREFS.hintsHeldForJoin): written to the server it would make the database
// "used" and the join would be refused, though the person wrote nothing. It is
// moved into the account's list the first time a hint mounts and the database
// no longer waits.

import { isBrowserOnline, reads } from "../lib/data";
import { useCallback, useEffect, useState } from "react";
import { getPref, getPrefJson, removePref, setPrefJson, PREFS, type Pref } from "../lib/prefs";
import { hintsSeenBound, hintsSeenStore } from "../lib/hintsSeenStore";
import { useSyncedPref } from "../lib/syncedPrefStore";

const heldForJoin = (): string[] => {
  const held = getPrefJson(PREFS.hintsHeldForJoin);
  return Array.isArray(held) ? held.filter((x): x is string => typeof x === "string") : [];
};

const saveSeen = (ids: readonly string[]) => {
  const now = hintsSeenStore.get().value ?? [];
  const added = ids.filter((x) => !now.includes(x));
  if (added.length > 0) hintsSeenStore.save([...now, ...added]);
};

/** Move this device's held marks into the account's list, unless the database (still) waits for another device's notes. */
const moveHeldUnlessWaiting = () => {
  void reads.workspace.waitingForJoin().then((waiting) => {
    const held = heldForJoin();
    if (waiting || held.length === 0) return;
    saveSeen(held);
    removePref(PREFS.hintsHeldForJoin);
  });
};

export function useHintOnce(id: string, legacy?: Pref): { show: boolean; markSeen: () => void } {
  const { value, settled } = useSyncedPref(hintsSeenStore, hintsSeenBound);
  const bound = hintsSeenBound();
  const legacySeen = legacy ? getPref(legacy) === "1" : false;
  const listed = value?.includes(id) ?? false;
  const [markedHere, setMarkedHere] = useState(false);

  // Held on this device at once (so the hint is gone everywhere on this page), then moved to the account unless the database waits.
  const markSeen = useCallback(() => {
    setMarkedHere(true);
    if (!hintsSeenBound()) { saveSeen([id]); return; }
    const held = heldForJoin();
    if (!held.includes(id)) setPrefJson(PREFS.hintsHeldForJoin, [...held, id]);
    moveHeldUnlessWaiting();
  }, [id]);

  // Marks held while the database waited (or before the move finished): move them once it no longer waits.
  useEffect(() => {
    if (bound && heldForJoin().length > 0) moveHeldUnlessWaiting();
  }, [bound]);

  useEffect(() => {
    if (!legacy || !bound || getPref(legacy) === null) return;
    if (legacySeen) markSeen();
    removePref(legacy);
  }, [legacy, bound, legacySeen, markSeen]);

  // Known = this page heard the server's list. A copy kept on this device may
  // be older than another device's (it marked the hint since), so it only
  // decides while offline. Before an account is bound (sign-in, tests) the
  // list lives in memory only and is taken as is.
  const offline = !isBrowserOnline();
  const known = !bound || settled || (offline && value !== null);
  const held = markedHere || heldForJoin().includes(id);
  return { show: known && !listed && !legacySeen && !held, markSeen };
}

