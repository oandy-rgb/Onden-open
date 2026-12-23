import { expect, type Page } from "@playwright/test";
import { test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { publishSite, saveSiteDesign } from "./helpers";

// Where a note list shows its dates (design.list_date): on a phone the date sits on the title's
// first line however long the title is, unless the site chose the next line or none.
const measure = (tab: Page, title: string) => tab.evaluate((wanted) => {
  const link = [...document.querySelectorAll<HTMLAnchorElement>(".s-list--notes a")].find((a) => a.textContent === wanted)!;
  const date = link.closest("li")!.querySelector<HTMLElement>(".s-date")!;
  const lines = (element: Element) => { const range = document.createRange(); range.selectNodeContents(element); return [...range.getClientRects()]; };
  const [first, ...rest] = lines(link);
  const [at] = lines(date);
  return {
    shown: !!at, titleLines: 1 + rest.length,
    sameLine: !!at && Math.abs((at.top + at.bottom) / 2 - (first!.top + first!.bottom) / 2) <= 4,
    under: !!at && at.top >= (rest.at(-1) ?? first!).bottom - 2,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
}, title);

test("on a phone a list's date shares the title's first line, or goes where the site says", async ({ page, browser, makeSiteNote }) => {
  const short = `短題 ${Date.now()}`;
  const long = `很長很長的筆記標題，長到手機的一行一定放不下，需要換到第二行才看得完 ${Date.now()}`;
  // The first note may be drawn as the home page itself, outside the lists.
  await makeSiteNote(`首頁 ${Date.now()}`, "內文。");
  await makeSiteNote(short, "內文。");
  await makeSiteNote(long, "內文。");
  const reader = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  try {
    const tab = await reader.newPage();
    const show = async (list_date?: "below" | "hidden") => {
      await saveSiteDesign(page.request, { ...hostDefaultDesign(), ...(list_date && { list_date }) });
      await publishSite(page.request);
      await tab.goto((await page.request.get("/site/")).url());
    };
    await show();
    expect(await measure(tab, short)).toMatchObject({ sameLine: true, titleLines: 1, overflow: 0 });
    const wrapped = await measure(tab, long);
    expect(wrapped).toMatchObject({ sameLine: true, overflow: 0 });
    expect(wrapped.titleLines).toBeGreaterThan(1);
    await show("below");
    expect(await measure(tab, short)).toMatchObject({ sameLine: false, under: true });
    await show("hidden");
    expect(await measure(tab, short)).toMatchObject({ shown: false });
  } finally {
    await reader.close();
    await saveSiteDesign(page.request, hostDefaultDesign());
  }
});
