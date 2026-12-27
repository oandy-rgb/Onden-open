/** What scrolls what sits in `from`: itself or its nearest ancestor that scrolls up and down and holds more than
 *  it shows, else the page (a phone; also the answer for `null`). Which layer that is differs by layout, so it is
 *  asked, never assumed. The page's own box moves with the scroll: what of it can be seen is the window's. */
export function scrollerAt(from: Element | null): HTMLElement {
  for (let el = from; el; el = el.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) return el as HTMLElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}
