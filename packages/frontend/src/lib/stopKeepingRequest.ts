// Settings' 「改回連著伺服器…」 asks the shell to show the dialog (settings/StopKeepingCopy.tsx), so the dialog stands outside the settings screen:
// that screen draws another layout when the window narrows, and once the erase has stopped saving the dialog may not go.
//
//   askToStopKeeping(hubUrl)                              // the settings row; `hubUrl` is gone to once the copy is erased
//   const { hubUrl, close } = useStopKeepingRequest()     // the shell: hubUrl is null until asked
import { useSyncExternalStore } from "react";
import { registerModuleState } from "./moduleState";

let asked: string | null = null;
const listeners = new Set<() => void>();
const set = (hubUrl: string | null) => {
  if (asked === hubUrl) return;
  asked = hubUrl;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function askToStopKeeping(hubUrl: string): void {
  set(hubUrl);
}

const close = () => set(null);

export function useStopKeepingRequest(): { hubUrl: string | null; close: () => void } {
  return { hubUrl: useSyncExternalStore(subscribe, () => asked), close };
}

registerModuleState({ name: "stopKeepingRequest", scope: "ui", clear: close });
