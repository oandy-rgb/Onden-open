// A page whose notes the backend on this device keeps has no copy (localCopyState.ts "keptByNode"). What a call is FOR decides
// its answer there: keeping the copy in step with an answer /api already gave, or a list only the copy holds, is done or empty
// with no copy at all — so a write the node took is not reported as "its local copy could not be updated". Anything that reads
// the notes from the copy is refused (as in "none"), and its caller asks /api, which is this device.
//
// Only such a page asks (lib/localDb.ts call), so this table loads on its first call there and is not in the boot JS.
import { LocalDbError } from "./localDbErrors";

const KEPT_BY_NODE_ANSWERS: Readonly<Record<string, unknown>> = {
  // keeping the copy in step
  wipeWorkspaceMirror: undefined, storeDownloadedBodies: 0, forgetBody: false, raiseWatermark: undefined, upsertAttribute: undefined,
  removeAttribute: undefined, setLastEventId: undefined, setMembershipEpoch: undefined, storeSpaces: undefined, storeKeptList: undefined, replaceStaleAttributeRows: 0,
  upsertNode: undefined, keepSentText: undefined, readNoteAgain: undefined, removeNode: undefined, upsertEdge: undefined, removeEdge: undefined, upsertWorkspace: undefined, upsertTask: undefined,
  removeTask: undefined, upsertCanvas: undefined, removeCanvas: undefined, putCanvasMemberships: undefined, putGraphPosition: undefined,
  flushLocalDbSync: undefined, saveLocalCopyNow: undefined, retrySnapshotSave: undefined, dismissRejectedWrite: undefined,
  // lists only the copy holds: nothing was ever put in one
  getRejectedWrites: [], heldNotesNowSent: [],
};

/** The answer to `op` on such a page: done or empty for the calls above, refused (as with no copy) for any other. */
export function keptByNodeAnswer<T>(op: string): T {
  if (Object.hasOwn(KEPT_BY_NODE_ANSWERS, op)) return structuredClone(KEPT_BY_NODE_ANSWERS[op]) as T;
  throw new LocalDbError("local_copy_unavailable", "This device has no local copy");
}
