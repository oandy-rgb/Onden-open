// The buttons of a selected picture or sticker, as drawn: one or two of them, clear of the picture and its handles (the corner ones reach
// 36 px out of a small one, the turn handle further down) and on the page, wherever it lies and however it is turned.
import { act, render } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { describe, expect, it } from "vitest";
import PageImageLayer from "../components/page/PageImageLayer";
import { PageImagesController } from "../lib/pageImages";
import { buttonsAt, gap, handlesOf, pictureOf } from "./pictureButtonShapes";

const PAGE = 390; // a phone: one page unit is one px here

function Layer({ pics }: { pics: PageImagesController }) {
  const doc = useSyncExternalStore(pics.subscribe, pics.getSnapshot);
  return <PageImageLayer controller={pics} doc={doc} pageKey="page" pageWidth={PAGE} part="controls" mode="select" scale={1} onSplit={() => {}} onEdge={() => {}} />;
}

/** Where the buttons are drawn, and what they must stay clear of. */
function laidOut(place: { x: number; y: number; w: number; h: number; rot?: number }, art: Record<string, unknown>) {
  const pics = new PageImagesController({ initial: null, save: () => {} });
  const view = render(<Layer pics={pics} />);
  act(() => { pics.addImage("page", { ...place, src: "", alt: "s", art }); });
  const actions = view.container.querySelector<HTMLElement>(".page-image-actions")!;
  const at = { x: parseFloat(actions.style.getPropertyValue("--pi-actions-x")), y: parseFloat(actions.style.getPropertyValue("--pi-actions-y")) };
  const count = actions.querySelectorAll(".page-image-action").length as 1 | 2;
  view.unmount();
  const small = Math.min(place.w, place.h) < 96;
  return { count, buttons: buttonsAt(at, count), held: [pictureOf(place), ...handlesOf(place, small, { width: PAGE, height: 2000 })] };
}

/** A sticker with one stroke: its menu (a white edge, turning into strokes) is the second button. */
const DRAWN = { v: 1, box: { w: 10, h: 10 }, texts: [], images: [], ink: { strokes: [{ id: "s", points: [[1, 1], [9, 9]], color: "#000000", size: 2, toolId: "pen" }], shapes: [] } };

describe("the buttons of a selected sticker", () => {
  it.each([
    ["a small one in the middle", { x: 170, y: 400, w: 60, h: 60 }],
    ["a small one turned upside down", { x: 170, y: 400, w: 60, h: 60, rot: 180 }],
    ["one turned 45° near the top", { x: 130, y: 20, w: 130, h: 80, rot: 45 }],
    ["one near the top left", { x: 0, y: 10, w: 100, h: 100 }],
    ["a wide one at the top", { x: 10, y: 10, w: 370, h: 100 }],
  ])("%s: clear of the picture and every handle, and on the page", (_name, place) => {
    for (const art of [{ v: 1 }, DRAWN]) {
      const { buttons, held } = laidOut(place, art);
      for (const shape of held) expect(gap(buttons, shape)).toBeGreaterThan(0);
      expect(buttons.every((p) => p.x >= 0 && p.x <= PAGE && p.y >= 0)).toBe(true);
    }
  });

  it("counts the buttons it draws", () => {
    const place = { x: 170, y: 400, w: 60, h: 60 };
    expect([laidOut(place, { v: 1 }).count, laidOut(place, DRAWN).count]).toEqual([1, 2]);
  });
});
