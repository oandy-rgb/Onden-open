// A room lets go of a note with words it never had: recorded typing takes the body over, and once the server has the words the
// note says it is saved (not the "unsaved" the draft was left with while the room had it).
import { expect, it, onTestFinished, vi } from "vitest";

vi.hoisted(() => { (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping = true; });
import { NoteServer, Page, eachTestStartsClean, keptVersions, peopleOnNote, rooms, setTabs, tabs, times } from "./helpers/collabPages";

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

// Each page's record has the other's typing only up to what it was shown, and the one that hands over first has typed on since: the note then
// holds words of it the second record does not know of. Every deployment does this to two people (or one person's two devices) who are typing.
it.each((["two people", "one person twice"] as const).flatMap((who) => [[who, "stored", true], [who, "crashed", false]] as const))(
  "%s type on while the server restarts (%s): everything is in the note once, and nothing is left to put right by hand", async (who, _how, stored) => {
    const before = rooms.kind;
    onTestFinished(() => { rooms.kind = before; });
    rooms.kind = "eg-walker";
    const { server, pages: [ann, bo] } = who === "two people" ? await peopleOnNote("ann", "bo") : await tabs("one", "another");
    if (who !== "two people") for (const page of [ann!, bo!]) { await page.load(); await page.open(); }
    ann!.type("‹a1›", 0);
    await vi.advanceTimersByTimeAsync(200);
    bo!.type("‹b1›", 9);
    await vi.advanceTimersByTimeAsync(200);
    ann!.disconnect();
    bo!.disconnect();
    await server.restart(stored);
    ann!.type("‹a2›", 1);
    bo!.type("‹b2›", 9);
    await vi.advanceTimersByTimeAsync(1000);
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(500);
    await bo!.reconnect();
    for (let turn = 0; turn < 4; turn++) { await vi.advanceTimersByTimeAsync(10_000); ann!.sendTypingSoon(); bo!.sendTypingSoon(); }
    await server.room?.flush();
    expect({ times: ["‹a1›", "‹b1›", "‹a2›", "‹b2›"].map((word) => times(server.body, word)), kept: keptVersions }).toEqual({ times: [1, 1, 1, 1], kept: [] });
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
