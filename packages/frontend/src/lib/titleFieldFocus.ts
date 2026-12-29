// Putting the focus in a new note's title field and keeping it there (lib/cardTitleFocus.ts says which field was
// asked for). Apart from it so that only the screens with such a field load this.
import { isImeComposing } from "./keys";
import { holdFor, lineOf, type WordsPlace } from "./typingHold";

/** A title field as the place for words held while its note was being made. */
function titlePlace(field: HTMLInputElement | HTMLTextAreaElement): WordsPlace {
  return {
    shows: (noteId) => field.isConnected && field.dataset.noteId === noteId,
    focus() {
      field.focus();
      return document.activeElement === field;
    },
    put(words) {
      const title = lineOf(words);
      // Through the element's own setter, so the field's change handler hears it as typing.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, title);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.setSelectionRange(title.length, title.length);
    },
  };
}

/** How long after a new note's field takes focus a closing dialog or menu is expected to take it back. */
const HANDED_BACK_MS = 1000;

/** A dialog or menu hands focus back to where it opened from as it closes, which can land after a new note's field
 *  has taken it. Call with that field focused. For a moment, `take` focus back when it lands on something that is not
 *  for typing, until the writer presses somewhere or Tabs out of the field. Returns a function that stops watching. */
export function reclaimFocus(take: () => void): () => void {
  const back = () => {
    const active = document.activeElement;
    if (active && !active.closest("input, textarea, select, [contenteditable], dialog[open]")) take();
  };
  const field = document.activeElement;
  const left = (e: Event) => { const key = e as KeyboardEvent; if (key.key === "Tab" && !isImeComposing(key)) stop(); };
  // A focused element that is removed leaves focus on the page without a focusin: look again shortly.
  const timers = [60, 250].map((ms) => window.setTimeout(back, ms));
  timers.push(window.setTimeout(() => stop(), HANDED_BACK_MS));
  const stop = () => {
    timers.forEach((id) => window.clearTimeout(id));
    window.removeEventListener("focusin", back, true);
    window.removeEventListener("pointerdown", stop, true);
    field?.removeEventListener("keydown", left, true);
  };
  // At once, so no key is typed into whatever it was handed back to.
  window.addEventListener("focusin", back, true);
  window.addEventListener("pointerdown", stop, true);
  field?.addEventListener("keydown", left, true);
  return stop;
}

/** Focus a title field and select its text, and keep the focus there (`reclaimFocus`). Returns a function that stops
 *  keeping it. */
export function focusTitleField(field: () => HTMLInputElement | HTMLTextAreaElement | null): () => void {
  let typed = false; // held text is in the field: selecting it again would let the next key replace it
  const take = () => { field()?.focus(); if (!typed) field()?.select(); };
  let stopKeeping = () => {};
  let stopped = false;
  const keep = () => {
    if (stopped) return;
    // What the writer typed since is not selected either.
    const first = field()?.value;
    stopKeeping = reclaimFocus(() => { typed ||= field()?.value !== first; take(); });
  };
  const target = field();
  const noteId = target?.dataset.noteId;
  const hold = noteId ? holdFor(noteId) : null;
  let release = () => {};
  if (hold && target) {
    release = hold.take(titlePlace(target), (hadText) => { typed = hadText; if (!hadText) take(); keep(); });
  } else {
    take();
    keep();
  }
  return () => { stopped = true; release(); stopKeeping(); };
}
