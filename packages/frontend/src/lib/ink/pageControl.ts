// What on a page is a control and not paper. A control belongs to whoever touches it, the pen included: the
// touch is left to the browser (so it becomes a click or places a caret) and is never a stroke. A hand
// resting there while the pen writes is still a palm (touchSplit.ts).
// The one list, read by the touch layer (touchSplit.ts) and the engine (engine.ts).
//
// Drag surfaces (the selection frame, its corners, a picture's box and corners) are deliberately not here:
// they work through pointer events, and a pen on them must still be kept from scrolling the page. A control
// that is none of the elements below marks itself (or the layer it lies in) with `data-page-control`.

const PAGE_CONTROL = "button, input, textarea, select, label, a[href], [role=button], [data-page-control]";

export function isPageControl(target: EventTarget | null): boolean {
  const element = target as Partial<Element> | null;
  return typeof element?.closest === "function" && element.closest(PAGE_CONTROL) !== null;
}
