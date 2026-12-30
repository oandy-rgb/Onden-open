// Open search (the command palette) from a phone page's head (components/phone/PhonePageHead): the shell owns
// the palette, so it says here how to open it, and the head asks.

import { registerModuleState } from "./moduleState";

let opener: (() => void) | null = null;
registerModuleState({ name: "searchRequest", scope: "ui", clear: () => { opener = null; } });

export function openSearch(): void {
  opener?.();
}

/** The shell's side; returns the unsubscribe. */
export function onSearchRequest(open: () => void): () => void {
  opener = open;
  return () => { if (opener === open) opener = null; };
}
