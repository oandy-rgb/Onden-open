// Erasing this browser's own copy of the notes, asked from a screen of the app that must not import the browser version (src/browserApp is entered from
// browser.html only). The browser version's shell registers how; no other build has a copy to erase.
//
//   registerCopyEraser(() => eraseBrowserCopy(client))   // browserApp/BrowserAppShell.tsx, once its worker is bridged
//   await eraseThisBrowserCopy()                         // rejects when there is no copy here or the browser would not erase it
import { registerModuleState } from "./moduleState";

let erase: (() => Promise<void>) | null = null;

export function registerCopyEraser(how: () => Promise<void>): void {
  erase = how;
}

export async function eraseThisBrowserCopy(): Promise<void> {
  if (!erase) throw new Error("this page has no copy of its own to erase");
  await erase();
}

registerModuleState({ name: "copyEraser", scope: "page", clear: () => { erase = null; } });
