// Loading the caller's spaces into lib/spacesState: from the server (refreshSpaces), from the copy this device kept
// with its local copy (restoreSpaces, at boot), and again when a sync says the membership epoch moved. Kept here, in
// the data layer, because the sync engine and the day notes need it and a data file may not import lib/spaces
// (that imports this entry).

import type { Space } from "../spacesState";
import { forgetSpaces, publishSpaces, spacesHeardFromServer, spacesNow } from "../spacesState";
import { reads } from "./reads";
import { localCopy } from "./sync";
import { registerModuleState } from "../moduleState";

let inFlight: Promise<void> | null = null;
/** The newest membership epoch a sync reported, and the one the list was read at (unknown: the kept copy, or an older
 *  server that does not say and was asked before any sync had answered). */
let seenEpoch: number | undefined;
let listEpoch: number | undefined;

/** (Re)load the caller's spaces and keep the answer in the local copy.
 *  Failures keep the last list. */
export function refreshSpaces(): Promise<void> {
  const known = seenEpoch;
  inFlight ??= reads.people.spaces<Space>()
    .then((r) => {
      if (!Array.isArray(r?.spaces)) return;
      listEpoch = r.membership_epoch ?? known;
      publishSpaces(r.spaces, { fromServer: true });
      // No local copy (memory-only device) or a failed save: the next start asks the server again.
      void localCopy.keepSpaces(r.spaces).catch(() => {});
    })
    .catch(() => { /* offline or older server: keep what we have */ })
    .finally(() => {
      inFlight = null;
      // The permissions changed while this was on its way: the answer may have been read before that.
      if (seenEpoch !== known) reloadOlderList();
    });
  return inFlight;
}

const isSpaceRow = (row: unknown): row is Space => typeof row === "object" && row !== null
  && typeof (row as Space).id === "string" && typeof (row as Space).kind === "string";

/** Take the list this device kept with its local copy, unless the server has
 *  already answered on this page. The boot awaits it before the first paint
 *  (lib/data/syncEngine runBoot). Nothing kept, or no local copy: stays unknown. */
export async function restoreSpaces(): Promise<void> {
  if (spacesNow().loaded) return;
  let kept: unknown[] | null = null;
  try { kept = await localCopy.spaces(); } catch { /* no copy, or it cannot be read: unknown, as on a new device */ }
  if (spacesNow().loaded || !Array.isArray(kept) || !kept.every(isSpaceRow)) return;
  publishSpaces(kept, { fromServer: false });
}

function reloadOlderList(): void {
  if (!inFlight && spacesNow().loaded && listEpoch !== seenEpoch) void refreshSpaces();
}

/** The membership epoch from a sync: when the list was read at another one (someone was added to or removed from a
 *  space, a space changed its switches), reload the spaces so the chips, read-only state and Settings follow without a
 *  page reload. A reload that failed is asked for again by the next sync. */
export function noteMembershipEpoch(epoch: number | undefined): void {
  if (epoch === undefined) return;
  // An older server's list, asked for before any sync had answered: taken as current; only a later move is noticed.
  if (!inFlight && spacesHeardFromServer()) listEpoch ??= epoch;
  seenEpoch = epoch;
  reloadOlderList();
}

function forgetWaiting(): void {
  inFlight = null;
  seenEpoch = listEpoch = undefined;
}

/** For tests: forget the cached list and everything waiting on it. */
export function resetSpacesForTest(): void {
  forgetSpaces();
  forgetWaiting();
}

// The list itself is registered by lib/spacesState; this is what loading it waits on.
registerModuleState({ name: "spaceList", scope: "workspace", clear: forgetWaiting });
