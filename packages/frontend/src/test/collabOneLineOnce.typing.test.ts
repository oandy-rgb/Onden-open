// @vitest-environment jsdom
// The server crashes before its room stored what one person typed, while another page has those lines on screen and types
// around them (realtime-collab.md §9.2): the lines stand once in the note, whether their writer comes back or never does.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping = true; });
import { eachTestStartsClean, keptVersions, NoteServer, once, Page, records, rooms, setTabs, stays, times, told } from "./helpers/collabPages";

eachTestStartsClean();
rooms.kind = "eg-walker";

// Each case twice: a page cut off for a short while stays in its room; one that cannot be kept there ends its session and goes by its record.
describe.each([["stays in the room", true], ["ends its session", false]])("a cut page that %s", (_mode, staying) => {
beforeEach(() => { rooms.stays = staying; });
afterAll(() => { rooms.stays = true; });

const LINES = ["‹one›", "‹two›", "‹three›"];

/** Ann types three lines, the room never stores them and the server crashes; Bo, who has them on screen, types among them
 *  and moves on. */
async function crashAndTypeAmong(bothThere = false) {
  const server = new NoteServer();
  const ann = new Page("ann", server), bo = new Page("bo", server);
  setTabs(ann, bo);
  await ann.load(); await ann.open();
  if (bothThere) { await bo.load(); await bo.open(); }
  for (const line of [...LINES].reverse()) { ann.type(line, 0); await vi.advanceTimersByTimeAsync(150); }
  if (!bothThere) { await bo.load(); await bo.open(); }
  expect(bo.text).toContain(LINES.join("\n"));
  expect(server.body, "the room has not stored them").toBe("start\n");
  ann.disconnect();
  await server.restart(false);
  await vi.advanceTimersByTimeAsync(3000);
  expect(bo.inRoom).toBe(false); // (the restarted server says the room is closed)
  bo.type("‹above›", 0);
  bo.type("‹among›", 2);
  await vi.advanceTimersByTimeAsync(5000);
  bo.leave();
  await vi.advanceTimersByTimeAsync(20_000);
  return { server, ann, bo };
}

describe.each([["had them from the join", false], ["saw them arrive", true]])("words another page has on screen when a room is lost: it %s", (_how, bothThere) => {
  it("their writer comes back and sends them: each stands once", async () => {
    const { server, ann } = await crashAndTypeAmong(bothThere);
    await ann.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    once(server, ...LINES, "‹above›", "‹among›");
    for (const line of LINES) expect(times(server.body, line), JSON.stringify(server.body)).toBe(1);
    expect(keptVersions).toEqual([]);
    expect(records()).toBe("");
  });

  it("their writer never comes back: the note has them", async () => {
    const { server } = await crashAndTypeAmong(bothThere);
    for (const line of [...LINES, "‹above›", "‹among›"]) expect(times(server.body, line), JSON.stringify(server.body)).toBe(1);
  });
});

/** Ann types a line the room has not stored, and Bo, who has it on screen, is cut off; Ann writes on; Bo, out of the room, types a
 *  line and comes back. The server never stops. */
describe.each([["was there from the start", true], ["joined before it was stored", false]])("a cut connection, the room and the server fine: the other page %s", (_how, bothThere) => {
  async function cut() {
    const server = new NoteServer();
    const ann = new Page("ann", server), bo = new Page("bo", server);
    setTabs(ann, bo);
    await ann.load(); await ann.open();
    if (bothThere) { await bo.load(); await bo.open(); }
    ann.type("‹a1›", 0);
    await vi.advanceTimersByTimeAsync(200);
    if (!bothThere) { await bo.load(); await bo.open(); }
    expect(bo.text).toContain("‹a1›");
    expect(server.body).toBe("start\n");
    bo.disconnect();
    await vi.advanceTimersByTimeAsync(2500);
    expect(bo.inRoom).toBe(stays());
    ann.type("‹a2›", 0);
    await vi.advanceTimersByTimeAsync(3000);
    return { server, ann, bo };
  }

  it("what they then typed goes into the note, and nothing to the recovery panel", async () => {
    const { server, bo } = await cut();
    bo.type("‹b1›", 0);
    await vi.advanceTimersByTimeAsync(1000);
    await bo.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    for (const line of ["‹a1›", "‹a2›", "‹b1›"]) expect(times(server.body, line), JSON.stringify(server.body)).toBe(1);
    expect(keptVersions).toEqual([]);
  });

  it("typing nothing, they see the note again", async () => {
    const { server, bo } = await cut();
    await bo.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    bo.sync();
    for (const line of ["‹a1›", "‹a2›"]) expect(times(server.body, line), JSON.stringify(server.body)).toBe(1);
    expect(bo.text).toBe(server.body);
    expect(bo.status).toBe("saved");
    expect(keptVersions).toEqual([]);
    expect(told).toEqual([]);
    if (!stays()) expect(records()).toBe("");
  });
});

describe("a page that typed nothing since a room was lost", () => {
  /** `before`: Bo typed a line first, and the room stored it. */
  async function crash(before = false) {
    const server = new NoteServer();
    const ann = new Page("ann", server), bo = new Page("bo", server);
    setTabs(ann, bo);
    await ann.load(); await ann.open();
    await bo.load(); await bo.open();
    if (before) { bo.type("‹b0›", 0); await vi.advanceTimersByTimeAsync(10_000); expect(server.body).toContain("‹b0›"); }
    ann.type("‹a1›", 0);
    await vi.advanceTimersByTimeAsync(200);
    expect(bo.text).toContain("‹a1›");
    expect(server.body).not.toContain("‹a1›");
    ann.disconnect();
    await server.restart(false);
    return { server, ann, bo };
  }

  it.each([["", false], [" (their own earlier line stored before it)", true]])("puts the line on screen into the note%s, once its writer stays away", async (_of, before) => {
    const { server, bo } = await crash(before);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(times(server.body, "‹a1›"), JSON.stringify(server.body)).toBe(1);
    expect(bo.text).toBe(server.body);
    expect(bo.status).toBe("saved");
    expect(keptVersions).toEqual([]);
    // (a writer still in its room, cut off, keeps its own record until it hears the room is gone)
    if (!stays()) expect(records()).toBe("");
  });

  it("and the line stands once when its writer comes back", async () => {
    const { server, ann } = await crash();
    await vi.advanceTimersByTimeAsync(30_000);
    await ann.reconnect();
    await vi.advanceTimersByTimeAsync(30_000);
    await server.room?.flush();
    expect(times(server.body, "‹a1›"), JSON.stringify(server.body)).toBe(1);
    expect(keptVersions).toEqual([]);
    expect(records()).toBe("");
  });

  it("shows the server's text where it may not write, and says nothing of words that are not theirs", async () => {
    const { server, bo } = await crash();
    bo.typingForbidden = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(server.body).toBe("start\n");
    expect(bo.text).toBe(server.body);
    expect(bo.status).toBe("saved");
    expect(keptVersions).toEqual([]);
    expect(told).toEqual([]);
    if (!stays()) expect(records()).toBe("");
  });
});

describe("a tab without the network opens the note while another tab keeps a third one's line", () => {
  it("what is typed in it goes into the note, and nothing to the recovery panel", async () => {
    const server = new NoteServer();
    const away = new Page("away", server, "ann"), writer = new Page("writer", server, "ann"), other = new Page("other", server, "ann");
    setTabs(away, writer, other);
    for (const page of [away, writer, other]) { await page.load(); await page.open(); }
    away.disconnect();
    await vi.advanceTimersByTimeAsync(9000);
    writer.type("‹w›", 0);
    await vi.advanceTimersByTimeAsync(600);
    expect(server.body, "the room has not stored it").toBe("start\n");
    await away.open();
    await vi.advanceTimersByTimeAsync(4000);
    away.type("‹a›", 0);
    await other.open();
    await vi.advanceTimersByTimeAsync(2000);
    await away.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    for (const line of ["‹w›", "‹a›"]) expect(times(server.body, line), JSON.stringify(server.body)).toBe(1);
    expect(keptVersions).toEqual([]);
    expect(records()).toBe("");
  });
});
});
