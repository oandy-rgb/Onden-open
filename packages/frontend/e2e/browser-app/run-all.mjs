#!/usr/bin/env node
// The browser app's smoke test in every engine this machine has: Chromium (desktop), Chromium with a phone window,
// WebKit (desktop Safari's engine) and WebKit with an iPhone window (Playwright's projects `webkit` and `mobile-safari`),
// then handwritingTab.mjs (the note's 「手寫」 tab; skipped where Chromium cannot start).
//   node e2e/browser-app/run-all.mjs [--dir dist-browser] [--store indexeddb] [--part 2/3]   (every third script, from the second)
// After that, the feature scripts listed in FEATURES below. Then e2e/browser-app/quoteRegion.mjs (quoting an area of a handwriting page) in Chromium and its phone window.
// An engine that cannot be started (smoke.mjs exits 2) is reported as SKIPPED, never as a pass; the exit code is 1
// if any engine that ran failed. WebKit cannot be downloaded in some sandboxes (docs/architecture/browser-app.md §15).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values: { part, ...given } } = parseArgs({ options: { dir: { type: "string" }, store: { type: "string" }, part: { type: "string", default: "1/1" }, "require-engines": { type: "boolean", default: false } } });
const requireEngines = given["require-engines"];
const dirArgs = given.dir ? ["--dir", given.dir] : [];
const passthrough = [...dirArgs, ...(given.store ? ["--store", given.store] : [])];
const [mine, parts] = part.split("/").map(Number);
if (!(Number.isInteger(mine) && Number.isInteger(parts) && mine >= 1 && mine <= parts)) throw new Error(`--part takes k/n with 1 <= k <= n, not ${part}`);
const WINDOWS = ["chromium", "mobile-chrome"];
/** A script that hangs is a failure of its own and not the end of the job (which then names nothing). */
const LONGEST = 20 * 60_000;

const summary = [], took = [];
/** One script's result; the daily report reads a failure from this line (scripts/ciScheduledReport.mjs). */
const row = ([label, result]) => `${label.padEnd(14)} ${result}`;
let turn = 0;
/** Runs one script, when it falls in this part, and notes how it ended under `label`. `mayBeMissing`: exit 2 says its browser cannot start here. */
function run(label, script, args, { mayBeMissing = false } = {}) {
  if (turn++ % parts !== mine - 1) return;
  console.log(`\nstarting: ${label}`);
  const from = Date.now();
  const { status } = spawnSync(process.execPath, [join(here, script), ...args], { stdio: "inherit", timeout: LONGEST });
  const seconds = Math.round((Date.now() - from) / 1000);
  took.push([label, seconds]);
  const ended = [label, status === 0 ? "passed" : mayBeMissing && status === 2 ? "SKIPPED (browser not available)" : "FAILED"];
  summary.push(ended);
  // Said now and not only at the end: a job cut off by its time limit still names what failed before that, and what was running.
  console.log(`\nended after ${seconds} s:\n${row(ended)}\n`);
}

for (const engine of ["chromium", "mobile-chrome", "webkit", "mobile-safari"]) run(engine, "smoke.mjs", [engine, ...passthrough], { mayBeMissing: true });
// The scripts that drive one feature end to end (Chromium and Chromium with a phone window); they take no engine
// they cannot run on, and a failure is a failure.
for (const engine of WINDOWS) run(`quote ${engine}`, "quoteRegion.mjs", [engine, ...dirArgs]);
// A PDF scrolled page by page on a tablet-sized window (CPU slowed): no blank sheet at rest, the next page drawn before it arrives,
// the canvas pixels inside their budget (pdfScrollPicture.mjs; Chromium and its phone window — emulation, not a device).
for (const engine of WINDOWS) run(`pdf scroll ${engine}`, "pdfScrollPicture.mjs", [engine, ...dirArgs]);
// The browser takes the pixels of every canvas (a switch to another app and back; Chromium: Browser.crashGpuProcess): PDF pages and a
// handwriting note's strokes are drawn again with no scroll and no zoom (pdfContextLost.mjs, inkContextLost.mjs).
for (const engine of WINDOWS) run(`pdf context lost ${engine}`, "pdfContextLost.mjs", [engine, ...dirArgs]);
run("ink context lost chromium", "inkContextLost.mjs", dirArgs);
// 「列印／另存 PDF」 calls print() on the note, and a print that fails is said (printNote.mjs; Chromium and its phone window).
for (const engine of WINDOWS) run(`print ${engine}`, "printNote.mjs", [engine, ...dirArgs]);
// A table, a picture line and a formula typed by hand on a computer, with the browser's own focus: saved as typed, no stray tag.
run("type by hand chromium", "typeByHand.mjs", dirArgs);
// A note whose pages are listed in note_pages (blank pages and the pages of a PDF): shown in order, drawn on, kept across a reload; the notes made before look as they did.
for (const engine of WINDOWS) run(`note pages ${engine}`, "notePages.mjs", [engine, ...dirArgs]);
// A phone's 「有關」 under the note: 「資訊」 lands with its ＋ in reach, a PDF or handwriting page keeps the column, the tag card's name is centred.
run("note margin phone", "noteMarginPhone.mjs", dirArgs);
// In such a note's 「手寫」 tab: a blank page added after the page on screen, a page deleted and brought back with 「復原」,
// and pages picked from two PDFs (notePagesAddDelete.mjs; Chromium and its phone window).
for (const engine of WINDOWS) run(`note pages add/delete ${engine}`, "notePagesAddDelete.mjs", [engine, ...dirArgs]);
// On those PDF pages: 「劃線」 writes an excerpt into the note's own text (the 「內容」 tab comes back), 「移除」 and its 「復原」, 「→ 卡片」 keeps
// the mark, and a quoted area is added to 「內容」 as a picture (pdfTabMarks.mjs; Chromium and its phone window).
for (const engine of WINDOWS) run(`pdf tab marks ${engine}`, "pdfTabMarks.mjs", [engine, ...dirArgs]);
// A restore the browser cannot store is not said to be done, and a reload agrees with the screen (restoreNotKept.mjs; Chromium, its quota taken away).
run("restore not kept chromium", "restoreNotKept.mjs", dirArgs);
// Text typed into an attribute box and a table cell survives the page being hidden and closed without a blur
// (Chromium, and Chromium with a Pixel 5 window, which is an emulation, not a phone).
for (const engine of WINDOWS) run(`leave ${engine}`, "unsavedTextOnLeave.mjs", [engine, ...dirArgs], { mayBeMissing: true });
// A save the app itself refuses (a 501-character title) keeps the typed body in the recovery panel across a reload and another note.
for (const engine of WINDOWS) run(`refused save ${engine}`, "refusedSaveKeepsText.mjs", [engine, ...dirArgs], { mayBeMissing: true });
// The map page (mapPage.mjs): two notes get a place → two pins → a pin's card → 「打開」 → the place taken off → one pin; and WebGL
// taken away draws again. A desktop, a tablet and a phone window in one run (emulation, not devices).
run("map page desktop + tablet + phone", "mapPage.mjs", dirArgs);
// Back closes the newest surface and leaves the page (backClosesSurfaces.mjs; Chromium and its phone window).
for (const engine of WINDOWS) run(`back ${engine}`, "backClosesSurfaces.mjs", [engine, ...dirArgs]);
// The note-level view tests that drive the real app after the smoke test (one Chromium run each; they open their own
// desktop and phone windows). The handwriting tab: add it, draw, add a page, type in 內容, reload, take the tab away and add it back.
// Chromium is the engine they use: where smoke.mjs could not start it they are skipped too, never failed for it.
// A link to a task that is no note's line opens the task's sheet (desktop and phone window).
for (const engine of WINDOWS) run(`task link ${engine}`, "standaloneTaskLink.mjs", [engine, ...dirArgs]);
// Taking my notes to another device through one file: two fresh browser copies, a 2,000-note file, a page killed half way (addDeviceFile.mjs).
for (const engine of WINDOWS) run(`add device ${engine}`, "addDeviceFile.mjs", [engine, ...dirArgs], { mayBeMissing: true });
// This device's copy in the browser version: its file's name, and no restore that cannot bring notes back (deviceCopy.mjs; two fresh copies).
for (const engine of WINDOWS) run(`device copy ${engine}`, "deviceCopy.mjs", [engine, ...dirArgs], { mayBeMissing: true });
// A full backup downloaded and restored into a second, empty profile, and the restore screen itself (fullBackupRestore.mjs).
for (const engine of WINDOWS) run(`full backup ${engine}`, "fullBackupRestore.mjs", [engine, ...dirArgs], { mayBeMissing: true });
// The background damage check: a sound copy of ~400 notes is called sound without holding requests, and a copy damaged on purpose is
// found, said in plain words and not written again (integrityCheck.mjs; about three minutes each: the first check waits a minute).
for (const engine of WINDOWS) run(`integrity ${engine}`, "integrityCheck.mjs", [engine, ...dirArgs]);
// A file whose earlier versions did not all come: the screens that say so, the way back from Settings, the same file again, stopping waiting (historyArrives.mjs).
for (const engine of WINDOWS) run(`history arrives ${engine}`, "historyArrives.mjs", [engine, ...dirArgs], { mayBeMissing: true });
const chromiumRan = !summary.some(([engine, result]) => engine === "chromium" && result.startsWith("SKIPPED"));
if (chromiumRan) run("handwritingTab", "handwritingTab.mjs", passthrough);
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
  ["pressWalk.mjs"],
  // A download cut half way during the first open is asked for again; one that never comes is said to be that (startDownloadDropped.mjs).
  ["startDownloadDropped.mjs"],
  ["boardMotion.mjs"], ["boardCardUrl.mjs"], ["boardPhoneFull.mjs"], ["caretClearOfBar.mjs"], ["deleteLineTask.mjs"], ["imeTaskLine.mjs"], ["multilineTask.mjs"], ["multilineTask.mjs", "mobile-chrome"], ["caretClearOfBar.mjs", "tablet"], ["caretKeyboardMatrix.mjs"], ["caretClearOfBar.mjs", "ios"], ["caretClearOfBar.mjs", "tablet-desktop-site"], ["typeAtTheEnd.mjs"], ["tapBelowLastLine.mjs"], ["tapBelowLastBlock.mjs"], ["shortTypingLayout.mjs", "tablet"], ["shortTypingLayout.mjs", "mobile-chrome"], ["keyboardBarTabletLandscape.mjs"], ["typingShortMotion.mjs"], ["typingShortAnticipate.mjs"], ["endRoomNoJump.mjs"], ["imageTap.mjs"], ["imageTap.mjs", "mobile-chrome"], ["expandedPaneFillsWindow.mjs"], ["expandedPaneFillsWindow.mjs", "mobile-chrome"],
  ["handwritingFillsHeight.mjs"], ["inkToolbarInView.mjs"], ["inkToolbarPhone.mjs"], ["pageTurnKeepsPlace.mjs"], ["keyboardScrollNoJitter.mjs"], ["noteScrollSteady.mjs"], ["pageClipboard.mjs"], ["pageFrameMove.mjs"], ["pageSelection.mjs"], ["penControls.mjs"], ["saveSticker.mjs"], ["stickerPanel.mjs"], ["embedSelect.mjs"], ["embedSelect.mjs", "mobile-chrome"],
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
for (const [script, ...args] of chromiumRan ? FEATURES : []) {
  // --dir is passed only to the scripts that read it (the others take an engine as their first argument)
  const takesDir = readFileSync(join(here, script), "utf8").includes('"--dir"');
  run([script.replace(/\.mjs$/, ""), ...args].join(" "), script, [...args, ...(takesDir ? dirArgs : [])]);
}
// A student's day as ONE continuous session (dayWalk.mjs; steps in walk/steps.mjs): desktop 1280×800 and the owner's tablet
// (layout-audit/env.mjs TABLET_PROFILES "tablet-1204": 1204×714, 2 device pixels, touch). Needs Chromium like the feature scripts.
// The third run serves the folder from a sub-path (as a preview address does): the PDF worker once asked for the host's root.
for (const args of chromiumRan ? [["1280"], ["tablet-1204"], ["1280", "--prefix", "/onden/"]] : []) run(`dayWalk ${args.join(" ")}`, "dayWalk.mjs", [...args, ...dirArgs]);
// The same walk for a student with a new space, on the tablet with both side panes open (dayWalkTablet.mjs; steps in walk/tabletSteps.mjs).
if (chromiumRan) run("dayWalkTablet", "dayWalkTablet.mjs", dirArgs);

console.log(`\nseconds: ${took.sort(([, a], [, b]) => b - a).map(([label, s]) => `${label} ${s}`).join(", ")}`);
console.log("\n" + summary.map(row).join("\n"));
// --require-engines (the scheduled CI job): a SKIPPED engine fails too, so a runner without the browsers is not a green night.
process.exit(summary.some(([, result]) => result === "FAILED" || (requireEngines && result.startsWith("SKIPPED"))) ? 1 : 0);
