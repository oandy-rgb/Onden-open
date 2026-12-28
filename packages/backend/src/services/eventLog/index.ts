// The event log's one entry: an attribute's before/after snapshot for its
// event, and a body change as an inverse patch (undo, restore, import, merge).
// Files inside import each other directly.
export { encodeSnapshot, type AttributeSnapshot, type AttributeState, type SnapshotScope } from "./attributeSnapshot.js";
export { makeInversePatch, NO_INVERSE_PATCH, rebuildPreEventBody, rebuildFromUnchangedBody } from "./bodyPatch.js";
export { bodyConflictPayload, CURRENT_BODY_MERGE_RULE, lineHunks, type BodyConflict, type BodyMerge, type BodyMergeRule } from "./bodyMerge.js";
export { hidesBlock, joinUnits, matchUnits, mergeBody, mergeUnits, splitUnits, unitDice, type Doc, type Unit } from "./bodyMergeMoves.js";
