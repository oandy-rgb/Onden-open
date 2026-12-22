// Store reads only the review module uses; out of lib/appStore.ts so the boot bundle does not carry them.
import type { Bootstrap } from "../api";
import { getAppState, subscribeApp } from "../appStore";

/** Calls `onChange(gated)` each time the read-membership gate flips, also when two flips land in one React render
 *  (a true→false pair a `useMembershipGated` subscriber would never see). Returns the unsubscribe. */
export function watchMembershipGate(onChange: (gated: boolean) => void): () => void {
  let last = getAppState().membershipGated;
  return subscribeApp(() => {
    const next = getAppState().membershipGated;
    if (next !== last) { last = next; onChange(next); }
  });
}
const NO_TASKS: Bootstrap["tasks"] = Object.freeze([]) as unknown as Bootstrap["tasks"];
/** The task rows; one frozen empty array while there are none. */
export const getTasks = (): Bootstrap["tasks"] => getAppState().data.tasks ?? NO_TASKS;
