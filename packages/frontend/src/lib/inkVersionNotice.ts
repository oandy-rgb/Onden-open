// Kept apart from lib/ink/store, which reads through lib/data: lib/data/inkWriter shows this notice, and a data file
// may not import a module that imports the data layer's entry.
import { addToast } from "./appStore";
import { t } from "./i18n";

/** The one notice when a save met another device's change to the same strokes and the merge kept the other version
 *  (owner 2026-11-20: tell the person, never swap the drawing under the pen; decisions-canvas.md). The version this
 *  device sent is kept with the conflict in the inbox, where Revert brings it back. */
export function notifyInkVersionNotKept(): void {
  addToast(t("Another device changed the same strokes, and its version was kept. Yours is under Recent conflicts in the Inbox, where you can bring it back."), "info");
}
