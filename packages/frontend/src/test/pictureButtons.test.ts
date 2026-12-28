// Where the buttons of a selected picture (one) or sticker (two) go: beside the picture as it is seen, clear of it and of every
// handle, on the paper, and in the part of the page on screen.
import { describe, expect, it } from "vitest";
import { actionsPlace } from "../lib/pageImages";
import { buttonsAt, gap, handlesOf, pictureOf, type P } from "./pictureButtonShapes";

const inside = (poly: P[], r: { x: number; y: number; w: number; h: number }) =>
  poly.every((p) => p.x >= r.x - 1e-6 && p.x <= r.x + r.w + 1e-6 && p.y >= r.y - 1e-6 && p.y <= r.y + r.h + 1e-6);

/** A seeded generator, so a failure names the case that made it. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

describe("the buttons of a selected picture", () => {
  it("stay beside a tilted picture, not beside the empty corner of the box around it", () => {
    // the owner's tablet: a wide picture turned about -33°, one button
    const box = { x: 120, y: 260, w: 420, h: 300, rot: -33 }, page = { width: 800, height: 1100 };
    const at = actionsPlace(box, false, page, { x: 0, y: 0, w: 800, h: 1100 }, 1);
    const distance = gap(buttonsAt(at, 1), pictureOf(box));
    expect(distance).toBeGreaterThan(0);
    expect(distance).toBeLessThanOrEqual(32);
  });

  it("stay beside an upright picture near the right edge with one button, not two buttons' width in", () => {
    const box = { x: 500, y: 200, w: 270, h: 200 }, page = { width: 800, height: 1100 };
    const at = actionsPlace(box, false, page, { x: 0, y: 0, w: 800, h: 1100 }, 1);
    expect(box.x + box.w - (at.x + 22)).toBeLessThanOrEqual(32);
    expect(gap(buttonsAt(at, 1), pictureOf(box))).toBeLessThanOrEqual(32);
  });

  it("stay on the part of the page that is on screen", () => {
    const box = { x: 100, y: 100, w: 300, h: 600 }, page = { width: 800, height: 1100 };
    const view = { x: 0, y: 300, w: 800, h: 400 };
    const at = actionsPlace(box, false, page, view, 1);
    expect(inside(buttonsAt(at, 1), view)).toBe(true);
    expect(gap(buttonsAt(at, 1), pictureOf(box))).toBeLessThanOrEqual(32);
  });

  it("are inside what is seen, over the picture and clear of its handles, when it fills the screen", () => {
    const box = { x: 0, y: 0, w: 390, h: 900 }, page = { width: 390, height: 900 }, view = { x: 0, y: 100, w: 390, h: 500 };
    const at = actionsPlace(box, false, page, view, 2);
    expect(inside(buttonsAt(at, 2), view)).toBe(true);
    for (const handle of handlesOf(box, false, page)) expect(gap(buttonsAt(at, 2), handle)).toBeGreaterThan(0);
  });

  it("do not swap sides while a picture is turned a degree at a time", () => {
    const page = { width: 800, height: 1100 }, view = { x: 0, y: 0, w: 800, h: 1100 };
    let keep: P | undefined, last: P | undefined, worst = 0;
    for (let rot = 0; rot <= 360; rot++) {
      const box = { x: 250, y: 350, w: 300, h: 200, rot };
      const at = actionsPlace(box, false, page, view, 1, keep);
      keep = { x: at.x - (box.x + 150), y: at.y - (box.y + 100) };
      if (last) worst = Math.max(worst, Math.hypot(at.x - last.x, at.y - last.y));
      last = at;
      expect(gap(buttonsAt(at, 1), pictureOf(box))).toBeLessThanOrEqual(32);
    }
    expect(worst).toBeLessThanOrEqual(32);
  });

  // Ten thousand places, sizes, turns and zooms for each count of buttons: a page 390–1400 px wide at the zoom drawn,
  // the view any part of it that shows some of the picture.
  for (const count of [1, 2] as const) {
    it(`touch no handle, stay on the paper and on screen, and stay near (${count} button${count > 1 ? "s" : ""})`, () => {
      const random = seeded(276 + count);
      let worstPlain = 0, worstSmall = 0, over = 0;
      for (let i = 0; i < 10_000; i++) {
        const zoom = 0.5 + random() * 2.5;
        const page = { width: (390 + random() * 610) * Math.max(1, zoom), height: (600 + random() * 800) * Math.max(1, zoom) };
        const w = 24 + random() * Math.min(page.width - 24, 600), h = 24 + random() * Math.min(page.height - 24, 600);
        const rot = random() < 0.25 ? 0 : Math.floor(random() * 360);
        const box = { x: random() * (page.width - w), y: random() * (page.height - h), w, h, rot };
        const vw = Math.min(page.width, 390 + random() * 800), vh = Math.min(page.height, 500 + random() * 500);
        const at0 = (from: number, size: number, max: number) => Math.max(0, Math.min(max - size, from - random() * size));
        const view = { x: at0(box.x + w / 2, vw, page.width), y: at0(box.y + h / 2, vh, page.height), w: vw, h: vh };
        const small = Math.min(w, h) < 96;
        const at = actionsPlace(box, small, page, view, count);
        const buttons = buttonsAt(at, count), label = JSON.stringify({ i, box, page, view });
        for (const handle of handlesOf(box, small, page)) expect(gap(buttons, handle), label).toBeGreaterThan(0);
        expect(inside(buttons, { x: 0, y: 0, w: page.width, h: page.height }), label).toBe(true);
        expect(inside(buttons, view), label).toBe(true);
        const distance = gap(buttons, pictureOf(box));
        if (distance === 0) { over++; continue; }
        if (small) worstSmall = Math.max(worstSmall, distance); else worstPlain = Math.max(worstPlain, distance);
      }
      expect(worstPlain).toBeLessThanOrEqual(32);
      expect(worstSmall).toBeLessThanOrEqual(48);
      expect(over).toBeLessThanOrEqual(20);
    }, 60_000);
  }
});
