import { useSyncExternalStore } from "react";

// The phone's two panels of the open note: the info column from the right (「有關」) and the AI panel from the bottom.
// Where the phone's AI panel stands for the open note (docs/agents/decisions-ai-collaboration.md, 手機的 AI 面板).
// The panel is a bottom panel over the note with three heights; this is the only place that knows which one.
// It is tiny on purpose: the top bar's button and the host that mounts the panel load with the note, the panel
// itself (components/infoAi) only once it was opened. The state belongs to one note and one visit: another
// note shows nothing of it, and nothing is stored.

type NoteAiHeight = "bar" | "half" | "full";
/** `dismissed`: the person took the bar away; it comes back by itself only while an answer is pending. */
type State = { noteId: string; height: NoteAiHeight; dismissed: boolean } | null;

let state: State = null;
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The info column is open (components/NodeInspector `drawer`). It is modal: the note and the AI panel behind it stay as they were. */
let infoOpen = false;
function setNoteInfo(open: boolean): void {
  if (infoOpen === open) return;
  infoOpen = open;
  listeners.forEach((l) => l());
}
export const openNoteInfo = () => setNoteInfo(true);
export const closeNoteInfo = () => setNoteInfo(false);
export function useNoteInfoOpen(): boolean {
  return useSyncExternalStore(subscribe, () => infoOpen, () => false);
}

/** The panel of this note, or null when it was never opened for it in this visit. */
export function useNoteAiPanel(noteId: string): { height: NoteAiHeight; dismissed: boolean } | null {
  const now = useSyncExternalStore(subscribe, () => state, () => null);
  return now && now.noteId === noteId ? now : null;
}

/** The top bar's button: nothing or the bar opens half height; an open panel goes down to the bar. */
export function toggleNoteAi(noteId: string): void {
  const now = state && state.noteId === noteId ? state : null;
  if (!now || now.dismissed || now.height === "bar") set({ noteId, height: "half", dismissed: false });
  else set({ noteId, height: "bar", dismissed: false });
}

/** Typing in the note (its title or body) is the person leaving the half AI panel over it: it goes down to the bar,
 *  otherwise it would hide the lines being typed. Scrolling and a full-height AI panel are deliberate and stay. */
export function yieldNoteAiToEdit(noteId: string): void {
  if (state?.noteId === noteId && state.height === "half") setNoteAiHeight(noteId, "bar");
}

export function setNoteAiHeight(noteId: string, height: NoteAiHeight): void {
  set({ noteId, height, dismissed: false });
}

/** The bar's ✕ (and the panel's own): out of sight until the button or a pending answer brings it back. */
export function dismissNoteAi(noteId: string): void {
  set({ noteId, height: "bar", dismissed: true });
}

