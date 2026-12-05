// Module-level state is emptied in one place (lib/moduleState.ts): after every test (src/test/setup.ts) and, for what belongs to
// the workspace, when access to it is lost (lib/data/syncEngine forgetWorkspace). A file in lib/ that keeps state at the top of
// its module — a `let`, a Map / Set — or is named `…Store` must register how it is emptied, or its state outlives the
// test (an order-dependent failure) and the lost workspace (a stale list on screen).
//
// Failure: add `registerModuleState({ name, scope, clear })` to the file (scope: workspace | account | ui | page, explained in
// lib/moduleState.ts). A preference made with createAccountPref (or the data layer's createAccountPrefOver) is registered by that call. State that only ever holds a constant
// lookup, filled once and never changed (a cache of a dynamic import), is not state to empty: say so in the list below.
// The list only shrinks: a file that registers leaves it (this guard fails until it does), and a new file may not join it.
import { describe, expect, it } from "vitest";
import { relative, sep } from "node:path";
import { SRC, codeLines, readSource, sourceFiles } from "./sources";

/** Files in lib/ that keep module state and are not registered yet. */
// ratchet:list UNREGISTERED
const UNREGISTERED: readonly string[] = [
  "lib/accessRevoked.ts",
  "lib/accountStorage.ts",
  "lib/aiSuggestionsBus.ts",
  "lib/api.ts",
  "lib/blockLinks.ts",
  "lib/blockSafety/citations.ts",
  "lib/boardCardAudience.ts",
  "lib/boardClipboard.ts",
  "lib/browserAppWorker.ts",
  "lib/buildVersion.ts",
  "lib/canvasList.ts",
  "lib/cardAudienceGate.ts",
  "lib/contentTab.ts",
  "lib/copiedPartLink.ts",
  "lib/data/connectivity.ts",
  "lib/data/incomingStatus.ts",
  "lib/data/notePurge.ts",
  "lib/data/optimisticFields.ts",
  "lib/data/peerPairing.ts",
  "lib/data/queryCache.ts",
  "lib/data/sendingHere.ts",
  "lib/data/serverTruth.ts",
  "lib/data/serverTruthLoad.ts",
  "lib/data/storageSteps.ts",
  "lib/data/syncStatus.ts",
  "lib/data/writeErrors.ts",
  "lib/data/writeLifecycle.ts",
  "lib/data/writePositions.ts",
  "lib/data/writeQueue.ts",
  "lib/data/writeRecovery.ts",
  "lib/deviceId.ts",
  "lib/editorAnchors.ts",
  "lib/editorChangeLog.ts",
  "lib/editorCompletion.ts",
  "lib/editorEmbeds.ts",
  "lib/editorFind.ts",
  "lib/editorFoldStore.ts",
  "lib/editorInsert.ts",
  "lib/editorLinkFollow.ts",
  "lib/editorMath.ts",
  "lib/editorParagraphActions.ts",
  "lib/editorTables.ts",
  "lib/findInNote.ts",
  "lib/firstRunLanding.ts",
  "lib/history/openNoteHistory.ts",
  "lib/historyIntent.ts",
  "lib/i18n.ts",
  "lib/indexedDbStorage.ts",
  "lib/ink/colorPick.ts",
  "lib/ink/model.ts",
  "lib/ink/pageDrawPlanStore.ts",
  "lib/ink/shapes.ts",
  "lib/inkInputPrefs.ts",
  "lib/inkRegionFocus.ts",
  "lib/invite.ts",
  "lib/lazyFuse.ts",
  "lib/lazyWithReload.ts",
  "lib/localCopyStatus.ts",
  "lib/localDate.ts",
  "lib/localDb.ts",
  "lib/localDbJournal.ts",
  "lib/localDbWorker.ts",
  "lib/localOnlyStatus.ts",
  "lib/mediaFadeOut.ts",
  "lib/mediaInsert.ts",
  "lib/mentionHandOff.ts",
  "lib/moduleAddress.ts",
  "lib/moduleDialog.tsx",
  "lib/nodeIndex.ts",
  "lib/nodeTags.ts",
  "lib/noteOutline.ts",
  "lib/notePhoneAi.ts",
  "lib/noteReveal.ts",
  "lib/noteTitleVisibility.ts",
  "lib/offlineWarmup.ts",
  "lib/pairLink.ts",
  "lib/paneWidths.ts",
  "lib/partLinkModule.ts",
  "lib/pdf/pdfjs.ts",
  "lib/pendingWriteTargets.ts",
  "lib/phoneTopbarActions.ts",
  "lib/protocolGate.ts",
  "lib/serverErrors.ts",
  "lib/sessionPrefs.ts",
  "lib/settingsRequest.ts",
  "lib/settingsTab.ts",
  "lib/share/shareInbox.ts",
  "lib/share/shareSources.ts",
  "lib/shellFeatures.ts",
  "lib/shortcuts.ts",
  "lib/splitView.ts",
  "lib/syncedPrefStore.ts",
  "lib/tagPageRequest.ts",
  "lib/taskLineBoxes.ts",
  "lib/taskLines.ts",
  "lib/taskRefs.app.ts",
  "lib/taskRefs.ts",
  "lib/temporarySession.ts",
  "lib/timeLabels.ts",
  "lib/toolbarEditorRequest.ts",
  "lib/toolbarLayout.ts",
  "lib/touchHold.ts",
  "lib/viewSettingsRequest.ts",
  "lib/webPush.ts",
  "lib/workspaceTime.ts",
];

const rel = (file: string) => relative(SRC, file).split(sep).join("/");

/** Top-level (column 0) mutable state: `let`, or a Map / Set / WeakMap / WeakSet created at module scope. */
const TOP_LEVEL_STATE = /^(?:export\s+)?(?:let\s|(?:const|var)\s+[\w$]+(?::[^=]+)?\s*=\s*new\s+(?:Map|Set|WeakMap|WeakSet)\b)/;

const registered = (text: string) => /\bregisterModuleState\(/.test(text) || /\bcreateAccountPref(?:Over)?(?:<[^(]*>)?\(/.test(text);

function offenders(): string[] {
  return sourceFiles("lib")
    .map(rel)
    .filter((file) => file !== "lib/moduleState.ts" && !file.endsWith(".d.ts"))
    .filter((file) => {
      const named = /Store\.tsx?$/.test(file);
      const keeps = codeLines(`${SRC}/${file}`).some((line) => TOP_LEVEL_STATE.test(line));
      return (named || keeps) && !registered(readSource(`${SRC}/${file}`));
    })
    .sort();
}

describe("module-level state is registered in lib/moduleState", () => {
  it("a lib/ file that keeps top-level state or is named …Store registers how it is emptied, except the listed ones", () => {
    const missing = offenders().filter((file) => !UNREGISTERED.includes(file));
    expect(missing, `register these in lib/moduleState (registerModuleState({ name, scope, clear }), see the file's header):\n${missing.join("\n")}`).toEqual([]);
  });

  it("the list names only files that still need to register (it only shrinks)", () => {
    const now = new Set(offenders());
    const stale = UNREGISTERED.filter((file) => !now.has(file));
    expect(stale, "these now register, or are gone: delete them from UNREGISTERED").toEqual([]);
  });
});
