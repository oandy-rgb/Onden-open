// Clicking into a note before typing. The browser app shows a note while its backend is still opening, and the editor is
// not editable then (browserApp/BrowserAppShell.tsx): a script that types right away would type into nothing.

/** Wait until `editor` (a locator for one `.cm-content`) can be edited, click it, and wait until focus is in it. */
export async function clickIntoEditor(editor) {
  await editor.and(editor.page().locator("[contenteditable='true']")).waitFor();
  await editor.click();
  await editor.and(editor.page().locator(":focus")).waitFor();
}
