import { useSyncExternalStore } from "react";

// The phone's bottom panels over the open note: the info panel (「有關｜AI」) and the AI panel, never both on screen.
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

/** The info panel is open (components/NodeInspector `sheet`). It covers the AI panel, which comes back as it was. */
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

/** The top bar's button: nothing or the bar opens half height; an open panel goes down to the bar. Over the info
 *  panel it takes that panel's place. */
export function toggleNoteAi(noteId: string): void {
  const now = state && state.noteId === noteId ? state : null;
  const covered = infoOpen;
  infoOpen = false;
  if (covered || !now || now.dismissed || now.height === "bar") set({ noteId, height: "half", dismissed: false });
  else set({ noteId, height: "bar", dismissed: false });
}

/** The title or the body taking the caret is the person leaving the info panel: it closes before the first key, so the
 *  caret is in sight. A half AI panel it covered goes down to the bar with it. Without an info panel over the note this
 *  does nothing; an AI panel yields only to typing. */
export function leaveNoteInfoForCaret(noteId: string): void {
  if (infoOpen) yieldNoteAiToEdit(noteId);
}

/** Typing in the note (its title or body) is the person leaving the panels over it, so the info panel closes and the
 *  half AI panel goes down to the bar; otherwise they would hide the lines being typed (the info panel is an overlay and
 *  tells the editor nothing). Scrolling and a full-height AI panel are deliberate and stay. */
export function yieldNoteAiToEdit(noteId: string): void {
  const aiYields = state?.noteId === noteId && state.height === "half";
  if (!aiYields) { closeNoteInfo(); return; }
  infoOpen = false; // one notification below, so the AI panel the info panel covered does not come back at half first
  setNoteAiHeight(noteId, "bar");
}

export function setNoteAiHeight(noteId: string, height: NoteAiHeight): void {
  set({ noteId, height, dismissed: false });
}

/** The bar's ✕ (and the panel's own): out of sight until the button or a pending answer brings it back. */
export function dismissNoteAi(noteId: string): void {
  set({ noteId, height: "bar", dismissed: true });
}

