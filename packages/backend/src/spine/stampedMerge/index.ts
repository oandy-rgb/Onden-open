// The entry of the merge core for code outside this folder (lint `module-entry`). It lists ONLY what a product caller uses today:
// the database write-back (units and rows), which spine/stampedImport.ts `mergeUnitsIntoWorkspace` and `applyChangeBundle` call. Everything else in the folder (rules/, body.ts, store.ts,
// the rest of unit.ts) has no product caller yet and is registered in scripts/unused-code-baseline.json `intentional`, with a reason and an expiry:
// do NOT add a name here to make unused:check pass; add the caller.
export type { IncomingUnit, UnitMergeReport } from "./dbUnits.js";
export { storeMergedUnits, BODY_BASES_SQL, KEPT_VALUE_NAMES_FILE_SQL, UNIT_SOURCES, CARRIED_LABELS, jsonColumns, jsonSourceOf, notesHungOn, labelsOf, mayKeepValue, readUnit, textMarkedRows, writeSources, rowMatchOf, shownHeads, unitTextsSql, quote } from "./dbUnits.js";
export type { RowsReport } from "./dbRows.js";
export type { HangingOnOwnPurge } from "./dbRows.js";
export { noteUnitTexts, checkMergedRows, holdWhatHangsOnOwnPurge, keepWhatHangsOnOwnPurge, localSlugsOf, notesMovedWith, notesTrashedWith, readWhatHangsOnOwnPurge, showTrashViewUnder, storeMergedRows } from "./dbRows.js";
// the unit of a row that holds what a person set aside of its rescue (the door checks its form: spine/stampedImport.ts)
export { DISMISSED } from "./store.js";
// the form of what a permanent delete held, per unit (the door checks it: spine/stampedImport.ts)
export { isDeleteHeld } from "./life.js";
// the rescue list of the notes deleted for good and a person's set-aside of a row of it (services/noteRescues.ts is the caller)
export type { NoteRescue } from "./dbDismiss.js";
export { rescuesOfDeadNotes, setAsideRescue } from "./dbDismiss.js";
export type { SkewGate, Stamp } from "./unit.js";
export { compareStamps } from "./unit.js";
export type { Unit } from "./unit.js";
export { GENESIS_STAMP_ORIGIN, conflictsOf, sameGeneration, stampKey, winnerOf, type Cell } from "./unit.js";
// what a note shows of its body unit, a view of its heads (services/shownBody.ts is the caller: the one writer of the projection; readUnit is listed above)
export type { AnchorFact, BodyMergeFn, BodyResolution } from "./body.js";
export type { BodyVersion, MoveAnchorsFn } from "./anchorMerge.js";
export { anchorsOfVersion, bodyBaseHashOf, resolveBodyAnchors, shownBodyOf, shownHeadsOf } from "./body.js";
// two focus records one person began on two devices (4.4): modules/tasks/focus.ts reads and ends them by this view
export type { FocusSession, FocusFix } from "./rules/focus.js";
export { resolveRunningFocus } from "./rules/focus.js";
export { resolveTagNames } from "./rules/names.js";
// two task lines devices made for one paragraph apart (A43), read as one task: services/bodySideEffects.ts reads the anchors unit's heads before a save settles
// them; services/tasksStore.ts gathers the candidates (notesWithAnchorHeads, readUnit, concurrentTwinAnchors) and picks the pairs (pairsOf)
export { concurrentTwinAnchors } from "./anchorUnit.js";
export { notesWithAnchorHeads } from "./dbUnits.js";
export type { TwinPair } from "./rules/twins.js";
export { pairsOf } from "./rules/twins.js";
