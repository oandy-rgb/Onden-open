// The 「這次更新」 changes this account has not seen yet (lib/whatsNew), and the
// way to mark them seen. Nothing until the account's "seen up to" is known (the
// server's, or this device's copy while offline), so a card another device
// already closed never flashes here.
//
// An account with nothing recorded yet is either brand new (its first look is
// at this build's list: nothing to show) or older than this build (it never
// saw the list: show it). Two instants tell which: when the account was created
// and when the running build was made (lib/buildTime, whatsNewText.createdWithThisBuild).
// A change's `date:` plays no part: it has no time zone, so comparing it with
// the creation day gave a new account the card whenever a note was dated
// "tomorrow" in some zone.

import { isBrowserOnline, reads } from "../lib/data";
import { useCallback, useEffect, useState } from "react";
import { authClient } from "../lib/auth-client";
import { changesSeenBound, changesSeenStore } from "../lib/changesSeenStore";
import { BUILT_AT_MS } from "../lib/buildTime";
import { useSyncedPref } from "../lib/syncedPrefStore";
import { createdWithThisBuild, unseenChanges, type Change } from "../lib/whatsNewText";

/** When this account was created (epoch ms), or null when the session can't say. */
async function accountCreatedAtMs(): Promise<number | null> {
  try {
    const created = (await authClient.getSession()).data?.user.createdAt;
    const ms = created ? new Date(created).getTime() : NaN;
    return Number.isFinite(ms) ? ms : null;
  } catch { return null; }
}

/** The bundled list (lib/whatsNew) loads on its own, once: its texts stay out of the boot JS. */
let bundled: Promise<readonly Change[]> | null = null;
const loadBundledChanges = () => (bundled ??= import("../lib/whatsNew").then((m) => m.CHANGES).catch((): readonly Change[] => { bundled = null; return []; }));
/** The list loads this long after the page opens. */
const CARD_AFTER_FIRST_SCREEN_MS = 3_000;
const NONE: readonly Change[] = [];

/** `changes` given: that list (tests). Otherwise the bundled one, which counts as empty until it has loaded.
 *  `builtAtMs`: when this build was made; null (a build that does not know) shows nothing to an account without a mark. */
export function useUnseenChanges(given?: readonly Change[], builtAtMs: number | null = BUILT_AT_MS): { unseen: Change[]; markAllSeen: () => void } {
  const [loaded, setLoaded] = useState<readonly Change[]>(NONE);
  useEffect(() => {
    if (given) return;
    let live = true;
    // The list is 250 KB of text the first screen does not show: the card appears a moment after it, not in its way.
    const timer = setTimeout(() => void loadBundledChanges().then((list) => { if (live) setLoaded(list); }), CARD_AFTER_FIRST_SCREEN_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [given]);
  const changes = given ?? loaded;
  const { value, settled, save } = useSyncedPref(changesSeenStore, changesSeenBound);
  const bound = changesSeenBound();
  const offline = !isBrowserOnline();
  const known = bound && (settled || (offline && value !== null));
  const newest = changes[0] ?? null;
  const [createdAtMs, setCreatedAtMs] = useState<number | null>(null);

  const needsCreatedAt = known && newest !== null && value === null && builtAtMs !== null;
  useEffect(() => {
    if (!needsCreatedAt) return;
    let live = true;
    void accountCreatedAtMs().then((ms) => { if (live) setCreatedAtMs(ms); });
    return () => { live = false; };
  }, [needsCreatedAt]);

  // Whether the database waits for another device's notes (lib/data reads.workspace.waitingForJoin; offline or any failure answers false). While it
  // does, an account without a mark is treated as new whatever its age: it has no mark because nothing may be written yet, not because it never saw
  // the list. So nothing is shown (a card closed would write the mark) and nothing saved (written, the mark makes the database "used" and the join
  // is refused), also after the desktop app updated while still waiting.
  const [waiting, setWaiting] = useState<boolean | null>(null);
  useEffect(() => {
    if (!needsCreatedAt) return;
    let live = true;
    void reads.workspace.waitingForJoin().then((answer) => { if (live) setWaiting(answer); });
    return () => { live = false; };
  }, [needsCreatedAt]);

  // An account made with this build starts at the newest change, as if it had already seen it.
  const startsFresh = needsCreatedAt && createdAtMs !== null && createdWithThisBuild(createdAtMs, builtAtMs);
  useEffect(() => {
    if (startsFresh && waiting === false) save(newest.id);
  }, [startsFresh, waiting, newest, save]);

  // Reading the list (設定 › 關於 Onden opens it, settings/WhatsNewSetting.tsx) or closing the card. An account that has a mark already moves it at once: a
  // mark is only ever saved while the database does not wait, so saving another one changes nothing about a join. An account WITHOUT a mark saves its
  // first one only when the database does not wait for another device's notes: written, it would be the person's first write and the join would be
  // refused (`join_not_empty`, kind `person_writes`; owner report 2026-12-14: a new desktop opened 關於 Onden, then 加入我的裝置 was refused). While it
  // waits there is nothing to keep: the account counts as new (nothing shown), and after a join its marks are the other device's.
  const markAllSeen = useCallback(() => {
    const current = changesSeenStore.get().value;
    if (!newest || (current !== null && newest.id <= current)) return;
    if (current !== null) { save(newest.id); return; }
    void reads.workspace.waitingForJoin().then((waits) => { if (!waits) save(newest.id); });
  }, [newest, save]);

  const ready = known && newest !== null && (value !== null || (createdAtMs !== null && waiting === false && !startsFresh));
  return { unseen: ready ? unseenChanges(changes, value) : [], markAllSeen };
}
