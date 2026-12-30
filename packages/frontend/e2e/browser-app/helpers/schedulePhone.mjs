// A phone's 日程 page, said once for these scripts: 天／週／月 is a menu of the date row, the filter is under ⋯.
export const spanButton = (page) => page.getByRole("button", { name: "天、週或月", exact: true });
/** Show 天, 週 or 月. */
export async function showSpan(page, span) {
  await spanButton(page).click();
  await page.getByRole("menuitemradio", { name: span, exact: true }).click();
}
/** Which of the three is shown now. */
export const shownSpan = async (page) => (await spanButton(page).innerText()).trim()[0];
export const filterSheet = (page) => page.getByRole("dialog", { name: "篩選" });
export async function openFilter(page) {
  await page.getByRole("button", { name: "更多動作" }).click();
  await page.getByRole("menuitem", { name: /^篩選/ }).click();
  await filterSheet(page).waitFor();
}
export const closeFilter = (page) => filterSheet(page).getByRole("button", { name: "關閉" }).click();
/** On 天, press another day of the week row (the first one not shown). */
export const otherDay = (page) => page.locator(".cal-week-day:not([aria-current])").first().click();
