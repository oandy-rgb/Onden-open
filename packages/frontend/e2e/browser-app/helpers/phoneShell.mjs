// Where a phone keeps what a computer's top bar holds, said once for these scripts. A phone has no top bar: each page
// draws its own head (components/phone/PhonePageHead), and the account, Settings and the sync state are in 「更多」.
export const listHead = (page) => page.locator(".obsidian-sidebar > .phone-page-head");
export const listMore = (page) => listHead(page).locator(".phone-page-head__more");
export const moreTab = (page) => page.locator(".mobile-bottom-nav").getByRole("button", { name: /^更多/ });
/** 「更多」's first row: it opens the account sheet. */
export const accountRow = (page) => page.locator(".mobile-more-who");
export const accountSettings = (page) => page.locator(".account-dialog").getByRole("button", { name: "設定", exact: true });
export async function openAccount(page) {
  await moreTab(page).click();
  await accountRow(page).click();
}
export async function openSettings(page) {
  await openAccount(page);
  await accountSettings(page).click();
}

// The scripts that run at both widths: a window this narrow is drawn as a phone (the app's own 900px).
const isPhone = (page) => (page.viewportSize()?.width ?? 1280) <= 900;
/** What opens the account on any width: 「更多」 on a phone, the top bar's avatar on a computer. Visible once the app is open. */
export const accountOpener = (page) => (isPhone(page) ? moreTab(page) : page.locator(".user-chip").filter({ visible: true }).first());
export async function openAccountAnyWidth(page, options) {
  await accountOpener(page).click(options);
  if (isPhone(page)) await accountRow(page).click(options);
}
/** One thing from the notes list's ⋯ (建立, 搜尋筆記…); on a computer these are buttons of the sidebar itself. */
export async function listMenu(page, name) {
  await listMore(page).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
/** The open note's own ⋯. By its name alone it is also the notes list's, which a phone shows until the note has opened. */
export const noteMore = (page) => page.locator(".note-actions-overflow > .note-actions-more-btn").first();
