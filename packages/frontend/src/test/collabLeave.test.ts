// A person loses the connection to a shared note and goes on typing: their text is never in the note twice, and nobody's is lost.
// Two real pages (the session, the draft, the hand-back, each in its own module registry, as two tabs are) against the real
// server room (backend modules/collab/room.ts) and the real merge the save uses; only the network between them is this file's.
//
// Every insertion is a line of its own with a name nobody else uses, so the end can be counted: each name stands in the note
// exactly once, or is in a version kept for the person who was told about it.
//
// The tabs themselves are helpers/collabPages.ts; many tabs doing anything at random is helpers/collabTabsRandom.ts.
//
//   COLLAB_SEEDS=1,2,3 COLLAB_RUNS=200 npx vitest run src/test/collabLeave.test.ts
import { describe, expect, it, vi, beforeEach } from "vitest";
import { collabWork } from "../../../backend/src/modules/collab/room";
import { HANDBACK_MAX_UPDATES } from "@onden/markdown/contract";
import { CUTS, NoteServer, Page, UNKEPT_BEFORE_KILL_MS, asRecords, checkLines, conflicted, eachTestStartsClean, keptVersions, once, onceOnly, pages, peopleOnNote, records, seeded, settle, tabs, times, told, rooms } from "./helpers/collabPages";

eachTestStartsClean();

/** Every case runs with a cut page that stays in its room, and with one that ends its session. */
describe.each(CUTS)("a cut page that %s", (_mode, staying) => {
beforeEach(() => { rooms.stays = staying; });

describe("cut off from a shared note and typing on", () => {
  // The room took the word; the page never heard that the note holds it. The person then corrects it offline.
  for (const stored of [true, false]) {
    it(`the room ${stored ? "had" : "had not yet"} stored a word since corrected: the note has the correction only`, async () => {
      const { server, pages: [ann] } = await peopleOnNote("ann");
      server.timing.idleFlushMs = server.timing.maxFlushMs = 600_000;
      await server.restart(false);
      ann!.leave();
      await vi.advanceTimersByTimeAsync(2000);
      await ann!.open();
      ann!.type("‹oen›", 1);
      await vi.advanceTimersByTimeAsync(150);
      expect(server.room!.text).toContain("‹oen›");
      ann!.disconnect();
      if (stored) await server.room!.flush(); // the "saved" is lost with the connection
      ann!.correct("‹oen›", "‹one›");
      await vi.advanceTimersByTimeAsync(3000); // the session gives up on the room
      await ann!.reconnect();
      await vi.advanceTimersByTimeAsync(10_000);
      await server.room?.flush();
      expect(server.body).toBe("start\n‹one›\n");
      expect(keptVersions).toEqual([]);
    });
  }

  // The sign-in ran out while cut off: the server answers 401 to the hand-back and to reading the note. That says nothing about the
  // room, so the page waits for the person to sign in again; an ordinary save on the old base would put the stored word in twice.
  it("the sign-in ran out while cut off: after signing in again the note has the correction only", async () => {
    const { server, pages: [ann] } = await peopleOnNote("ann");
    server.timing.idleFlushMs = server.timing.maxFlushMs = 600_000;
    await server.restart(false);
    ann!.leave();
    await vi.advanceTimersByTimeAsync(2000);
    await ann!.open();
    ann!.type("‹oen›", 1);
    await vi.advanceTimersByTimeAsync(150);
    ann!.disconnect();
    await vi.advanceTimersByTimeAsync(11_000);
    await server.room!.flush();
    ann!.correct("‹oen›", "‹one›");
    await vi.advanceTimersByTimeAsync(3000);
    ann!.online = true; ann!.signedOut = true;
    await vi.advanceTimersByTimeAsync(10_000);
    await ann!.reconnect(); // signed in again: what waited in the queue is sent
    await vi.advanceTimersByTimeAsync(60_000);
    await server.room?.flush();
    expect(server.body).toBe("start\n‹one›\n");
    expect(keptVersions).toEqual([]);
  });

  it("another person typed meanwhile and the server restarted: the page's version is kept and told, not merged twice", async () => {
    const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
    ann!.type("‹a›", 1);
    await vi.advanceTimersByTimeAsync(150);
    ann!.disconnect();
    ann!.type("‹a2›", 1);
    bo!.type("‹b›", 1);
    await vi.advanceTimersByTimeAsync(3000);
    await server.restart(true);
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(times(server.body, "‹a›")).toBe(1);
    // (a typing record says which words the note has: the other line is merged, where a list could only be kept)
    if (asRecords()) { once(server, "‹a2›", "‹b›"); expect(keptVersions).toHaveLength(0); }
    else {
      expect(times(server.body, "‹a2›")).toBe(0);
      expect(keptVersions).toHaveLength(1);
      expect(keptVersions[0]!.markdown).toContain("‹a2›");
    }
    expect(ann!.text).toBe(server.body);
  });
});

describe("what the page gives back stays something the server can take", () => {
  // Cut off for hours and typing now and then: every try while offline used to add one more change to the hand-back, until the
  // server refused it (400) and the page, taking that refusal for "offline", waited forever and kept the person from signing out.
  it("hours offline with a line typed between tries: every line reaches the note once, and signing out is not held up", async () => {
    const { server, pages: [ann] } = await peopleOnNote("ann");
    ann!.type("‹start›", 1);
    await vi.advanceTimersByTimeAsync(150);
    ann!.disconnect();
    const typed = ["‹start›"];
    for (let i = 0; i < HANDBACK_MAX_UPDATES + 100; i++) {
      const line = `‹l${i}›`;
      typed.push(line);
      ann!.type(line, 1);
      await vi.advanceTimersByTimeAsync(5100);
    }
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(60_000);
    await server.room?.flush();
    for (const line of typed) expect(times(server.body, line) + (keptVersions.some((k) => k.markdown.includes(line)) ? 1 : 0), line).toBe(1);
    expect(await ann!.exitReady()).toBe(true);
  }, 120_000);
});

describe("a tab that was killed (no pagehide) and opened again", () => {
  // The record on this device was written before the second line went to the room; the room took both. Opened again offline,
  // the line typed then was taken by the room for the second one it already had, and dropped without a word.
  // The device writes its record a short while after a key (WRITE_EVERY_MS), but never later than the typing goes to the room:
  // a record behind what the room may hold would have a later page's new words taken for ones the room already had.
  it("before typing goes to the room, the record on this device already has it", async () => {
    const { pages: [ann] } = await peopleOnNote("ann");
    ann!.type("‹p1›", 1);
    await vi.advanceTimersByTimeAsync(50);
    ann!.type("‹p2›", 1); // within WRITE_EVERY_MS of the first key: the scheduled write is still to come
    await vi.advanceTimersByTimeAsync(100);
    expect(ann!.sent.length).toBeGreaterThan(0);
    for (const { text, record } of ann!.sent) expect(record, "the record when this went to the room").toBe(text);
  });

  it("the room took more than the record on this device says: what is typed after reopening is not taken for it", async () => {
    const { server, pages: [ann] } = await peopleOnNote("ann");
    ann!.type("‹p1›", 1);
    await vi.advanceTimersByTimeAsync(50);
    ann!.type("‹p2›", 1);
    await vi.advanceTimersByTimeAsync(100);
    expect(server.room!.text).toContain("‹p1›");
    expect(server.room!.text).toContain("‹p2›");
    ann!.online = false;
    await ann!.reload(true);
    await ann!.open();
    ann!.type("‹s›", 1);
    await vi.advanceTimersByTimeAsync(400);
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    for (const line of ["‹p1›", "‹p2›", "‹s›"]) {
      expect(times(server.body, line) + (keptVersions.some((k) => k.markdown.includes(line)) ? 1 : 0), `${line} in ${JSON.stringify(server.body)}`).toBe(1);
    }
    ann!.sync();
    expect(ann!.text).toBe(server.body);
  });

  // Typed into the reopened note before the record left by the killed tab was taken up: that typing was made on the note as the
  // server had it, and must not later be sent on top of the record's text as if it deleted what the record brought.
  it("typing before the left record is taken up does not delete what the record brings", async () => {
    const { server, pages: [ann] } = await peopleOnNote("ann");
    ann!.disconnect();
    ann!.type("‹p›", 0);
    await vi.advanceTimersByTimeAsync(3000); // the session gives up on the room; what it had is the device's to bring
    await ann!.reload(true);
    ann!.type("‹early›", 1);
    await ann!.reconnect();
    await ann!.open();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    ann!.sync();
    await vi.advanceTimersByTimeAsync(20_000);
    for (const line of ["‹p›", "‹early›"]) {
      expect(times(server.body, line) + (keptVersions.some((k) => k.markdown.includes(line)) ? 1 : 0), `${line} in ${JSON.stringify(server.body)}`).toBe(1);
    }
    ann!.sync();
    expect(ann!.text).toBe(server.body);
  });
});

describe("a tab that was killed and opened again, and another writer meanwhile", () => {
  // The save of what was typed before the record was taken up comes back merged with another writer's words while the hand-back
  // is still asked: that answer is the note's, not what the page shows (the record's text), and must not replace it.
  it("the early save's merged answer does not wipe the record's text off the page", async () => {
    const { server, pages: [ann] } = await peopleOnNote("ann");
    ann!.disconnect();
    ann!.type("‹p›", 0);
    await vi.advanceTimersByTimeAsync(3000);
    await ann!.reload(true);
    await ann!.reconnect();
    ann!.type("‹early›", 1);
    await server.patch("start\n‹bob›\n", "start\n"); // another writer
    ann!.handBackDelayMs = 3000;
    await ann!.open();
    await vi.advanceTimersByTimeAsync(200);
    expect(ann!.text, "the page still shows what the record brings").toContain("‹p›");
    ann!.type("‹x›", 0);
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    ann!.sync();
    await vi.advanceTimersByTimeAsync(20_000);
    for (const line of ["‹p›", "‹early›", "‹bob›", "‹x›"]) {
      expect(times(server.body, line) + (keptVersions.some((k) => k.markdown.includes(line)) ? 1 : 0), `${line} in ${JSON.stringify(server.body)} kept ${JSON.stringify(keptVersions)}`).toBe(1);
    }
    ann!.sync();
    expect(ann!.text).toBe(server.body);
  });
});

// Words leave a room's record for ordinary saving, which has them on this device only a while later. The page is killed the moment
// the record that has them leaves the device: by then something else on the device, or the server, must have them.
describe("a tab killed as the words of a left room's record move to ordinary saving", () => {
  /** Runs until the record holding `line` leaves this device, and stops the page right there. */
  async function killedAsTheRecordGoes(page: Page, line: string): Promise<void> {
    let killed = false;
    const remove = localStorage.removeItem.bind(localStorage);
    const removing = vi.spyOn(localStorage, "removeItem").mockImplementation((key: string) => {
      const had = key.includes("onden.collab.left:") && localStorage.getItem(key)?.includes(line);
      remove(key);
      if (had) { killed = true; page.frozen = true; }
    });
    await page.reconnect();
    for (let turn = 0; turn < 300 && !killed; turn++) await vi.advanceTimersByTimeAsync(100);
    removing.mockRestore();
    expect(killed, "the record left the device").toBe(true);
    await page.close();
    await page.load();
    await page.open();
  }

  /** A page that typed ‹p› cut off and gave up on its room, which is gone. */
  async function leftBehind() {
    const world = await peopleOnNote("ann");
    const ann = world.pages[0]!;
    ann.disconnect();
    ann.type("‹p›", 1);
    await vi.advanceTimersByTimeAsync(3000);
    return { server: world.server, ann };
  }

  it("typed on a record another page left: in the note, or kept for the person", async (test) => {
    // (words that leave a room as a typing record do not go this way)
    test.skip(asRecords());
    const { server, ann } = await leftBehind();
    await ann.reload(true);
    await ann.takeUpLeft();
    ann.type("‹w›", 2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(records(), "the record on this device has it").toContain("‹w›");
    await killedAsTheRecordGoes(ann, "‹w›");
    await settle(server, [ann]);
    once(server, "‹p›", "‹w›");
  });

  it("saved the ordinary way by the page that left the room: in the note, or kept for the person", async (test) => {
    test.skip(asRecords());
    const { server, ann } = await leftBehind();
    await server.restart(false); // the room that had this page's list is gone
    await killedAsTheRecordGoes(ann, "‹p›");
    await settle(server, [ann]);
    once(server, "‹p›");
  });

  it("refused by the server: kept for the person once, not again by the next page", async (test) => {
    test.skip(asRecords());
    const { server, ann } = await leftBehind();
    await server.restart(false);
    ann.saveForbidden = ann.typingForbidden = true; // (however this page saves)
    await ann.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(keptVersions.filter((k) => k.markdown.includes("‹p›"))).toHaveLength(1);
    await ann.reload(true);
    await ann.takeUpLeft();
    await ann.open();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(keptVersions.filter((k) => k.markdown.includes("‹p›"))).toHaveLength(1);
    expect(records()).toBe("");
  });

  // Only others' words waited as the room ended, so the record was a list; typing afterwards can make it a typing record, which
  // must leave the device too once ordinary saving has the words: sent again by a later page, it would undo a correction.
  it.each([true, false])("a word corrected after ordinary saving took it does not come back (killed %s)", async (killed) => {
    const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
    server.timing.idleFlushMs = server.timing.maxFlushMs = 600_000;
    await server.restart(false);
    for (const p of [ann!, bo!]) p.leave();
    await vi.advanceTimersByTimeAsync(3000);
    for (const p of [ann!, bo!]) await p.open();
    bo!.type("‹bo›", 1);
    await vi.advanceTimersByTimeAsync(400);
    const whole = server.room!.text;
    server.room!.close("save_refused");
    ann!.online = false;
    await vi.advanceTimersByTimeAsync(3000);
    await server.restart(false);
    await server.patch(whole, server.body);
    ann!.type("‹ann›", 2);
    await vi.advanceTimersByTimeAsync(1000);
    await ann!.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    ann!.correct("‹ann›", "‹fixed›");
    await vi.advanceTimersByTimeAsync(20_000);
    await ann!.reload(killed);
    await ann!.open();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    expect([times(server.body, "‹ann›"), times(server.body, "‹fixed›"), times(server.body, "‹bo›")]).toEqual([0, 1, 1]);
    expect(records()).toBe("");
  });
});

// Any tab may hand a record's list to the room, whether or not the tab that made it is still there: the room takes each
// entry once, and only that tab ever adds to the list (lib/data/roomLeave.ts).
describe("two tabs of one person, both open", () => {
  // The second tab once wrote its older copy over the record the first kept writing: the words typed last were gone.
  for (const frozen of [false, true]) it(`the second takes up the first one's record while the first is ${frozen ? "frozen" : "awake"}: what the first typed last reaches the note`, async () => {
    const { server, pages: [one, two] } = await tabs("one", "two");
    await one!.load(); await one!.open();
    await two!.load();
    one!.type("‹a›", 1);
    await vi.advanceTimersByTimeAsync(150);
    one!.disconnect(); two!.online = false;
    one!.type("‹b›", 1);
    await vi.advanceTimersByTimeAsync(10_000); // the first tab's session gives up on the room; its record waits on this device
    if (frozen) await one!.freeze();
    await two!.takeUpLeft(); // the person moves to another note in the second tab
    one!.wake();
    one!.type("‹c›", 1);
    await vi.advanceTimersByTimeAsync(7000);
    window.dispatchEvent(new Event("pagehide"));
    await one!.close();
    await vi.advanceTimersByTimeAsync(6000);
    await two!.reconnect();
    await two!.open(); // the note opened again
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    onceOnly(server, "‹a›", "‹b›", "‹c›");
    expect(records()).toBe("");
  });

  // Taken over while frozen, then awake and typing on. Its words were once dropped by the room without a word (the other
  // tab had added to the same list), or saved a second time onto the old list's base.
  for (const where of ["cut off", "back online"]) it(`a frozen tab's record is taken over and the tab wakes ${where}: what it types then stands once`, async () => {
    const { server, pages: [one, two] } = await tabs("one", "two");
    await one!.load(); await one!.open();
    await two!.load();
    one!.type("‹a›", 1); await vi.advanceTimersByTimeAsync(150);
    one!.disconnect(); two!.online = false; one!.type("‹b›", 2);
    await vi.advanceTimersByTimeAsync(10_000);
    one!.type("‹c›", 3); await vi.advanceTimersByTimeAsync(400);
    await one!.freeze();
    await two!.takeUpLeft();
    if (where === "back online") {
      await two!.reconnect(); await vi.advanceTimersByTimeAsync(10_000);
      // (a page that is still there delivers its own typing record; a list any page may hand over)
      if (!asRecords()) expect(server.body, "the takeover happened").toContain("‹c›");
      await two!.open(); two!.type("‹e›", 9); await vi.advanceTimersByTimeAsync(5000);
      await one!.reconnect();
    }
    one!.wake();
    one!.type("‹d›", 4); await vi.advanceTimersByTimeAsync(1000);
    window.dispatchEvent(new Event("pagehide"));
    if (where === "cut off") { await one!.close(); await two!.reconnect(); }
    await vi.advanceTimersByTimeAsync(20_000);
    const three = new Page("three", server, "ann");
    pages.push(three);
    await three.load(); await three.open(); await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    once(server, "‹a›", "‹b›", "‹c›", "‹d›", ...(where === "back online" ? ["‹e›"] : []));
  });
});

// The words a tab typed on a taken-up record are in no list. A third tab shows them and types on: it saves its own changes
// only. Saved onto the shown text, a merge once carried the second tab's words in, and they stood twice when it woke.
describe("a record taken up twice", () => {
  it("the third tab's save brings only what it typed", async () => {
    const { server, pages: [one, two, three] } = await tabs("one", "two", "three");
    await one!.load(); await one!.open();
    one!.type("‹a›", 1); await vi.advanceTimersByTimeAsync(3000); // stored
    one!.disconnect(); one!.type("‹b›", 1); await vi.advanceTimersByTimeAsync(11_000);
    window.dispatchEvent(new Event("pagehide"));
    await one!.close();
    await two!.load(); two!.online = false; await two!.takeUpLeft();
    two!.type("‹t›", 9); await vi.advanceTimersByTimeAsync(400);
    await two!.freeze();
    await server.restart(false); // no room can take the list any more: ‹b› is not in the note
    await three!.load(); three!.online = false; await three!.takeUpLeft();
    three!.type("‹u›", 2); // right after ‹b›, which the note does not have await vi.advanceTimersByTimeAsync(400);
    await three!.reconnect(); await vi.advanceTimersByTimeAsync(20_000);
    // (a closed tab's typing record is delivered by the next one, its line with it; a list is placed by a room or kept)
    expect(server.body, "the third tab's own words, and nothing another page typed").toBe(asRecords() ? "start\n‹b›\n‹u›\n‹a›\n" : "start\n‹u›\n‹a›\n");
    two!.wake(); await two!.reconnect(); await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    once(server, "‹a›", "‹b›", "‹t›", "‹u›");
  });
});

describe("a closed tab's record, and two tabs opened at once", () => {
  for (const first of ["two", "three"]) it(`both hand it over; ${first} back first, every line stands once or is kept`, async () => {
    const { server, pages: [one, two, three] } = await tabs("one", "two", "three");
    await one!.load(); await one!.open();
    one!.type("‹a›", 1);
    await vi.advanceTimersByTimeAsync(150);
    one!.disconnect();
    one!.type("‹b›", 1);
    await vi.advanceTimersByTimeAsync(11_000);
    window.dispatchEvent(new Event("pagehide"));
    await one!.close();
    // the browser brings both tabs back at once, still offline
    await two!.load(); await three!.load();
    two!.online = three!.online = false;
    void two!.takeUpLeft(); await three!.takeUpLeft();
    await vi.advanceTimersByTimeAsync(1000);
    two!.type("‹t›", 9);
    three!.type("‹u›", 0);
    await vi.advanceTimersByTimeAsync(1000);
    await two!.reload(); await three!.reload();
    two!.online = three!.online = false;
    const order = first === "two" ? [two!, three!] : [three!, two!];
    for (const p of order) { await p.reconnect(); await p.open(); await vi.advanceTimersByTimeAsync(20_000); }
    await server.room?.flush();
    once(server, "‹a›", "‹b›", "‹t›", "‹u›");
  });
});

describe("many records left of one note", () => {
  it("one opening hands all of them over", async () => {
    const { server, pages: all } = await tabs("one", "two", "three", "four");
    const [one, two, three, four] = all as [Page, Page, Page, Page];
    for (const p of [one, two, three]) { await p.load(); await p.open(); }
    for (const [i, p] of [one, two, three].entries()) {
      p.type(`‹${i}›`, 1);
      await vi.advanceTimersByTimeAsync(150);
      p.disconnect();
      p.type(`‹${i}+›`, 1);
      await vi.advanceTimersByTimeAsync(400);
      window.dispatchEvent(new Event("pagehide"));
      await p.close();
    }
    expect(Object.keys(localStorage).filter((key) => /onden\.(collab\.left|typing\.tail):/.test(key))).toHaveLength(3);
    await four.load(); await four.open();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    expect(records(), "nothing left for a second opening").toBe("");
    once(server, "‹0›", "‹0+›", "‹1›", "‹1+›", "‹2›", "‹2+›");
  });
});

describe("a closed tab's record handed over while this browser's storage is full", () => {
  // The closed tab's record is the only copy on disk until the server has its words.
  it("the closed tab's record stays on disk, and its words reach the note once", async () => {
    const { server, pages: [one, two] } = await tabs("one", "two");
    await one!.load(); await one!.open();
    one!.type("‹a›", 1);
    await vi.advanceTimersByTimeAsync(150);
    one!.disconnect();
    one!.type("‹b›", 1);
    await vi.advanceTimersByTimeAsync(11_000);
    window.dispatchEvent(new Event("pagehide"));
    await one!.close();
    if (!asRecords()) expect(records()).toContain("‹b›");
    await two!.load();
    two!.online = false;
    // (only the record is refused: the other small writes of a page taking it up still fit)
    const write = localStorage.setItem.bind(localStorage);
    const full = vi.spyOn(localStorage, "setItem").mockImplementation((key: string, value: string) => {
      if (key.includes("onden.collab.left:")) throw new DOMException("full", "QuotaExceededError");
      write(key, value);
    });
    try {
      await two!.takeUpLeft(); await vi.advanceTimersByTimeAsync(2000);
      // (a typing record is taken up by the editor that opens the note, below, and moves to the browser's database)
      if (!asRecords()) expect(two!.text, "taken up").toContain("‹b›");
    }
    finally { full.mockRestore(); }
    if (!asRecords()) expect(records(), "the only copy on disk").toContain("‹b›");
    await two!.reconnect(); await two!.open();
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    onceOnly(server, "‹a›", "‹b›");
  });
});

// Text from outside never reaches a draft under an IME composition: the editor still shows the old text, so the next key
// would save that over what came in, as if the person had deleted it.
describe("composing a word while what a left room kept is handed over", () => {
  // (these are about a page that left its room: a page that stays through the cut composes in the room, session.test.ts)
  beforeEach(() => { rooms.stays = false; });
  /** Bo is cut off with a word the room never had, and Ann types meanwhile: Bo's page has something to hand back. */
  async function boLeftBehind() {
    const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
    bo!.disconnect();
    bo!.type("‹two›", 9);
    ann!.type("‹mine›", 0);
    await vi.advanceTimersByTimeAsync(11_000);
    return { server, ann: ann!, bo: bo! };
  }
  async function settled(server: NoteServer, ...all: Page[]) {
    await vi.advanceTimersByTimeAsync(20_000);
    await server.room?.flush();
    for (const p of all) p.sync();
  }

  it("the connection comes back mid-word: the other person's words stay", async () => {
    const { server, ann, bo } = await boLeftBehind();
    const commit = bo.compose(9);
    await bo.reconnect();
    await vi.advanceTimersByTimeAsync(10_000);
    commit("‹you›");
    await settled(server, ann, bo);
    onceOnly(server, "‹mine›", "‹two›", "‹you›");
    expect(bo.text).toBe(server.body);
  });

  it("the server restarted meanwhile: the kept version waits for the word too", async () => {
    const { server, ann, bo } = await boLeftBehind();
    await server.restart(true);
    const commit = bo.compose(9);
    await bo.reconnect();
    await vi.advanceTimersByTimeAsync(10_000);
    commit("‹you›");
    await settled(server, ann, bo);
    once(server, "‹two›", "‹you›");
    expect(times(server.body, "‹mine›"), server.body).toBe(1);
    expect(keptVersions.some((k) => k.markdown.includes("‹you›")), "the word is in the note or kept").toBe(!server.body.includes("‹you›"));
    expect(bo.text).toBe(server.body);
  });

  for (const when of ["before the record is shown", "while the record is handed over"] as const) {
    it(`a tab opened again, composing ${when}: nobody's words go`, async () => {
      const { server, ann, bo } = await boLeftBehind();
      await bo.reload(true);
      let commit: ((line: string) => void) | undefined;
      if (when === "before the record is shown") { commit = bo.compose(9); await bo.reconnect(); }
      else { await bo.reconnect(); bo.handBackDelayMs = 3000; }
      await bo.takeUpLeft();
      commit ??= bo.compose(9);
      await vi.advanceTimersByTimeAsync(10_000);
      commit("‹you›");
      await settled(server, ann, bo);
      onceOnly(server, "‹mine›", "‹two›", "‹you›");
      expect(bo.text).toBe(server.body);
    });
  }
});

const SEEDS = (process.env.COLLAB_SEEDS ?? "1,2,3,4,5,6").split(",").map(Number);
const RUNS = Number(process.env.COLLAB_RUNS ?? 25);

async function run(seed: number, index: number) {
  localStorage.clear(); keptVersions.length = conflicted.length = told.length = 0; collabWork.clear();
  const next = seeded(seed * 100_003 + index);
  const pick = (n: number) => Math.floor(next() * n);
  const { server, pages: all } = await peopleOnNote("ann", "bo");
  const typed: string[] = [];
  const typedBy = new Map<string, { page: Page; at: number }>();
  const mayVanish = new Set<string>();
  const log: string[] = [];
  const counts = { cuts: 0, reloads: 0, kills: 0, restarts: 0, leaves: 0, composed: 0 };
  // pages with a word half typed in an IME (outside a room; in one the session holds the room's frames back itself)
  const composing = new Map<Page, (line: string) => void>();
  const newLine = (p: Page) => { // three of one character nobody else uses: the merge joins what two writers' insertions share (a bracket, a name)
    const line = String.fromCodePoint(0x4e00 + typed.length).repeat(3); typed.push(line); typedBy.set(line, { page: p, at: Date.now() }); return line; };
  const choose = (p: Page) => { composing.get(p)!(newLine(p)); composing.delete(p); counts.composed++; log.push(`${p.name} chooses the word`); };
  const steps = 25 + pick(25);
  for (let step = 0; step < steps; step++) {
    const p = all[pick(2)]!;
    const roll = pick(100);
    if (!composing.has(p) && !p.inRoom && next() < 0.2) { composing.set(p, p.compose(1 + pick(50))); log.push(`${p.name} starts composing`); }
    // while composing, the editor takes no other typing and stays on the note
    if (composing.has(p) && (roll < 34 || (roll >= 83 && roll < 93))) { if (roll < 25) choose(p); else { await vi.advanceTimersByTimeAsync(600); log.push("time"); } }
    else if (roll < 34) { p.type(newLine(p), 1 + pick(50)); log.push(`${p.name} types ${step}`); }
    else if (roll < 54) { await vi.advanceTimersByTimeAsync([10, 110, 600, 1600, 2500, 9000][pick(6)]!); log.push("time"); }
    // cut: the whole connection, or only the next requests (never sent, or sent with the answer lost)
    else if (roll < 62) { counts.cuts++; p.disconnect(); log.push(`${p.name} offline`); }
    else if (roll < 68) { counts.cuts++; p.cut = next() < 0.5 ? "before" : "after"; log.push(`${p.name} requests die ${p.cut}`); }
    else if (roll < 77) { await p.reconnect(); log.push(`${p.name} online`); }
    else if (roll < 83) { await server.room?.flush(); log.push("room stores"); }
    else if (roll < 87) { counts.leaves++; p.leave(); log.push(`${p.name} leaves`); }
    else if (roll < 93) { await p.open(); log.push(`${p.name} opens`); }
    else if (roll < 96) {
      const killed = next() < 0.5;
      if (killed) for (const [line, by] of typedBy) if (by.page === p && Date.now() - by.at < UNKEPT_BEFORE_KILL_MS) mayVanish.add(line);
      counts[killed ? "kills" : "reloads"]++; composing.delete(p); await p.reload(killed); await p.open(); log.push(`${p.name} ${killed ? "is killed and opened again" : "reloads"}`);
    }
    else if (roll < 98) { const stored = next() < 0.5; counts.restarts++; await server.restart(stored); log.push(`server restarts (${stored ? "stored" : "crash"})`); }
    else { await server.closeIdle(); p.sync(); log.push("idle close, sync"); }
  }
  for (const p of composing.keys()) choose(p);
  await settle(server, all);
  const { inKept, inConflict, vanished } = checkLines(server, all, typed, `seed ${seed} run ${index}\n${log.join("\n")}\n`, mayVanish);
  for (const p of all) await p.close();
  vi.clearAllTimers();
  return { ...counts, typed: typed.length, inKept, inConflict, vanished, keptRuns: keptVersions.length ? 1 : 0 };
}

describe("two people, random typing, cuts, reconnects, reloads and restarts", () => {
  for (const seed of SEEDS) {
    it(`seed ${seed}, ${RUNS} runs: every line stands once, or is kept and told`, async () => {
      const total = { cuts: 0, reloads: 0, kills: 0, restarts: 0, leaves: 0, composed: 0, typed: 0, inKept: 0, inConflict: 0, vanished: 0, keptRuns: 0 };
      for (let index = 0; index < RUNS; index++) {
        const one = await run(seed, index);
        for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += one[key];
      }
      console.log(`[collab-leave] seed=${seed} runs=${RUNS} ${JSON.stringify(total)}`);
    }, 600_000);
  }
});
});
