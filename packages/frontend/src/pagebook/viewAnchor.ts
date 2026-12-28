// What a change of page sizes keeps at the top of the view. The part of the distance that lies on the page grows with
// the page (page units); the part that lies off it (the gutter above the first sheet or between two) is a fixed number
// of pixels and stays one. Scaling the gutter too moved a view resting at the top down by part of it on every
// widen-and-narrow (「放大畫面」 and Esc).

/** `y`: page units down from the page's top; `off`: CSS pixels above (negative) or below that page's box. */
export interface ViewAnchor { key: string; y: number; off: number }

type PageBox = { top: number; width: number; height: number };

export function anchorAtViewTop(key: string, page: PageBox, viewTop: number): ViewAnchor {
  const down = viewTop - page.top;
  const on = Math.min(page.height, Math.max(0, down));
  return { key, y: (on * 1000) / page.width, off: down - on };
}

/** How far to scroll so the anchored point is at the top of the view again. */
export function scrollToAnchor(anchor: ViewAnchor, page: PageBox, viewTop: number): number {
  return page.top + (anchor.y * page.width) / 1000 + anchor.off - viewTop;
}
