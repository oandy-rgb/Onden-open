// A page with typed words the server has not taken does not go into the note's room: the room's text would replace them on the
// screen, and a person who no longer sees their words types them again. The words go first.
import { expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping = true; });
import { NoteServer, Page, eachTestStartsClean, setTabs } from "./helpers/collabPages";

eachTestStartsClean();

it.each([["in the same tab", false], ["in a new tab", true]] as const)("the server takes no typing: the words stay on screen, and go into the note once before the room (%s)", async (_how, reopened) => {
  const server = new NoteServer();
  const page = new Page("ann", server);
  await page.load();
  setTabs(page);
  page.typingDown = true;
  page.type("mine", 1);
  await vi.advanceTimersByTimeAsync(2000);
  if (reopened) await page.reload(true);
  await page.open();
  await vi.advanceTimersByTimeAsync(2000);
  expect(page.inRoom).toBe(false);
  expect(page.text).toContain("mine");

  page.typingDown = false;
  await page.open();
  await vi.advanceTimersByTimeAsync(3000);
  expect(page.inRoom).toBe(true);
  expect(page.text.split("mine").length - 1).toBe(1);
  expect(server.body.split("mine").length - 1).toBe(1);
});
