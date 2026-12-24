import { Annotation, Transaction } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";

/** Marks a dispatch as a programmatic sync (another note, a save's reflection, a restored caret), not a user edit:
 *  without it, pushing a new text in echoes back as a fake edit, and the autosave writes an identical version. */
export const ExternalSync = Annotation.define<boolean>();

/** Whose change a view update is.
 *  - "sync": the editor was given it (ExternalSync). The host already has it.
 *  - "room": another person's change in a live-editing room. The host's draft follows it, but nobody here typed it,
 *    so no menu opens and no toolbar closes for it.
 *  - "person": everything else: this person typing or moving the caret. */
export function changeOrigin(update: ViewUpdate): "sync" | "room" | "person" {
  if (update.transactions.some((tr) => tr.annotation(ExternalSync))) return "sync";
  return update.transactions.some((tr) => tr.annotation(Transaction.remote)) ? "room" : "person";
}
