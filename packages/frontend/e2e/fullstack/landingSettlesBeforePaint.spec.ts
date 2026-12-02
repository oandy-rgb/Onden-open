// The first screen a person can press is the screen the launch lands on (issue: a phone drew the notes list
// and its top bar, then reopened today's note over them ~0.2–0.5 s later, under a finger already on its way;
// e2e clicks saw 「visible → not stable → not visible」). Measured frame by frame from navigation: from the
// first frame where a control on the screen can be pressed, the open screen (phone tab, open note) and the
// control's place stay the same, and the pane's size class is set once.
import { test, expect, type Page } from "@playwright/test";
import { ready } from "./helpers";

type Frame = { at: number; reachable: boolean; rect: string; tab: string; node: string | null; paneSizes: string[] };

/** Records, every animation frame for `ms` after navigation, whether `selector` (the first drawn match) can be
 *  pressed — drawn, and the topmost element at its centre — where it is, and which screen is open. */
function recordFrames(selector: string, ms: number) {
  return ({ selector, ms }: { selector: string; ms: number }) => {
    const frames: Frame[] = [];
    const paneSizes: string[] = [];
    (window as unknown as { __frames: Frame[] }).__frames = frames;
    new MutationObserver((records) => {
      for (const r of records) {
        const v = (r.target as Element).getAttribute("data-pane-size");
        if (r.attributeName === "data-pane-size" && v) paneSizes.push(v);
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-pane-size"] });
    // A pane drawn with its size class already set is reported by its insertion, not an attribute change.
    new MutationObserver((records) => {
      for (const r of records) for (const n of Array.from(r.addedNodes)) {
        if (!(n instanceof Element)) continue;
        for (const el of [n, ...Array.from(n.querySelectorAll("[data-pane-size]"))]) {
          const v = el.getAttribute("data-pane-size");
          if (v) paneSizes.push(v);
        }
      }
    }).observe(document, { subtree: true, childList: true });
    const t0 = performance.now();
    const tick = () => {
      const el = Array.from(document.querySelectorAll<HTMLElement>(selector)).find((e) => e.checkVisibility({ visibilityProperty: true }));
      let reachable = false; let rect = "";
      if (el) {
        const r = el.getBoundingClientRect();
        rect = `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)}`;
        const hit = r.width > 0 && r.height > 0 ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
        reachable = !!hit && (hit === el || el.contains(hit));
      }
      const ws = document.querySelector("section.overview-workspace");
      frames.push({ at: Math.round(performance.now() - t0), reachable, rect, tab: ws?.getAttribute("data-mobile-tab") ?? "",
        node: new URL(location.href).searchParams.get("node"), paneSizes: [...paneSizes] });
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
}

async function framesAfterLoad(page: Page, selector: string): Promise<Frame[]> {
  const ms = 4000;
  await page.addInitScript(recordFrames(selector, ms), { selector, ms });
  await ready(page, "/");
  await expect.poll(async () => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames.at(-1)?.at ?? 0)).toBeGreaterThanOrEqual(ms);
  return page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
}

function assertSettled(frames: Frame[], what: string) {
  const first = frames.findIndex((f) => f.reachable);
  expect(first, `${what} can be pressed at some point after loading`).toBeGreaterThanOrEqual(0);
  const start = frames[first];
  const moved = frames.slice(first).find((f) => !f.reachable || f.rect !== start.rect || f.tab !== start.tab || f.node !== start.node);
  expect(moved ? `at ${moved.at}ms: ${JSON.stringify(moved)} (first pressable at ${start.at}ms: ${JSON.stringify(start)})` : null,
    `once ${what} can be pressed, the screen under it does not change`).toBeNull();
  const sizes = frames.at(-1)!.paneSizes;
  expect(new Set(sizes).size, `the pane's size class is set once (${sizes.join(" → ")})`).toBeLessThanOrEqual(1);
}

test.describe("phone (390x844)", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the first pressable screen is the landing note: the bottom bar is never drawn over a list that the note then replaces", async ({ page }) => {
    // The bottom bar is on every phone screen; what must not change under it is the open tab and note.
    assertSettled(await framesAfterLoad(page, ".mobile-bottom-nav"), "the bottom bar");
  });
});

test("computer (1440x900): the sidebar's Create stays where it was first drawn and the open note does not change", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  assertSettled(await framesAfterLoad(page, ".sb-bar-btn--icon[aria-label='Create']"), "the sidebar's Create");
});
