/**
 * The one answer to 「was this focus put there by the keyboard?」, for the focus ring (styles/global.css).
 *
 * The browser's own `:focus-visible` guesses from what happened before: a script's `focus()` in a `pointerdown` handler (a
 * drawing page taking the keys) draws the ring on a tap when nothing had focus yet, or when a text field had it last. So the
 * last real input decides here: focus that arrives after a finger, pen or mouse press is marked until it leaves, and the
 * stylesheet draws no ring on a marked element. Tab and every other key put the ring back for whatever they reach.
 *
 * Text fields are never marked: their own focus mark says where typing goes, however they got it.
 */
const POINTER_FOCUS = "data-pointer-focus";

const TEXT_ENTRY = "textarea, [contenteditable]:not([contenteditable='false']), "
  + "input:not([type='button'], [type='submit'], [type='reset'], [type='checkbox'], [type='radio'], [type='range'], [type='color'], [type='file'], [type='image'])";

export function installPointerFocusMarker(doc: Document = document): () => void {
  const win = doc.defaultView!;
  let pointed = false;
  const onPointer = () => { pointed = true; };
  const onKey = () => { pointed = false; };
  const onFocusIn = (e: FocusEvent) => {
    const el = e.target;
    if (el instanceof Element) el.toggleAttribute(POINTER_FOCUS, pointed && !el.matches(TEXT_ENTRY));
  };
  const onFocusOut = (e: FocusEvent) => { if (e.target instanceof Element) e.target.removeAttribute(POINTER_FOCUS); };
  // Capture: heard before the handler that calls focus(). Presses and keys are heard on the window, where this listener is
  // installed first: an open dialog stops a page key there (ui/Modal), before the document would hear it.
  win.addEventListener("pointerdown", onPointer, true);
  win.addEventListener("keydown", onKey, true);
  doc.addEventListener("focusin", onFocusIn, true);
  doc.addEventListener("focusout", onFocusOut, true);
  return () => {
    win.removeEventListener("pointerdown", onPointer, true);
    win.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("focusin", onFocusIn, true);
    doc.removeEventListener("focusout", onFocusOut, true);
  };
}
