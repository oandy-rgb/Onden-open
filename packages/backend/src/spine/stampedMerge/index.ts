// The entry of the merge core for code outside this folder (lint `module-entry`). It lists ONLY what a product caller uses today:
// the database write-back (units and rows), which spine/stampedImport.ts `mergeUnitsIntoWorkspace` and `applyChangeBundle` call. Everything else in the folder (rules/, body.ts, store.ts,
// the rest of unit.ts) has no product caller yet and is registered in scripts/unused-code-baseline.json `intentional`, with a reason and an expiry:
// do NOT add a name here to make unused:check pass; add the caller.
export type { IncomingUnit, UnitMergeReport } from "./dbUnits.js";
export { storeMergedUnits, KEPT_VALUE_NAMES_FILE_SQL, UNIT_SOURCES, CARRIED_LABELS, jsonColumns, jsonSourceOf, notesHungOn, labelsOf, mayKeepValue, readUnit, rowMatchOf, unitTextsSql, quote } from "./dbUnits.js";
export type { RowsReport } from "./dbRows.js";
export type { HangingOnOwnPurge } from "./dbRows.js";
export { checkMergedRows, keepWhatHangsOnOwnPurge, localSlugsOf, notesMovedWith, readWhatHangsOnOwnPurge, storeMergedRows } from "./dbRows.js";
export type { SkewGate, Stamp } from "./unit.js";
export { GENESIS_STAMP_ORIGIN, conflictsOf, winnerOf } from "./unit.js";
// what a note shows of its body unit, a view of its heads (services/shownBody.ts is the caller: the one writer of the projection; readUnit is listed above)
export type { AnchorFact, BodyMergeFn, BodyResolution } from "./body.js";
export type { BodyVersion, MoveAnchorsFn } from "./anchorMerge.js";
export { anchorsOfVersion, bodyBaseHashOf, resolveBodyAnchors, shownBodyOf, shownHeadsOf } from "./body.js";
