// The buttons of a selected picture or sticker stand clear of its handles (the corner ones reach 36 px out of a small one, the turn
// handle further down) and stay on the page, wherever it lies and however it is turned.
import { act, render } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { describe, expect, it } from "vitest";
import PageImageLayer from "../components/page/PageImageLayer";
import { PageImagesController } from "../lib/pageImages";

const PAGE = 390; // a phone: one page unit is one px here
const BUTTON = 44, ACTIONS_WIDTH = 92;

function Layer({ pics }: { pics: PageImagesController }) {
  const doc = useSyncExternalStore(pics.subscribe, pics.getSnapshot);
  return <PageImageLayer controller={pics} doc={doc} pageKey="page" pageWidth={PAGE} part="controls" mode="select" scale={1} />;
}

/** Where the buttons are, and the box around everything that can be taken hold of. */
function laidOut(place: { x: number; y: number; w: number; h: number; rot?: number }) {
  const pics = new PageImagesController({ initial: null, save: () => {} });
  const view = render(<Layer pics={pics} />);
  act(() => { pics.addImage("page", { ...place, src: "", alt: "s", art: { v: 1 } }); });
  const actions = view.container.querySelector<HTMLElement>(".page-image-actions")!;
  const right = PAGE - parseFloat(actions.style.getPropertyValue("--pi-actions-right"));
  const top = parseFloat(actions.style.getPropertyValue("--pi-actions-top"));
  view.unmount();
  const small = Math.min(place.w, place.h) < 96, reach = small ? 36 : 22, turn = (small ? 24 : 8) + 44;
  const a = ((place.rot ?? 0) * Math.PI) / 180, W = place.w / 2, H = place.h / 2;
  const points = [[-W - reach, -H - reach], [W + reach, -H - reach], [-W - reach, H + reach], [W + reach, H + reach], [-22, H + turn], [22, H + turn]]
    .map(([x, y]) => [place.x + W + x! * Math.cos(a) - y! * Math.sin(a), place.y + H + x! * Math.sin(a) + y! * Math.cos(a)] as const);
  const held = { left: Math.min(...points.map((p) => p[0])), right: Math.max(...points.map((p) => p[0])), top: Math.min(...points.map((p) => p[1])), bottom: Math.max(...points.map((p) => p[1])) };
  return { buttons: { left: right - ACTIONS_WIDTH, right, top, bottom: top + BUTTON }, held };
}

describe("the buttons of a selected sticker", () => {
  it.each([
    ["a small one in the middle", { x: 170, y: 400, w: 60, h: 60 }],
    ["a small one turned upside down", { x: 170, y: 400, w: 60, h: 60, rot: 180 }],
    ["one turned 45° near the top", { x: 130, y: 20, w: 130, h: 80, rot: 45 }],
    ["one near the top left", { x: 0, y: 10, w: 100, h: 100 }],
    ["a wide one at the top", { x: 10, y: 10, w: 370, h: 100 }],
  ])("%s: clear of every handle and on the page", (_name, place) => {
    const { buttons, held } = laidOut(place);
    const apart = buttons.bottom <= held.top || buttons.top >= held.bottom || buttons.right <= held.left || buttons.left >= held.right;
    expect([apart, buttons.left >= 0, buttons.right <= PAGE, buttons.top >= 0]).toEqual([true, true, true, true]);
  });
});
