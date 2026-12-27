#!/usr/bin/env node
// The browser app's smoke test in every engine this machine has: Chromium (desktop), Chromium with a phone window,
// WebKit (desktop Safari's engine) and WebKit with an iPhone window (Playwright's projects `webkit` and `mobile-safari`),
// then handwritingTab.mjs (the note's 「手寫」 tab; skipped where Chromium cannot start).
//   node e2e/browser-app/run-all.mjs [--dir dist-browser] [--store indexeddb]
// After that, the feature scripts listed in FEATURES below. Then e2e/browser-app/quoteRegion.mjs (quoting an area of a handwriting page) in Chromium and its phone window.
// An engine that cannot be started (smoke.mjs exits 2) is reported as SKIPPED, never as a pass; the exit code is 1
// if any engine that ran failed. WebKit cannot be downloaded in some sandboxes (docs/architecture/browser-app.md §15).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const smoke = join(dirname(fileURLToPath(import.meta.url)), "smoke.mjs");
const passthrough = process.argv.slice(2).filter((arg) => arg !== "--require-engines");
const summary = [];
for (const engine of ["chromium", "mobile-chrome", "webkit", "mobile-safari"]) {
  const run = spawnSync(process.execPath, [smoke, engine, ...passthrough], { stdio: "inherit" });
  summary.push([engine, run.status === 0 ? "passed" : run.status === 2 ? "SKIPPED (browser not available)" : "FAILED"]);
}
// The scripts that drive one feature end to end (Chromium and Chromium with a phone window); they take no engine
// they cannot run on, and a failure is a failure.
const quote = join(dirname(smoke), "quoteRegion.mjs");
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [quote, engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`quote ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
// A PDF scrolled page by page on a tablet-sized window (CPU slowed): no blank sheet at rest, the next page drawn before it arrives,
// the canvas pixels inside their budget (pdfScrollPicture.mjs; Chromium and its phone window — emulation, not a device).
const pdfScroll = join(dirname(smoke), "pdfScrollPicture.mjs");
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [pdfScroll, engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`pdf scroll ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
// The browser takes the pixels of every canvas (a switch to another app and back; Chromium: Browser.crashGpuProcess): PDF pages and a
// handwriting note's strokes are drawn again with no scroll and no zoom (pdfContextLost.mjs, inkContextLost.mjs).
const lostArgs = passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir");
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "pdfContextLost.mjs"), engine, ...lostArgs], { stdio: "inherit" });
  summary.push([`pdf context lost ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
{
  const run = spawnSync(process.execPath, [join(dirname(smoke), "inkContextLost.mjs"), ...lostArgs], { stdio: "inherit" });
  summary.push(["ink context lost chromium", run.status === 0 ? "passed" : "FAILED"]);
}
// 「列印／另存 PDF」 calls print() on the note, and a print that fails is said (printNote.mjs; Chromium and its phone window).
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "printNote.mjs"), engine, ...lostArgs], { stdio: "inherit" });
  summary.push([`print ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
// A table, a picture line and a formula typed by hand on a computer, with the browser's own focus: saved as typed, no stray tag.
{
  const run = spawnSync(process.execPath, [join(dirname(smoke), "typeByHand.mjs"), ...lostArgs], { stdio: "inherit" });
  summary.push(["type by hand chromium", run.status === 0 ? "passed" : "FAILED"]);
}
// A note whose pages are listed in note_pages (blank pages and the pages of a PDF): shown in order, drawn on, kept across a reload; the notes made before look as they did.
const pages = join(dirname(smoke), "notePages.mjs");
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [pages, engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`note pages ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
// In such a note's 「手寫」 tab: a blank page added after the page on screen, a page deleted and brought back with 「復原」,
// and pages picked from two PDFs (notePagesAddDelete.mjs; Chromium and its phone window).
const pagesAddDelete = join(dirname(smoke), "notePagesAddDelete.mjs");
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [pagesAddDelete, engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`note pages add/delete ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
// On those PDF pages: 「劃線」 writes an excerpt into the note's own text (the 「內容」 tab comes back), 「移除」 and its 「復原」, 「→ 卡片」 keeps
// the mark, and a quoted area is added to 「內容」 as a picture (pdfTabMarks.mjs; Chromium and its phone window).
const pdfMarks = join(dirname(smoke), "pdfTabMarks.mjs");
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [pdfMarks, engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`pdf tab marks ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
// A restore the browser cannot store is not said to be done, and a reload agrees with the screen (restoreNotKept.mjs; Chromium, its quota taken away).
{
  const run = spawnSync(process.execPath, [join(dirname(smoke), "restoreNotKept.mjs"), ...lostArgs], { stdio: "inherit" });
  summary.push(["restore not kept chromium", run.status === 0 ? "passed" : "FAILED"]);
}
// Text typed into an attribute box and a table cell survives the page being hidden and closed without a blur
// (Chromium, and Chromium with a Pixel 5 window, which is an emulation, not a phone).
const leave = join(dirname(smoke), "unsavedTextOnLeave.mjs");
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [leave, engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`leave ${engine}`, run.status === 0 ? "passed" : run.status === 2 ? "SKIPPED (browser not available)" : "FAILED"]);
}
// A save the app itself refuses (a 501-character title) keeps the typed body in the recovery panel across a reload and another note.
const refused = join(dirname(smoke), "refusedSaveKeepsText.mjs");
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [refused, engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`refused save ${engine}`, run.status === 0 ? "passed" : run.status === 2 ? "SKIPPED (browser not available)" : "FAILED"]);
}
// The map page (mapPage.mjs): two notes get a place → two pins → a pin's card → 「打開」 → the place taken off → one pin; and WebGL
// taken away draws again. A desktop, a tablet and a phone window in one run (emulation, not devices).
{
  const run = spawnSync(process.execPath, [join(dirname(smoke), "mapPage.mjs"), ...lostArgs], { stdio: "inherit" });
  summary.push(["map page desktop + tablet + phone", run.status === 0 ? "passed" : "FAILED"]);
}
// Back closes the newest surface and leaves the page (backClosesSurfaces.mjs; Chromium and its phone window).
const back = join(dirname(smoke), "backClosesSurfaces.mjs");
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [back, engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`back ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
// The note-level view tests that drive the real app after the smoke test (one Chromium run each; they open their own
// desktop and phone windows). The handwriting tab: add it, draw, add a page, type in 內容, reload, take the tab away and add it back.
// Chromium is the engine they use: where smoke.mjs could not start it they are skipped too, never failed for it.
// A link to a task that is no note's line opens the task's sheet (desktop and phone window).
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "standaloneTaskLink.mjs"), engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`task link ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
// Taking my notes to another device through one file: two fresh browser copies, a 2,000-note file, a page killed half way (addDeviceFile.mjs).
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "addDeviceFile.mjs"), engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`add device ${engine}`, run.status === 0 ? "passed" : run.status === 2 ? "SKIPPED (browser not available)" : "FAILED"]);
}
// This device's copy in the browser version: its file's name, and no restore that cannot bring notes back (deviceCopy.mjs; two fresh copies).
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "deviceCopy.mjs"), engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`device copy ${engine}`, run.status === 0 ? "passed" : run.status === 2 ? "SKIPPED (browser not available)" : "FAILED"]);
}
// A full backup downloaded and restored into a second, empty profile, and the restore screen itself (fullBackupRestore.mjs).
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "fullBackupRestore.mjs"), engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`full backup ${engine}`, run.status === 0 ? "passed" : run.status === 2 ? "SKIPPED (browser not available)" : "FAILED"]);
}
// The background damage check: a sound copy of ~400 notes is called sound without holding requests, and a copy damaged on purpose is
// found, said in plain words and not written again (integrityCheck.mjs; about three minutes each: the first check waits a minute).
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "integrityCheck.mjs"), engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`integrity ${engine}`, run.status === 0 ? "passed" : "FAILED"]);
}
// A file whose earlier versions did not all come: the screens that say so, the way back from Settings, the same file again, stopping waiting (historyArrives.mjs).
for (const engine of ["chromium", "mobile-chrome"]) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "historyArrives.mjs"), engine, ...passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir")], { stdio: "inherit" });
  summary.push([`history arrives ${engine}`, run.status === 0 ? "passed" : run.status === 2 ? "SKIPPED (browser not available)" : "FAILED"]);
}
const chromiumRan = !summary.some(([engine, result]) => engine === "chromium" && result.startsWith("SKIPPED"));
for (const script of chromiumRan ? ["handwritingTab.mjs"] : []) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), script), ...passthrough], { stdio: "inherit" });
  summary.push([script.replace(/\.mjs$/, ""), run.status === 0 ? "passed" : "FAILED"]);
}
// The feature scripts that were written one at a time and listed by no runner (2026-11-14 audit: they could rot
// unseen). Each is one Chromium run, with the window its usage line names; all pass against dist-browser today.
// Left out on purpose, because they fail against today's UI (checked again 2026-11-22; named with the reason in
// scripts/ci-reach-baseline.json): paragraphs.mjs (the 「收回原文」 request now needs child_id). measure.mjs, profileWorker.mjs and saveUnderWrites.mjs measure and take no
// pass/fail; touchHold.mjs and the slide scripts have their own npm scripts. The last row (bigInk … phoneViewTabs) was
// listed by no runner until 2026-11-22; each passed against dist-browser that day.
const FEATURES = [
  // A [[note/paragraph]] link lands on its paragraph, and typing afterwards stays where the caret was put.
  ["partLinkJump.mjs"], ["partLinkJump.mjs", "mobile-chrome"],
  // The notes stay where they are when a start cannot see them (no OPFS, a failed probe write, killed before the first save; storeStays.mjs).
  ["storeStays.mjs"],
  ["boardMotion.mjs"], ["boardCardUrl.mjs"], ["boardPhoneFull.mjs"], ["caretClearOfBar.mjs"], ["deleteLineTask.mjs"], ["imeTaskLine.mjs"], ["multilineTask.mjs"], ["multilineTask.mjs", "mobile-chrome"], ["caretClearOfBar.mjs", "tablet"], ["caretKeyboardMatrix.mjs"], ["caretClearOfBar.mjs", "ios"], ["caretClearOfBar.mjs", "tablet-desktop-site"], ["typeAtTheEnd.mjs"], ["tapBelowLastLine.mjs"], ["tapBelowLastBlock.mjs"], ["shortTypingLayout.mjs", "tablet"], ["shortTypingLayout.mjs", "mobile-chrome"], ["keyboardBarTabletLandscape.mjs"], ["typingShortMotion.mjs"], ["typingShortAnticipate.mjs"], ["endRoomNoJump.mjs"], ["imageTap.mjs"], ["imageTap.mjs", "mobile-chrome"], ["expandedPaneFillsWindow.mjs"], ["expandedPaneFillsWindow.mjs", "mobile-chrome"],
  ["handwritingFillsHeight.mjs"], ["inkToolbarInView.mjs"], ["keyboardScrollNoJitter.mjs"], ["noteScrollSteady.mjs"], ["pageClipboard.mjs"], ["pageFrameMove.mjs"], ["pageSelection.mjs"], ["penControls.mjs"], ["saveSticker.mjs"], ["stickerPanel.mjs"], ["embedSelect.mjs"], ["embedSelect.mjs", "mobile-chrome"],
  ["listBackNoJump.mjs", "mobile-chrome"], ["partLinks.mjs"], ["linkHoverPreview.mjs"], ["pdfNoteText.mjs"], ["phoneBackList.mjs"], ["scrollJitter.mjs"],
  ["sidebarSpringOpen.mjs"], ["textStylePopover.mjs"], ["touchFocusCaret.mjs"], ["journalWrite.mjs", "tablet"], ["journalWrite.mjs", "phone"], ["touchSelection.mjs"],
  // A block moved within a note: drag, undo, a linked paragraph still linked after a reload; a tapped picture's arrows.
  ["moveBlocks.mjs"], ["moveBlocks.mjs", "mobile-chrome"],
  // Two fingers never zoom the whole window and interface labels are not selectable (the old root rule put back must zoom).
  ["noPageZoom.mjs"], ["noPageZoom.mjs", "mobile-chrome"],
  ["bigInk.mjs"], ["contentTabRemovable.mjs"], ["phoneAiPanel.mjs"], ["phonePanelMotion.mjs"], ["phoneEveryPanel.mjs"], ["reviewCardFront.mjs"], ["reviewGroups.mjs"], ["splitNoteWraps.mjs"], ["phoneViewTabs.mjs"], ["phoneDragScroll.mjs"], ["phoneNoteTopBar.mjs"], ["phoneTypeSizes.mjs"], ["tabletViews.mjs"],
  // A window whose edges the system covers (status bar of an installed web app, a notch, the gesture bar): the top bar, the page, the bottom bar and
  // the modes without a bar keep clear of them, and with no insets the layout is the old one (--onden-safe-* set by the test; safeArea.mjs).
  ["safeArea.mjs"],
  // An installed web app on Android whose window lies under the status bar while the browser reports no inset (issue #3051): 24px is assumed.
  ["statusBar.mjs"],
  // The local edition has no sign-out and no membership gate, even with a check that never finishes (2026-11-23 owner report).
  ["localEditionNoGate.mjs"], ["localEditionNoGate.mjs", "mobile-chrome"],
  // The app opened again in the same tab, or brought back with back/forward, opens; a second tab really open at once is still kept out (issue #2165).
  ["sameTabReopen.mjs"], ["sameTabReopen.mjs", "mobile-chrome"],
  // The worker killed at random moments while edits keep coming: every edit answered "saved" is there after a reopen (2026-11-30, saving only what changed).
  ["crashReopen.mjs"], ["crashReopen.mjs", "mobile-chrome"],
  // The worker killed before a copy is saved: the log's replay makes the ids the page was answered with ({task} line, split).
  ["replayIds.mjs"], ["replayIds.mjs", "mobile-chrome"],
  // Text typed without a pause, then the tab, the browser or the browser process goes away: it is there on the next open.
  ["typingSurvivesClose.mjs"],
  // A task typed into a note shows on the 「功能」 panel within the save's own wait, not after the echo of the "changed" broadcast.
  ["taskPanelLatency.mjs"],
  // A handwritten note is born with its 「手寫」 tab from the ＋ sheet and from the empty note pane, desktop and tablet windows.
  ["handwritingBorn.mjs"],
  // A course note's weekly class times on a desktop and a touch tablet: set, shown in the grey line, today's class note made once and found again.
  ["courseSlots.mjs"],
  // A 580k-character note (phone window, CPU slowed 4×): one key's input handling stays far below the seconds it took
  // before (issue #2391), no save falls into the recovery panel, and the note is back after a pause and a reload.
  ["hugeNoteTyping.mjs", "--keys", "10", "--no-heap", "--max-processing", "500"],
  // The Tasks page as a calendar (issue #2513): a 待辦 row carried onto an hour and a day, a block moved to another day,
  // the month, the narrow week held upright and sideways; and a planned block dragged, stretched and keyed on the grid.
  ["tasksCalendar.mjs", "desktop"], ["tasksCalendar.mjs", "tablet"], ["tasksCalendar.mjs", "phone"],
  ["timelineDrag.mjs"], ["timelineDrag.mjs", "mobile-chrome"],
  // 記一筆 with nothing but a link (desktop and a tablet window): the worker refuses a bookmark, so one ordinary note keeps the link;
  // the 建立 menu has no 書籤.
  ["captureLinkBookmark.mjs"],
  ["captureOpening.mjs"],
  // A 70-card board panned, zoomed to titles only and back, a card selected and cleared. It prints frame times and
  // judges none of them, but it fails when the board cannot be built or driven, so it runs here to keep it working.
  ["bigBoardPerf.mjs"],
  // A scanned PDF page read by real text recognition (tesseract.js, its files served by the build itself): the text is like the
  // sample's, the page gets a text layer, a word is selected, 「劃線」 marks it and the mark stays after a reload, search finds it.
  // Here (daily), not on every pull request: the recogniser and its language data are megabytes to load.
  ["scanOcr.mjs"], ["scanOcr.mjs", "tablet"],
  // A new note's `# 標題⏎⏎內文` typed at once on fresh pages in WebKit: the first character after the newlines stays where it was typed; in Pixel 5 emulation a typed list keeps its order.
  ["typeAfterNewlines.mjs", "webkit"], ["typeAfterNewlines.mjs", "pixel"],
  // Text boxes and pictures on a 「手寫」 tab with PDF pages: put in, moved, sized, kept across a reload, gone with a deleted page and
  // back with its undo (desktop and the tablet size; emulation, not the device).
  ["handwritingLayers.mjs", "chromium"], ["handwritingLayers.mjs", "tablet"],
  // 「引用」 an area of the scanned page: a note quoting it is found by a word in the picture, and opening the PDF note from the search
  // palette scrolls to the line of the hit.
  ["regionQuoteText.mjs"], ["regionQuoteText.mjs", "tablet"],
  // After a rename, the notes that wrote [[old name]] are counted and one press keeps the old name as an alias.
  ["renameKeepsOldName.mjs"], ["renameKeepsOldName.mjs", "mobile-chrome"],
  // Opens again with no network, goes on after a cut download, and moves to a newer build without mixing the two
  // (offlineOpen.mjs; it makes the second build itself, dist-browser-next, about two minutes).
  ["offlineOpen.mjs"], ["offlineOpen.mjs", "mobile-chrome"],
  // A note whose text arrives after the person has already moved (wheel on a desktop, finger in a 390px window) stays where they left it.
  ["loadingScroll.mjs"], ["loadingScroll.mjs", "mobile-chrome"],
];
const dirArgs = passthrough.filter((arg, i, all) => arg === "--dir" || all[i - 1] === "--dir");
for (const [script, ...args] of chromiumRan ? FEATURES : []) {
  // --dir is passed only to the scripts that read it (the others take an engine as their first argument)
  const takesDir = readFileSync(join(dirname(smoke), script), "utf8").includes('"--dir"');
  const run = spawnSync(process.execPath, [join(dirname(smoke), script), ...args, ...(takesDir ? dirArgs : [])], { stdio: "inherit" });
  summary.push([[script.replace(/\.mjs$/, ""), ...args].join(" "), run.status === 0 ? "passed" : "FAILED"]);
}
// A student's day as ONE continuous session (dayWalk.mjs; steps in walk/steps.mjs): desktop 1280×800 and the owner's tablet
// (layout-audit/env.mjs TABLET_PROFILES "tablet-1204": 1204×714, 2 device pixels, touch). Needs Chromium like the feature scripts.
// The third run serves the folder from a sub-path (as a preview address does): the PDF worker once asked for the host's root.
for (const [profile, ...extra] of chromiumRan ? [["1280"], ["tablet-1204"], ["1280", "--prefix", "/onden/"]] : []) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "dayWalk.mjs"), profile, ...extra, ...dirArgs], { stdio: "inherit" });
  summary.push([`dayWalk ${profile}${extra.length ? ` ${extra.join(" ")}` : ""}`, run.status === 0 ? "passed" : "FAILED"]);
}
// The same walk for a student with a new space, on the tablet with both side panes open (dayWalkTablet.mjs; steps in walk/tabletSteps.mjs).
if (chromiumRan) {
  const run = spawnSync(process.execPath, [join(dirname(smoke), "dayWalkTablet.mjs"), ...dirArgs], { stdio: "inherit" });
  summary.push(["dayWalkTablet", run.status === 0 ? "passed" : "FAILED"]);
}
console.log("\n" + summary.map(([engine, result]) => `${engine.padEnd(14)} ${result}`).join("\n"));
// --require-engines (the scheduled CI job): a SKIPPED engine fails too, so a runner without the browsers is not a green night.
const requireEngines = process.argv.includes("--require-engines");
process.exit(summary.some(([, result]) => result === "FAILED" || (requireEngines && result.startsWith("SKIPPED"))) ? 1 : 0);
