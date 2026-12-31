// Dialogs and cards of the shell that nobody sees at first paint: each is fetched when it is
// first rendered, so none of them is in the boot JS (scripts/check-boot-bundle.mjs). The loader
// is the same function the screen's lazyWithReload() calls; lib/offlineWarmup.ts fetches them all ahead
// (loadLateShellScreens) so they also open offline.
export const loadTagDeleteConfirm = () => import("./TagDeleteConfirm");
export const loadTagMoveConfirm = () => import("./TagMoveConfirm");
export const loadMoveToSpaceConfirm = () => import("./MoveToSpaceConfirm");
// 「移到這裡／也放在這裡」 after a note is let go on another note in the sidebar.
export const loadSidebarDropChoice = () => import("./SidebarDropChoice");
export const loadShortcutsCheatsheet = () => import("./ShortcutsCheatsheet");
export const loadTimeZoneAsk = () => import("./TimeZoneAsk");
// The 「移動…」 list under the note's breadcrumb and the phone's location bar: only after a tap.
// The confirm / alert box and the note colour choice open from plain handlers (ConfirmDialog, NoteColorDialog load them).
export const loadConfirmDialog = () => import("./ConfirmDialogRoot");
export const loadNoteColorDialog = () => import("./NoteColorDialogRoot");
export const loadNoteParentPicker = () => import("./NoteParentPicker");
// The account sheet behind the top bar's avatar (components/AppTopbar.tsx) and its panel: only after a tap.
export const loadAccountSheet = () => import("./AccountSheet");
export const loadAccountPanel = () => import("./AccountPanel");

const LATE_SHELL_SCREENS: ReadonlyArray<() => Promise<unknown>> = [
  loadTagDeleteConfirm,
  loadTagMoveConfirm,
  loadMoveToSpaceConfirm,
  loadSidebarDropChoice,
  loadShortcutsCheatsheet,
  loadTimeZoneAsk,
  loadNoteParentPicker,
  loadConfirmDialog,
  loadNoteColorDialog,
  loadAccountSheet,
  loadAccountPanel,
];

/** Fetches every screen above (lib/offlineWarmup), one at a time like the rest of the warm-up. */
export async function loadLateShellScreens(): Promise<void> {
  for (const load of LATE_SHELL_SCREENS) await load();
}
