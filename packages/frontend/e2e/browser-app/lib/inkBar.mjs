// A button of the pen's toolbar, pressed wherever it is: in the bar, or on a phone in 「⋯」 (pen presets, 「貼上」, 「引用」,
// 「劃線」: InkToolbar).

/** `id`: a tool ("select", "quote", "mark"…) or "paste". `press`: how (a click unless told otherwise). */
export async function pressInk(page, id, press = (button) => button.click()) {
  const inBar = page.locator(`.ink-note-toolbar ${id === "paste" ? "[data-page-paste]" : `[data-ink-tool="${id}"]`}`);
  if (await inBar.count()) return press(inBar.first());
  await page.locator(".ink-note-toolbar [data-pdf-more]").first().click();
  await press(page.locator(`[data-ink-more-item="${id}"]`));
}
