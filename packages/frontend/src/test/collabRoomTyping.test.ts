// @vitest-environment jsdom
// What a page still had when it left a live-editing room (engine B) goes to the server as a typing record (lib/data/typingRecord.ts),
// not as the room's list (roomLeave.ts). Real tabs, a real room (helpers/collabPages.ts); the server's side of a delivery is
// helpers/typingServer.ts.
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping = true; });
import { eachTestStartsClean, keptVersions, once, peopleOnNote, records, rooms, told, type NoteServer, type Page } from "./helpers/collabPages";

eachTestStartsClean();
rooms.kind = "eg-walker";

const lists = () => Object.keys(localStorage).filter((key) => key.includes("onden.collab.left:"));

/** Ann is cut off with one line in the room and one the room never had, until her session gives up. */
async function cutOff(server: NoteServer, ann: Page) {
  ann.type("‹in the room›", 1);
  await vi.advanceTimersByTimeAsync(150);
  ann.disconnect();
  ann.type("‹offline›", 1);
  await vi.advanceTimersByTimeAsync(11_000);
  ann.type("‹after›", 1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(ann.inRoom).toBe(false);
  return server;
}

describe("leaving an Eg-walker room with words it has not stored", () => {
  it("they are kept and sent as a typing record, and the room takes them once", async () => {
    const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
    await cutOff(server, ann!);
    expect(lists(), "no list of the room's").toEqual([]);
    bo!.type("‹bo›", 9);
    await vi.advanceTimersByTimeAsync(500);
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    once(server, "‹in the room›", "‹offline›", "‹after›", "‹bo›");
    expect([server.handBacks, server.deliveries > 0], "by a save of typing, not a hand-back").toEqual([0, true]);
    expect(keptVersions).toEqual([]);
    expect(records(), "nothing left on the device").toBe("");
    expect(ann!.text).toBe(server.body);
  });

  it("a page killed before it could send them: the next one sends them, once", async () => {
    const { server, pages: [ann] } = await peopleOnNote("ann");
    await cutOff(server, ann!);
    await ann!.reload(true);
    await ann!.reconnect();
    await ann!.open();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    once(server, "‹in the room›", "‹offline›", "‹after›");
    expect(server.handBacks).toBe(0);
    expect(records()).toBe("");
  });

  // the proposal's batch 2 cases that involve a room: one restarted (having stored, or not) and a note changed around it
  for (const [name, meanwhile] of [
    ["the server restarted", (server: NoteServer) => server.restart(true)],
    ["the server crashed before the room stored", (server: NoteServer) => server.restart(false)],
    ["someone saved another line outside the room", async (server: NoteServer) => { await server.patch(`${server.body}‹outside›\n`, server.body); }],
  ] as const) {
    it(`${name}: every word is in the note once`, async () => {
      const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
      await cutOff(server, ann!);
      bo!.type("‹bo›", 9);
      await vi.advanceTimersByTimeAsync(8000);
      await meanwhile(server);
      await ann!.reconnect();
      await vi.advanceTimersByTimeAsync(20_000);
      await server.room?.flush();
      once(server, "‹in the room›", "‹offline›", "‹after›", "‹bo›");
      expect(keptVersions).toEqual([]);
      expect(records()).toBe("");
    });
  }

  it("an answer that does not say how far the record was taken: all that was sent is in the note once", async () => {
    const { server, pages: [ann] } = await peopleOnNote("ann");
    const take = server.takeTyping.bind(server);
    vi.spyOn(server, "takeTyping").mockImplementation(async (markdown, typing) => ({ ...await take(markdown, typing), typing_taken: undefined }));
    await cutOff(server, ann!);
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    once(server, "‹in the room›", "‹offline›", "‹after›");
    expect(records()).toBe("");
    expect(ann!.status).toBe("saved");
  });

  it("a record the server cannot use goes to the recovery panel, and the person is told", async () => {
    const { server, pages: [ann] } = await peopleOnNote("ann");
    vi.spyOn(server, "takeTyping").mockImplementation(async () => ({ markdown: server.body, error: "typing_unusable" }));
    await cutOff(server, ann!);
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(keptVersions.map((k) => k.markdown).join()).toContain("‹after›");
    expect(told.join()).toContain("could not be matched with the shared note");
    expect(records()).toBe("");
    expect(ann!.text).toBe(server.body);
  });
});
