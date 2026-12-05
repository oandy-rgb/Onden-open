// Loading the caller's spaces into lib/spacesState: from the server (refreshSpaces), from the copy this device kept
// with its local copy (restoreSpaces, at boot), and again when a sync says the membership epoch moved. Kept here, in
// the data layer, because the sync engine and the day notes need it and a data file may not import lib/spaces
// (that imports this entry).

import type { Space } from "../spacesState";
import { forgetSpaces, publishSpaces, spacesNow } from "../spacesState";
import { reads } from "./reads";
import { localCopy } from "./sync";
import { registerModuleState } from "../moduleState";

let inFlight: Promise<void> | null = null;
let seenEpoch: number | undefined;

/** (Re)load the caller's spaces and keep the answer in the local copy.
 *  Failures keep the last list. */
export function refreshSpaces(): Promise<void> {
  inFlight ??= reads.people.spaces<Space>()
    .then((r) => {
      if (!Array.isArray(r?.spaces)) return;
      publishSpaces(r.spaces, { fromServer: true });
      // No local copy (memory-only device) or a failed save: the next start asks the server again.
      void localCopy.keepSpaces(r.spaces).catch(() => {});
    })
    .catch(() => { /* offline or older server: keep what we have */ })
    .finally(() => { inFlight = null; });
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

/** The membership epoch from a sync: when it moves (someone was added to or
 *  removed from a space, a space changed its switches), reload the spaces so
 *  the chips, read-only state and Settings follow without a page reload. */
export function noteMembershipEpoch(epoch: number | undefined): void {
  if (epoch === undefined || epoch === seenEpoch) return;
  const first = seenEpoch === undefined;
  seenEpoch = epoch;
  if (!first && spacesNow().loaded) void refreshSpaces();
}

/** For tests: forget the cached list and everything waiting on it. */
export function resetSpacesForTest(): void {
  forgetSpaces();
  inFlight = null;
  seenEpoch = undefined;
}

// The list itself is registered by lib/spacesState; this is what loading it waits on.
registerModuleState({ name: "spaceList", scope: "workspace", clear: () => { inFlight = null; seenEpoch = undefined; } });
