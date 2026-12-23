import { chromium, expect, type Page } from "@playwright/test";
import { test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { publishSite, ready, saveSiteDesign, switchNoteView } from "./helpers";

// An inline formula is text on the line. It must not become a box of its own (a scroller sits on the line by its bottom
// edge, so the formula rides above the text, and it grows a scrollbar where the system draws one), a short one must not
// make its block scroll, and a long one must not push the page wider than the screen: the outermost block that holds it
// scrolls, whatever it is wrapped in (bold words, a link, a list, a quote, a collapsible callout). Headless Chromium
// hides scrollbars by default, which hid exactly this, so the reader starts with them drawn.
const terms = Array.from({ length: 20 }, (_, i) => `x_{${i}}`).join("+");
const row = Array.from({ length: 30 }, (_, i) => i + 1).join(" & ");
const LONG_TEXT = String.raw`\text{${"a long sentence in a text box ".repeat(8)}}`;
const SHORT: Record<string, string> = {
  sub: String.raw`x_i`,
  fraction: String.raw`\frac{a}{b}`,
  sum: String.raw`\sum_{i=1}^{n} x_i`,
  root: String.raw`\sqrt{\frac{1}{1+\frac{1}{x}}}`,
  hat: String.raw`\hat H`,
  pmatrix: String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`,
  smallmatrix: String.raw`\begin{smallmatrix}1&2\\3&4\end{smallmatrix}`,
  substack: String.raw`\sum_{\substack{i<n\\j<m}} a_{ij}`,
};
const LONG: Record<string, string> = {
  text: LONG_TEXT,
  leftright: String.raw`\left(${terms}\right)`,
  group: `{${terms}}`,
  longfraction: String.raw`\frac{${terms}}{n}`,
  matrix: String.raw`\begin{bmatrix}${row} \\ ${row}\end{bmatrix}`,
};
const WRAPPED = [
  "long-heading", "long-list", "long-bold", "long-italic", "long-link", "long-quote", "long-callout", "long-nested", "long-ol",
];
const NAMES = [
  ...Object.keys(SHORT).map(k => `short-${k}`), "short-heading", "short-list", "short-ol",
  ...Object.keys(LONG).map(k => `long-${k}`), ...WRAPPED, "lead-link", "plain-ref",
];

const PADDED = ["quote", "callout", "fold"];

type Measure = {
  scroller: string | null; outermost: boolean; shift: number; vbar: number; hbar: number; horizontal: number; ownScroller: boolean;
  firstItemRoom?: number; linkRoom?: number; left: number;
};

// Run in the page: measure each case under `rootSelector`.
async function measure(tab: Page, rootSelector: string) {
  return tab.evaluate((rootSelector) => {
    const below = (k: Element) => {
      const marker = document.createElement("i");
      marker.style.cssText = "display:inline-block;width:0;height:0";
      k.after(marker);
      const delta = k.getBoundingClientRect().bottom - marker.getBoundingClientRect().bottom;
      marker.remove();
      return delta;
    };
    const shift = (k: HTMLElement) => {
      const copy = k.cloneNode(true) as HTMLElement;
      copy.style.cssText = "display:inline;overflow:visible;vertical-align:baseline";
      k.after(copy);
      const plain = below(copy);
      copy.remove();
      return below(k) - plain;
    };
    const root = document.querySelector(rootSelector)!;
    const out: Record<string, Measure> = {};
    const pick = (text: string) => /^(short|long)-[a-z]+|^lead-link|^plain-ref/.exec(text)?.[0];
    for (const el of root.querySelectorAll<HTMLElement>("p, h1, h2, h3, h4, li, summary")) {
      // The innermost element that starts with the case name is the case (a list item, not the list around it).
      const name = pick(el.textContent ?? "");
      if (!name || out[name]) continue;
      if (name !== "long-callout" && el.tagName === "SUMMARY") continue;
      const k = el.querySelector<HTMLElement>(".katex");
      let scroller: HTMLElement | null = null;
      for (let up: HTMLElement | null = el; up && up !== root; up = up.parentElement) {
        if (getComputedStyle(up).overflowX !== "visible") { scroller = up; break; }
      }
      const box = scroller ?? el;
      const link = el.querySelector<HTMLElement>("a");
      out[name] = {
        scroller: scroller ? scroller.tagName.toLowerCase() : null,
        outermost: scroller?.parentElement === root,
        shift: k ? shift(k) : 0,
        // A scrollbar is what is left of the box after its borders (a quote has a rule down its side).
        vbar: box.offsetWidth - box.clientWidth - parseFloat(getComputedStyle(box).borderLeftWidth) - parseFloat(getComputedStyle(box).borderRightWidth),
        hbar: box.offsetHeight - box.clientHeight - parseFloat(getComputedStyle(box).borderTopWidth) - parseFloat(getComputedStyle(box).borderBottomWidth),
        horizontal: box.scrollWidth - box.clientWidth,
        ownScroller: k ? getComputedStyle(k).overflowX !== "visible" : false,
        firstItemRoom: el.tagName === "LI" ? el.getBoundingClientRect().left - box.getBoundingClientRect().left : undefined,
        linkRoom: name === "lead-link" && link ? link.getBoundingClientRect().left - box.getBoundingClientRect().left : undefined,
        left: (link ?? el).getBoundingClientRect().left,
      };
    }
    // The vertical padding of the outermost block that holds each `pad-` case.
    const padding: Record<string, string> = {};
    for (const block of root.children) {
      const name = /pad-[a-z]+-(?:math|plain)/.exec(block.textContent ?? "")?.[0];
      if (name) padding[name] = `${getComputedStyle(block).paddingTop} ${getComputedStyle(block).paddingBottom}`;
    }
    return { out, padding, page: document.documentElement.scrollWidth - innerWidth };
  }, rootSelector);
}

function check(m: Awaited<ReturnType<typeof measure>>, label: string) {
  expect.soft(Object.keys(m.out).sort(), label).toEqual([...NAMES].sort());
  expect.soft(m.page, `page at ${label}`).toBeLessThanOrEqual(1);
  for (const [name, c] of Object.entries(m.out)) {
    const at = `${name} ${label}`;
    expect.soft(c.ownScroller, at + ": the formula is not a scroll box").toBe(false);
    expect.soft(Math.abs(c.shift), at + ": baseline").toBeLessThan(0.5);
    expect.soft(c.vbar, at + ": vertical scrollbar").toBe(0);
    if (name.startsWith("short-")) {
      expect.soft(c.hbar, at + ": horizontal scrollbar").toBe(0);
      expect.soft(c.horizontal, at + ": nothing to scroll").toBeLessThanOrEqual(0);
    }
    if (name.startsWith("long-")) {
      expect.soft(c.scroller, at + ": a block scrolls").not.toBeNull();
      expect.soft(c.outermost, at + ": the outermost block is the one that scrolls").toBe(true);
      // A long fraction fits a desktop column (its text is the shortest of the five).
      if (!(name === "long-longfraction" && label.endsWith("1280"))) expect.soft(c.horizontal, at + ": the block has more to show").toBeGreaterThan(0);
    }
    // Three-digit numbers (and "1000.") must have room to the left of the item text.
    if (name.endsWith("-ol")) expect.soft(c.firstItemRoom, at + ": room for the numbers").toBeGreaterThanOrEqual(40);
  }
  // A block with padding of its own keeps it when it holds a formula.
  expect.soft(Object.keys(m.padding).sort(), label).toEqual(PADDED.flatMap(b => [`pad-${b}-math`, `pad-${b}-plain`]).sort());
  for (const b of PADDED) expect.soft(m.padding[`pad-${b}-math`], `padding of a ${b} with a formula ${label}`).toBe(m.padding[`pad-${b}-plain`]);
  // A link at the start of a line keeps room for its focus ring inside the scrolling box, and the text has not moved.
  expect.soft(m.out["lead-link"]!.linkRoom, `lead-link focus ring ${label}`).toBeGreaterThanOrEqual(4);
  expect.soft(Math.abs(m.out["lead-link"]!.left - m.out["plain-ref"]!.left), `lead-link has not moved ${label}`).toBeLessThan(0.5);
}

test("inline formulas stay text on the line: short ones never scroll, long ones scroll their block and not the page", async ({ page, makeSiteNote }) => {
  const lines = [
    "plain-ref a paragraph without a formula, for where text starts.",
    "[lead-link](https://example.com/) opens a paragraph that has $x_i$ in it.",
    ...Object.entries(SHORT).map(([k, t]) => `short-${k} lead $${t}$ tail.`),
    "## short-heading head $x_i$ and $\\frac{a}{b}$",
    "- short-list item $\\frac{a}{b}$ and $x_i$",
    "998. short-ol one $\\frac{a}{b}$\n999. two\n1000. three",
    ...Object.entries(LONG).map(([k, t]) => `long-${k} lead $${t}$ tail.`),
    `## long-heading head $${LONG_TEXT}$`,
    `- long-list item $${LONG_TEXT}$`,
    `- long-bold item **bold $${LONG_TEXT}$**`,
    `- long-italic item *italic $${LONG_TEXT}$*`,
    `- long-link item [link $${LONG_TEXT}$](https://example.com/)`,
    `> long-quote inside a quote $${LONG_TEXT}$`,
    `> [!tip]- long-callout title $${LONG_TEXT}$\n> the body of the callout`,
    ...PADDED.flatMap(b => [`pad-${b}-math with $x_i$`, `pad-${b}-plain without`].map(text => ({ quote: `> ${text}`, callout: `> [!tip] title\n> ${text}`, fold: `> [!tip]- ${text}\n> the body` })[b]!)),
    `- outer item\n  - long-nested item $${LONG_TEXT}$`,
    `998. long-ol one $${LONG_TEXT}$\n999. two\n1000. three`,
  ];
  const note = await makeSiteNote(`InlineMath${Date.now()}`, lines.join("\n\n"));
  const footnoted = await makeSiteNote(`FootnoteMath${Date.now()}`, `A sentence[^long].\n\n[^long]: ${"$"}${LONG_TEXT}${"$"}`);
  const publish = async () => {
    await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false } });
    await publishSite(page.request);
    const res = await page.request.get(`/site/${note.slug}`);
    expect(res.ok()).toBe(true);
    return res.url();
  };
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    const url = await publish();
    for (const width of [1280, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 844 }, storageState: { cookies: [], origins: [] } });
      const tab = await context.newPage();
      await tab.goto(url);
      await tab.evaluate(() => document.fonts.ready.then(() => true));
      check(await measure(tab, ".s-article__body"), `published article at ${width}`);
      // The same formula in a footnote (issue 3078: it once sat in a side column and widened the page).
      await tab.goto(new URL(`/site/${footnoted.slug}`, url).href);
      await expect(tab.locator(".s-article__body section.footnotes .katex")).toBeVisible();
      expect(await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth), `footnote at ${width}`).toBeLessThanOrEqual(1);
      await context.close();
    }
    // The note preview in the app: the same blocks, the same rule.
    for (const width of [1280, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 844 }, baseURL: new URL(url).origin, storageState: await page.context().storageState() });
      const tab = await context.newPage();
      await ready(tab, `/?view=notes&node=${note.id}`);
      await switchNoteView(tab, "preview");
      await expect(tab.locator(".note-document .obsidian-preview .katex-html").first()).toBeVisible();
      await tab.evaluate(() => document.fonts.ready.then(() => true));
      check(await measure(tab, ".note-document .obsidian-preview"), `app preview at ${width}`);
      await context.close();
    }
  } finally { await browser.close(); }
});
