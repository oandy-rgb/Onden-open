// ConfirmDialog — the ONE in-app replacement for window.confirm()/alert().
//
// Imperative on purpose: the natives it replaces are called from plain event
// handlers across a dozen components, and threading per-host dialog state
// through each of them would be invasive for zero UX gain. confirmDialog()
// mounts its own React root on a body-level host, resolves with the user's
// answer, and unmounts — modal and one-shot, exactly like the natives.
//
// This file is only the entry: the dialog (ConfirmDialogRoot) loads the first
// time one is asked for, so it is not in the boot JS (scripts/check-boot-bundle.mjs).

import { loadConfirmDialog } from "./lateShell";

export type ConfirmDialogOptions = {
  /** Optional heading above the message. */
  title?: string;
  confirmLabel?: string;
  /** null = no cancel button (alert-style acknowledgement). */
  cancelLabel?: string | null;
  /** Tint the confirm button for destructive actions. */
  danger?: boolean;
};

/** Drop-in async replacement for window.confirm(). Resolves true on confirm,
 *  false on cancel / Escape / backdrop click. */
export async function confirmDialog(message: string, opts: ConfirmDialogOptions = {}): Promise<boolean> {
  const { openConfirmDialog } = await loadConfirmDialog();
  return openConfirmDialog(message, opts);
}

/** Drop-in async replacement for window.alert() — one OK button. */
export async function alertDialog(message: string, opts: Omit<ConfirmDialogOptions, "cancelLabel"> = {}): Promise<void> {
  await confirmDialog(message, { ...opts, cancelLabel: null });
}
