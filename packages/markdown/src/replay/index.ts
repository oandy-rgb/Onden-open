// The merge of concurrent edits (Eg-walker), the one copy both sides use: the backend's replay of stored edits (services/bodyReplay) and the live
// co-editing engine B, server room and browser (modules/collab). Its own subpath, not in the package's index, so it is in no boot chunk.
export { compareIdentity, mergeInOrder, TOO_COSTLY, Walker, type EditOp, type Identity, type Step } from "./walker.js";
export { UNFIT } from "./sequence.js";
export { Replica, REPLICA_LIMITS, type AddResult, type ListGraph, type LiveEdit, type RenderResult, type ReplicaSnapshot } from "./replica.js";
export { editsOfChanges, liveEditOf } from "./changes.js";
export { StoredWindow } from "./storedWindow.js";
