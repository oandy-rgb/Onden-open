import { loadNoteColorDialog } from "./lateShell";

// The colour choice for one note, for where no menu is at hand (the ⌘K palette's 「設定顏色」).
// The dialog (NoteColorDialogRoot) loads when it is opened, not with the app (scripts/check-boot-bundle.mjs).
export function openNoteColorDialog(nodeId: string): void {
  void loadNoteColorDialog().then((m) => m.openNoteColorDialogNow(nodeId));
}
