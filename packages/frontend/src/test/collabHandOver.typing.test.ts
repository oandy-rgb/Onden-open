// A room lets go of a note with words it never had: recorded typing takes the body over, and once the server has the words the
// note says it is saved (not the "unsaved" the draft was left with while the room had it).
import { expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping = true; });
import { NoteServer, Page, eachTestStartsClean, keptVersions, peopleOnNote, setTabs } from "./helpers/collabPages";

eachTestStartsClean();

it.each([["restarted and crashed", false], ["restarted and stored", true]] as const)("handed to recorded typing after the server %s: delivered, the status is saved", async (_what, stored) => {
  const { server, pages: [ann] } = await peopleOnNote("ann");
  ann!.disconnect();
  ann!.type("‹a›", 1);
  await vi.advanceTimersByTimeAsync(1000);
  await server.restart(stored);
  await ann!.reconnect();
  for (let turn = 0; turn < 600; turn++) await vi.advanceTimersByTimeAsync(100);
  expect(server.body).toContain("‹a›");
  expect({ inRoom: ann!.inRoom, status: ann!.status }).toEqual({ inRoom: false, status: "saved" });
});

// This page left after one of another person's words and before the next, and the room stored the two in one save: what the page
// shows is no text the note ever had. Recorded typing on it would be refused; the draft's own save is merged from it.
it("typed after leaving, on a text the note never had: it goes into the note", async () => {
  const { server, pages: [ann, bob] } = await peopleOnNote("ann", "bob");
  const wait = async (ms: number) => { for (let at = 0; at < ms; at += 100) await vi.advanceTimersByTimeAsync(100); };
  server.timing.idleFlushMs = 600; // (stored while the page that left still waits to hear it)
  bob!.type("‹b›", 0);
  await wait(300);
  ann!.leave();
  bob!.type("‹d›", 1);
  await wait(2500);
  expect({ here: ann!.text, note: server.body }).toEqual({ here: "‹b›\nstart\n", note: "‹b›\n‹d›\nstart\n" });
  ann!.type("‹c›", 2);
  await wait(20_000);
  expect(keptVersions).toEqual([]);
  expect(["‹b›", "‹c›", "‹d›"].filter((word) => server.body.split(word).length !== 2)).toEqual([]);
});

// The recorded words reach the server only after a room took the note over and ended again: the note's text with them is not what the
// page shows, so it is not what its next save was made on, or that save would take them out.
it("recorded words that arrive late are not taken out by what is typed after them", async () => {
  const server = new NoteServer();
  const ann = new Page("ann", server);
  setTabs(ann);
  await ann.load();
  const wait = async (ms: number) => { for (let at = 0; at < ms; at += 100) await vi.advanceTimersByTimeAsync(100); };
  let arrive = () => {};
  const slow = new Promise<void>((resolve) => { arrive = resolve; });
  const take = server.takeTyping.bind(server);
  server.takeTyping = async (...request) => { await slow; return take(...request); };
  ann.type("‹a›", 1);
  await wait(3000);
  await ann.open();
  await server.restart(false);
  await wait(30_000);
  arrive();
  await wait(100);
  ann.type("‹b›", 0);
  await wait(30_000);
  expect(["‹a›", "‹b›"].filter((word) => server.body.split(word).length !== 2)).toEqual([]);
});
