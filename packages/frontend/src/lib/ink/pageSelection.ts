// A selection on a handwriting (or PDF) page: the set of things that were selected, and everything done to
// them. It is the set, not the rectangle that was dragged: what comes to lie under the frame later is not in
// it. The caller never learns which of the page's three stores (ink, text boxes, pictures) an item lives in.
//
//   const picked = selectInRect(stores, "page", rect);      // null: nothing there
//   const kept = presentSelection(stores, picked);          // what vanished (undo, another device) leaves
//   const box = selectionBox(stores, kept, pageSize);       // hugs the whole things, with a small margin
//   const steps = reshapeSelection(stores, kept, { from: box, to }, pageSize);  // which stores changed
//
// An edit returns which stores it changed; the caller groups its writes into one undo step (lib/editOrder).

import type { PageImage } from "@onden/markdown/page-images";
import type { PageTextBox } from "@onden/markdown/page-text";
import { isEmptyInkClip, type InkClip } from "./clip";
import { mapImage, mapTextBox, type FrameMap } from "./frameTransform";
import { extractLayers, imageRect, isEmptyLayers, layersInRect, textBoxRect, type PageClipLayers } from "./pageClip";
import type { InkRect, InkSelection } from "./select";

export type PageSelection = InkSelection & { page: string; textIds: string[]; imageIds: string[] };
export type SelectionSteps = { ink: number; text: number; image: number };

/** The ink of one page, as the engine drawing it offers it. */
type SelectionInk = {
  itemsInRect(rect: InkRect): InkSelection;
  presentItems(selection: InkSelection): InkSelection;
  selectionBounds(selection: InkSelection): InkRect | null;
  copyItems(selection: InkSelection): InkClip;
  transformItems(selection: InkSelection, map: FrameMap): boolean;
  removeItems(selection: InkSelection): boolean;
};
type LayerHistory = { readonly historyVersion: number };
type SelectionTexts = LayerHistory & {
  boxes(page: string): readonly PageTextBox[];
  placeBoxes(page: string, ids: readonly string[], place: (box: PageTextBox) => Partial<PageTextBox>): void;
  removeBoxes(page: string, ids: readonly string[]): void;
};
type SelectionImages = LayerHistory & {
  images(page: string): readonly PageImage[];
  placeImages(page: string, ids: readonly string[], place: (image: PageImage) => Partial<PageImage>): void;
  removeImages(page: string, ids: readonly string[]): void;
};
export type SelectionStores = {
  /** Null while the page is far off screen (no engine): its ink is then left as it was selected. */
  ink(page: string): SelectionInk | null;
  texts: SelectionTexts | null;
  images: SelectionImages | null;
};

/** Space between the selected things and the frame around them (page units). */
const MARGIN = 12;

const count = (s: PageSelection) => s.strokeIds.length + s.shapeIds.length + s.textIds.length + s.imageIds.length;
const hasInk = (s: PageSelection) => s.strokeIds.length + s.shapeIds.length > 0;
const contents = (stores: SelectionStores, page: string) => ({ texts: stores.texts?.boxes(page) ?? [], images: stores.images?.images(page) ?? [] });

/** What a dragged rectangle picks up, or null when there is nothing in it. */
export function selectInRect(stores: SelectionStores, page: string, rect: InkRect): PageSelection | null {
  const ink = stores.ink(page)?.itemsInRect(rect) ?? { strokeIds: [], shapeIds: [] };
  const picked = { page, ...ink, ...layersInRect(contents(stores, page), rect) };
  return count(picked) ? picked : null;
}

/** The selection without what is no longer on the page; the same object when nothing left, null when everything did. */
export function presentSelection(stores: SelectionStores, selection: PageSelection): PageSelection | null {
  const engine = stores.ink(selection.page);
  const ink = engine ? engine.presentItems(selection) : selection;
  const texts = new Set((stores.texts?.boxes(selection.page) ?? []).map((box) => box.id));
  const images = new Set((stores.images?.images(selection.page) ?? []).map((image) => image.id));
  const next: PageSelection = {
    page: selection.page, strokeIds: ink.strokeIds, shapeIds: ink.shapeIds,
    textIds: selection.textIds.filter((id) => texts.has(id)), imageIds: selection.imageIds.filter((id) => images.has(id)),
  };
  if (count(next) === count(selection)) return selection;
  return count(next) ? next : null;
}

/** The frame: around the whole selected things, with a margin, kept on the page. Null while the ink of a
 *  selection that has some cannot be read (the page is far off screen). */
export function selectionBox(stores: SelectionStores, selection: PageSelection, page: { width: number; height: number }): InkRect | null {
  const engine = stores.ink(selection.page);
  if (!engine && hasInk(selection)) return null;
  const { texts, images } = contents(stores, selection.page);
  const textIds = new Set(selection.textIds), imageIds = new Set(selection.imageIds);
  const ink = engine && hasInk(selection) ? engine.selectionBounds(selection) : null;
  const rects = [
    ...(ink ? [ink] : []),
    ...texts.filter((box) => textIds.has(box.id)).map(textBoxRect),
    ...images.filter((image) => imageIds.has(image.id)).map(imageRect),
  ];
  if (rects.length === 0) return null;
  return {
    x1: Math.max(0, Math.floor(Math.min(...rects.map((r) => r.x1)) - MARGIN)),
    y1: Math.max(0, Math.floor(Math.min(...rects.map((r) => r.y1)) - MARGIN)),
    x2: Math.min(page.width, Math.ceil(Math.max(...rects.map((r) => r.x2)) + MARGIN)),
    y2: Math.min(page.height, Math.ceil(Math.max(...rects.map((r) => r.y2)) + MARGIN)),
  };
}

/** An independent copy of the selected things; null when the ink among them cannot be read. */
export function copySelection(stores: SelectionStores, selection: PageSelection): { ink: InkClip | null; layers?: PageClipLayers } | null {
  const engine = stores.ink(selection.page);
  if (!engine && hasInk(selection)) return null;
  const ink = engine && hasInk(selection) ? engine.copyItems(selection) : null;
  const layers = extractLayers(contents(stores, selection.page), selection);
  return { ink: ink && !isEmptyInkClip(ink) ? ink : null, ...(isEmptyLayers(layers) ? {} : { layers }) };
}

const stepsOf = (layer: LayerHistory | null, edit: () => void): number => {
  if (!layer) return 0;
  const before = layer.historyVersion;
  edit();
  return layer.historyVersion === before ? 0 : 1;
};

/** Move and scale the selected things, and only them, by `map`. */
export function reshapeSelection(stores: SelectionStores, selection: PageSelection, map: FrameMap, page: { width: number; height: number }): SelectionSteps {
  const { page: key, textIds, imageIds } = selection;
  const engine = stores.ink(key);
  return {
    ink: engine && hasInk(selection) && engine.transformItems(selection, map) ? 1 : 0,
    text: textIds.length ? stepsOf(stores.texts, () => stores.texts!.placeBoxes(key, textIds, (box) => mapTextBox(box, map, page))) : 0,
    image: imageIds.length ? stepsOf(stores.images, () => stores.images!.placeImages(key, imageIds, (image) => mapImage(image, map, page))) : 0,
  };
}

export function removeSelection(stores: SelectionStores, selection: PageSelection): SelectionSteps {
  const { page: key, textIds, imageIds } = selection;
  const engine = stores.ink(key);
  return {
    ink: engine && hasInk(selection) && engine.removeItems(selection) ? 1 : 0,
    text: textIds.length ? stepsOf(stores.texts, () => stores.texts!.removeBoxes(key, textIds)) : 0,
    image: imageIds.length ? stepsOf(stores.images, () => stores.images!.removeImages(key, imageIds)) : 0,
  };
}
