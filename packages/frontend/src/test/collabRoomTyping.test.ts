// @vitest-environment jsdom
// What a page still had when it left a live-editing room (engine B) goes to the server as a typing record (lib/data/typingRecord.ts),
// not as the room's list (roomLeave.ts). Real tabs, a real room (helpers/collabPages.ts); the server's side of a delivery is
// helpers/typingServer.ts.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping = true; });
import { REPLICA_LIMITS } from "@onden/markdown/replay";
import { collabWork, Room } from "../../../backend/src/modules/collab/room";
import { eachTestStartsClean, keptVersions, once, pages, Page, peopleOnNote, records, rooms, stays, told, type NoteServer } from "./helpers/collabPages";

eachTestStartsClean();
rooms.kind = "eg-walker";

// Each case twice: a page cut off for a short while stays in its room; one that cannot be kept there ends its session and goes by its record.
describe.each([["stays in the room", true], ["ends its session", false]])("a cut page that %s", (_mode, staying) => {
beforeEach(() => { rooms.stays = staying; });
afterAll(() => { rooms.stays = true; });

const lists = () => Object.keys(localStorage).filter((key) => key.includes("onden.collab.left:"));

/** Ann is cut off with one line in the room and one the room never had, for longer than the server keeps her in it. */
async function cutOff(server: NoteServer, ann: Page) {
  ann.type("‹in the room›", 1);
  await vi.advanceTimersByTimeAsync(150);
  ann.disconnect();
  ann.type("‹offline›", 1);
  await vi.advanceTimersByTimeAsync(22_000);
  ann.type("‹after›", 1);
  await vi.advanceTimersByTimeAsync(2000);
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

describe("two tabs of one person on one left room", () => {
  // The first tab left holding only another's unstored line; the second takes that record up and types on it.
  for (const killed of [false, true]) {
    it(`each tab's line gets in when the second is ${killed ? "killed" : "closed"}`, async () => {
      const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
      bo!.type("‹bo›", 9);
      await vi.advanceTimersByTimeAsync(300);
      ann!.disconnect();
      await vi.advanceTimersByTimeAsync(21_000);
      const second = new Page("ann2", server, "ann");
      pages.push(second);
      second.online = false;
      await second.load();
      await second.open();
      second.type("‹second tab›", 1);
      await vi.advanceTimersByTimeAsync(5000);
      ann!.type("‹first tab›", 1);
      await vi.advanceTimersByTimeAsync(5000);
      await second.end(killed);
      await ann!.reconnect();
      await vi.advanceTimersByTimeAsync(20_000);
      await ann!.takeUpLeft();
      await vi.advanceTimersByTimeAsync(20_000);
      await server.room?.flush();
      once(server, "‹bo›", "‹first tab›", "‹second tab›");
      expect(records()).toBe("");
    });
  }
});

describe("words a joiner has not got to the room", () => {
  // Ann's sends fail while frames still arrive. Where the room then stores another's line, her unsent words were made on the text before it.
  for (const others of [false, true]) {
    for (const meanwhile of ["the server restarts", "the server crashes", "the room stays", "the tab is killed"] as const) {
      it(`${meanwhile}${others ? ", after another's line was stored" : ""}: they still go in`, async () => {
        const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
        ann!.sendDown = true;
        ann!.type("‹unsent›", 1);
        if (others) bo!.type("‹bo›", 9);
        await vi.advanceTimersByTimeAsync(1800);
        ann!.disconnect();
        ann!.type("‹offline›", 1);
        await vi.advanceTimersByTimeAsync(11_000);
        expect(ann!.inRoom).toBe(stays());
        await vi.advanceTimersByTimeAsync(8000);
        if (meanwhile === "the server restarts") await server.restart(true);
        if (meanwhile === "the server crashes") await server.restart(false);
        if (meanwhile === "the tab is killed") await ann!.reload(true);
        await ann!.reconnect();
        if (meanwhile === "the tab is killed") await ann!.open();
        await vi.advanceTimersByTimeAsync(20_000);
        await server.room?.flush();
        once(server, "‹unsent›", "‹offline›", ...(others ? ["‹bo›"] : []));
        expect([keptVersions, records()]).toEqual([[], ""]);
      });
    }
  }
});

describe("where the record of a joiner starts", () => {
  /** Two writers of the room's own take turns until it holds `count` edits of theirs, stored now and then. */
  async function typeInRoom(server: NoteServer, count: number): Promise<void> {
    const room = server.open();
    const writers = ["dee", "eli"].map((name) => ({ id: room.join({ actorId: name, name, tokenId: undefined }, true, () => {}).member.client_id, n: 0 }));
    let heads: string[] = [];
    for (let i = 0; i < count; i++) {
      const writer = writers[Math.floor(i / 17) % 2]!;
      const result = room.submit(writer.id, room.engine.version, [{ id: `${writer.id}:${++writer.n}`, parents: heads, ops: [[0, 0, "x"]] }]);
      heads = [`${writer.id}:${writer.n}`];
      expect(result).toMatchObject({ ok: true });
      collabWork.clear(); // (their share of the server's thread is not what this is about)
      if (i % 100 === 99) await room.flush();
    }
    await room.flush();
    for (const writer of writers) room.leave(writer.id);
    await vi.advanceTimersByTimeAsync(200);
  }

  it(`a room of more than ${REPLICA_LIMITS.window} edits: one who joins, is cut off and meets a restarted server loses nothing`, async () => {
    const { server, pages: [ann] } = await peopleOnNote("ann");
    await typeInRoom(server, REPLICA_LIMITS.window + 210);
    const cy = new Page("cy", server);
    pages.push(cy);
    await cy.load();
    await cy.open();
    expect(cy.inRoom).toBe(true);
    await cutOff(server, cy);
    ann!.leave();
    await vi.advanceTimersByTimeAsync(8000);
    await server.restart(true);
    await cy.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    once(server, "‹in the room›", "‹offline›", "‹after›");
    expect([keptVersions, records()]).toEqual([[], ""]);
  });

  // Someone the list of people does not name types on an older text than a joiner's: their words arrive after it.
  it("words of one nobody sees arrive after someone joined: what that one types later still goes in", async () => {
    const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
    ann!.type("‹ann first›", 1);
    await vi.advanceTimersByTimeAsync(3000);
    ann!.disconnect();
    ann!.type("‹ann offline›", 1);
    await vi.advanceTimersByTimeAsync(100);
    // bo types on, leaves, and comes back to a room that lists no one else: ann's editor is put out meanwhile
    bo!.type("‹bo first›", 2);
    await vi.advanceTimersByTimeAsync(3000);
    bo!.leave();
    await vi.advanceTimersByTimeAsync(2000);
    server.room!.remove([...(server.room!.memberIds())][0]!);
    await bo!.open();
    expect(bo!.inRoom).toBe(true);
    await vi.advanceTimersByTimeAsync(11_000);
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(5000);
    bo!.type("‹bo in›", 1);
    await vi.advanceTimersByTimeAsync(3000);
    await cutOff(server, bo!);
    await bo!.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    once(server, "‹ann first›", "‹bo first›", "‹ann offline›", "‹bo in›", "‹in the room›", "‹offline›", "‹after›");
    expect([keptVersions, records()]).toEqual([[], ""]);
  });

  it("an earlier writer types again while the joiner is cut off: the joiner's words still go in", async () => {
    const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
    bo!.type("‹bo first›", 1);
    await vi.advanceTimersByTimeAsync(3000);
    ann!.leave();
    await vi.advanceTimersByTimeAsync(2000);
    await ann!.open();
    await cutOff(server, ann!);
    bo!.type("‹bo later›", 9);
    await vi.advanceTimersByTimeAsync(8000);
    await server.restart(true);
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    once(server, "‹bo first›", "‹bo later›", "‹in the room›", "‹offline›", "‹after›");
    expect([keptVersions, records()]).toEqual([[], ""]);
  });

  it("a server that tells no start (one from before): what is typed is saved as it was", async () => {
    const join = Room.prototype.join;
    vi.spyOn(Room.prototype, "join").mockImplementation(function (this: Room, ...args) {
      const joined = join.apply(this, args);
      return { ...joined, ...(joined.typing ? { typing: { ...joined.typing, start: undefined } } : {}) };
    });
    const { server, pages: [ann] } = await peopleOnNote("ann");
    ann!.type("‹typed›", 1);
    await vi.advanceTimersByTimeAsync(3000);
    once(server, "‹typed›");
    expect(ann!.status).toBe("saved");
  });
});
});
