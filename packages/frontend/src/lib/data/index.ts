// The data layer's one entry point (A2): reads, writes, drafts, sync state and
// write errors. Import from "lib/data", never from a file inside it.

export { createAutosave } from "./autosave";
export type { AutosaveStatus } from "./autosave";
export { backgroundWrite, runBackgroundWrite } from "./backgroundWrite";
export { onIdle } from "./syncIdle";
export { backupRestore } from "./backupRestore";
export { backupLimits, sizeLabel } from "./backupLimits";
export { freshProof } from "./freshProof";
/** hydrateNode for many notes, with few changes of the store: loaded on use, out of the boot JS.
 *    await (await loadHydrateNodes()).hydrateNodes(ids) */
export const loadHydrateNodes = () => import("./hydrateNodes");
export { deviceFileHistory } from "./deviceFileHistory";
export { aiSignIn } from "./aiSignIn";
export { joinScreenHere, peerPairing, useJoinScreenHere, useServerCopy } from "./peerPairing";
export type { HubState, HubSync, MyDeviceRow, MyDevices, PairingRequest } from "./peerPairing";
export type { Difference, Duty } from "./peerWaysBack";
/** The desktop's ways back once its syncing stopped, the notes that differ after joining again, and where the jobs with outside effects run: loaded on use,
 *  out of the boot JS (only two settings screens call them).
 *    await (await loadPeerWaysBack()).leave() */
export const loadPeerWaysBack = () => import("./peerWaysBack").then((m) => m.peerWaysBack);
export type { FreshProofPurpose } from "./freshProof";
export type { UploadedBackup } from "./backupRestore";
export { importCanvasFile } from "./canvasImport";
export { namedFields, tagSchemaPath } from "./tagSchemaWriter";
export { viewSavePath } from "./viewWriter";
export { workspaceDesignPath } from "./workspaceWriter";
export { loadOnlineWriters } from "./onlineWriters";
export { connectBoardWriter, loadBoardWriter } from "./boardWriterDoor";
// The board writer's factory and the context it is bound to, for lib/boardWriter: what loads with the board.
export { makeCanvasWriter } from "./canvasWriter";
export { boardContext } from "./domainWriters";
export { bindDomainLifecycle, blockChildWriter, blockLinkWriter, loadNoteSplitWriter, noteSplitWriter, canvasWriter, historyWriter, nodeActions, nodeMutations, onlineOperation, noteWriter, propertyWriter, tagWriter, taskWriter, focusWriter, viewWriter, workspaceWriter, writersFor } from "./domainWriters";
export { graphPositionWriter, quietRelationWriter, relationWriter, stickerWriter, tagConfigWriter, tagSchemaWriter } from "./screenWriters";
export { registerDeleteQuestion } from "./nodeActions";
export type { WriterOptions } from "./domainWriters";
export type { BlockChildOutcome, UnwritableReferences } from "./blockChildWriter";
export type { SplitChoice, SplitOutcome, SplitPreviewAnswer } from "./noteSplitWriter";
export type { BoundPartLink, PartToLink } from "./blockLinkWriter";
export { retryLocalCopySave } from "./deviceStatus";
export { drafts, loadDraftRewrite } from "./drafts";
export type { ReloadGate } from "./draftActions";
export { mergeDropsSent } from "./inkMergeLoss";
export { saveInk, keepUnsentInk, keepReplacedPdfInk, type InkSaveBase, type InkSaveDoc, type InkSaveOptions, type InkSaveResult } from "./inkWriter";
export type { KeptWrite } from "./keptWrites";
export { saveNotePages } from "./notePagesWriter";
// Live editing (experiment): the room's transport and the draft's hand-over (holdNoteForRoom), fetched when a room is joined, never at boot.
export const loadCollabChannel = () => import("./collabChannel");
export { savePageImages, takePageImages } from "./pageImagesWriter";
export { savePageText, takePageText } from "./pageTextWriter";
export { downloadMedia, uploadMedia, uploadQuestionFile } from "./media";
export type { MembershipPage, MembershipProjection } from "./membershipReconcile";
export type { CreateNote } from "./noteWriter";
export { NOTE_ACTION_PALETTE_LABELS, NOTE_HEADER_ACTIONS, noteActionList, noteActionsFor, noteActionView } from "./noteActionList";
export type { NoteAction, NoteActionContext, NoteActionFacts, NoteActionId, NoteActionView } from "./noteActionList";
export { noteMarkActions } from "./noteMarkActions";
export { notePurge } from "./notePurge";
export { lazyLetGo as letGo, lazyNoteRescues as noteRescues } from "./onlineWriters";
export { noteConflicts, useNoteConflicts } from "./noteConflicts";
export { useHasTwoVersions } from "./noteConflictMarks";
export { useMoveNotes } from "./moveNotes";
export { canPlaceUnder, placementCandidates, placementRefusal } from "./placement";
export type { PlacementChild, PlacementContext, PlacementRefusal } from "./placement";
export { PURGE_BATCH_MAX } from "./notePurge";
export { dayNoteParentPref, dayNoteParentStore, parseDayNoteParent, useDayNoteParent, dayNoteParentsBeforePref, useDayNoteParentsBefore } from "./dayNoteParentStore";
export { dayNotes, dayNoteParentSetting, dayNotesOutside, usableDayNoteParent, DailyNotesDisabledError, PersonalSpaceUnknownError } from "./dayNotes";
export type { DayNoteSeed, OpenedDayNote } from "./dayNotes";
export { noteMembershipEpoch, refreshSpaces, resetSpacesForTest } from "./spaceList";
export { sendWrite } from "./onlineWrite";
export { spaceWriter } from "./spaceWriter";
export { aiRoleWriter } from "./aiRoleWriter";
export { rssWriter } from "./rssWriter";
export { semanticWriter } from "./semanticWriter";
export { calendarWriter } from "./calendarWriter";
export { inboxWriter } from "./inboxWriter";
export { captureWriter } from "./captureWriter";
export { reviewCardWriter } from "./reviewCardWriter";
export { pushWriter } from "./pushWriter";
export { workspaceAccessWriter } from "./workspaceAccessWriter";
export { accountPrefWriter } from "./accountPrefWriter";
export { isBrowserOnline, prefersSavedData } from "../browserNetwork";
export { dedupedGet, invalidateQueries, latestOnly } from "./queryCache";
export { reads } from "./reads";
/** A block added to the end of a note's text, or one block taken out of it, from outside its editor (an excerpt, a quote's
 *  embed, a quoted area of a page). Its code loads on the first call. */
export { noteBodyEdits, loadNoteBodyEdits } from "./noteBodyEditsLazy";
export { loadTagCreate } from "./tagWriter";
export { loadTypoRows } from "./noteSearch";
export type { BodyEditResult } from "./noteBodyEdits";
export type { InkVersion, NoteSearchOutcome, NoteSearchRow, NoteVersion } from "./reads";
export { usePendingWrites, usePendingStuck, usePendingRetry, useNoteWaiting, useShownSaveStatus } from "./syncStatus";
export { useTasksRead, useWorkspaceTasksRead } from "./tasksRead";
export { useNoteTreeRead } from "./noteTreeRead";
export { readStatusOf, useShownStatus, SLOW_UNCONFIRMED_MS } from "./readStatus";
export { deviceHasUnsent, deviceReachesServer, noteDeviceWrite, useDeviceSendState, type DeviceSendState } from "./deviceSendState";
export { useWaitingFacts } from "./waitingFacts";
export type { Read, ReadStatus } from "./readStatus";
export type { SendFailureReason, SendRetry } from "./syncStatus";
export { useIncomingProblem } from "./incomingStatus";
export { useStorageStepOwed } from "./storageSteps";
export type { StuckWrites } from "./syncStatus";
export { mergeTag } from "./tagMerge";
export { findTagIdByPath, resolveTagPaths, tagPath } from "./tagPaths";
export type { Agenda, AgendaTask } from "./taskAgenda";
export type { NewTaskFields, TaskPatch } from "./taskWriter";
export type { EndFocusInput, FocusWritten } from "./focusWriter";
export type { StickerDraft, StickerImportDraft } from "./stickerWriter";
export { WriteActionError } from "./writeErrors";
export { noteStructure, pins, writeErrors } from "./groups";
export { sendOrQueue, moveStuckWritesToRecovery, flushPendingWrites, savedFor, writeAckMessage, loadDeviceCode } from "./writeQueue";
/** The code that keeps typed text and pen strokes on this device before their save (draftJournal.ts, inkWriter), for lib/offlineWarmup. */
export const loadKeptWrites = () => import("./keptWrites");
export { endPageInBackForwardCache } from "./pageLeave";
export { dataSync, localCopy, recovery } from "./sync";
export { dismissMissingNote, useLeaveMissingNote, useMissingNote } from "./missingNote";
export type { OfflineQueueFailedDetail } from "./writeQueue";
export type { LostWrite } from "./writeRecovery";
export type { ViewChanges, ViewInput } from "./viewWriter";
export type { ViewOwner } from "./viewOwner";
// Store reads only the lazy website, RSS, slides and review modules use (kept out of lib/appStore.ts, which boots).
export { useSiteConfig, useSiteConfigText, getStoredSiteConfig, getSiteChrome, useSiteChrome } from "./siteStoreReads";
export { watchMembershipGate, getTasks } from "./reviewStoreReads";
