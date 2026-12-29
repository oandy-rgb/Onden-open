// The model of the offline-typing contract (test/helpers/typingModel.ts): random runs, and one fixed order for each way the contract was found to
// lose or double words, each shown to happen again with its rule taken out. A longer search: TYPING_MODEL_ROUNDS=20000, TYPING_MODEL_SEED=<n>.
// The random runs find a rule taken out seldom (a few runs in ten thousand for some): the fixed orders are what holds each rule in an ordinary run.

import { describe, expect, it } from "vitest";
import { seedFrom } from "../../../../../scripts/lib/testSeed.mjs";
import { CONTRACT, TypingWorld, drawn, typedWords, type Page, type Rules } from "../../test/helpers/typingModel.js";

const ROUNDS = Number(process.env.TYPING_MODEL_ROUNDS) || 200;
const off = (rule: keyof Rules): Rules => ({ ...CONTRACT, [rule]: false });
const count = (text: string, word: string) => typedWords(text).filter((w) => w === word).length;

it("random typing, rooms, restarts and deliveries lose, double and cut nothing", async () => {
  const seed = seedFrom("TYPING_MODEL_SEED");
  let delivered = 0, recovery = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const world = new TypingWorld(seed + i);
    // shorter runs do not reach the long orders some rules are for
    await world.run(120);
    await world.drain();
    expect(world.broken(), `TYPING_MODEL_SEED=${seed + i} TYPING_MODEL_ROUNDS=1`).toBeNull();
    delivered += world.delivered;
    recovery += world.recovery.length;
  }
  if (ROUNDS > 200) console.log(`[typing model] seed ${seed}, ${ROUNDS} rounds, ${delivered} deliveries, ${recovery} records to the recovery panel`);
}, 3_600_000);

/** Each order, run under the contract and with one rule out: `run` answers whether the words came out as they should. */
type Order = { name: string; rule: keyof Rules; run: (world: TypingWorld, ada: Page, bob: Page) => Promise<boolean> };

const both = async (w: TypingWorld, ada: Page, bob: Page) => { await w.join(ada); await w.join(bob); };
const hand = (w: TypingWorld, from: Page, to: Page) => { w.send(from); w.deliver(to, 50); w.deliver(from, 50); };
const once = (w: TypingWorld, ...words: string[]) => words.every((word) => count(w.server.current, word) === 1);
/** Two words typed with no room, one after `after`, the second missing from the record: it can no longer draw the screen. */
const typedAndDamaged = (w: TypingWorld, page: Page, after?: string, line = false) => {
  const first = w.type(page, { after, line });
  const second = w.type(page, { after: first, line });
  w.damage(page);
  return [first, second] as const;
};

const ORDERS: Order[] = [
  {
    name: "somebody else's saved words are deleted and the record handed in", rule: "allWritersForOthers",
    run: async (w, ada, bob) => {
      await both(w, ada, bob);
      const theirs = w.type(bob);
      hand(w, bob, ada);
      await w.server.roomFlush();
      w.type(ada, { delete: theirs });
      await w.roomEnd("lost");
      await w.patch(ada);
      return count(w.server.current, theirs) === 0;
    },
  },
  {
    name: "somebody else's unsaved words are deleted, and their record comes later", rule: "touchesUncovered",
    run: async (w, ada, bob) => {
      await both(w, ada, bob);
      const theirs = w.type(bob);
      hand(w, bob, ada);
      w.type(ada, { delete: theirs });
      await w.roomEnd("lost");
      await w.patch(ada);
      await w.patch(bob);
      await w.drain();
      // ada was told: her record is in the recovery panel, not saved with a deletion that did nothing
      return w.recovery.length > 0 && w.broken() === null;
    },
  },
  {
    name: "words typed at the start of somebody else's unsaved line, and their record comes later", rule: "touchesUncovered",
    run: async (w, ada, bob) => {
      const [first] = typedWords(w.server.current);
      await both(w, ada, bob);
      const theirs = w.type(bob, { after: first, line: false });
      hand(w, bob, ada);
      // between the stored word and bob's: not right after anything of his
      const mine = w.type(ada, { after: first, line: false });
      // the premise of the case: the two ended up on one line of ada's screen
      if (!ada.member!.sim.text.split("\n").some((line) => line.includes(mine) && line.includes(theirs))) return false;
      await w.roomEnd("lost");
      await w.patch(ada);
      await w.patch(bob);
      await w.drain();
      return w.recovery.length > 0 && w.broken() === null;
    },
  },
  {
    name: "a page reloads after a lost answer, and the new writer's record cannot draw the screen", rule: "asTodayStrict",
    run: async (w, ada) => {
      const first = w.type(ada, { line: true });
      await w.patch(ada, { lost: true });
      w.reload(ada);
      typedAndDamaged(w, ada, first);
      await w.patch(ada);
      return once(w, first);
    },
  },
  {
    name: "a record that cannot draw the screen arrives before the one it follows", rule: "asTodayStrict",
    run: async (w, ada) => {
      const first = w.type(ada, { line: true });
      w.reload(ada);
      typedAndDamaged(w, ada, first);
      await w.patch(ada);
      await w.drain();
      return once(w, first) && w.broken() === null;
    },
  },
  {
    name: "saved as a whole text, the answer lost, more typed and sent again", rule: "asTodayStops",
    run: async (w, ada) => {
      const [first, second] = typedAndDamaged(w, ada, undefined, true);
      await w.patch(ada, { lost: true });
      w.type(ada, { after: first, line: false });
      void second;
      await w.drain();
      return once(w, first!) && w.broken() === null;
    },
  },
  {
    name: "a record that cannot draw the screen holds somebody else's saved words", rule: "roomNeverWhole",
    run: async (w, ada, bob) => {
      await both(w, ada, bob);
      const theirs = w.type(bob, { line: true });
      hand(w, bob, ada);
      await w.server.roomFlush();
      w.disconnect(ada, false, false);
      typedAndDamaged(w, ada, theirs);
      await w.roomEnd("lost");
      await w.patch(ada);
      return once(w, theirs);
    },
  },
  {
    name: "a record that cannot draw the screen holds an outside save the room took in", rule: "roomNeverWhole",
    run: async (w, ada) => {
      await w.join(ada);
      const outside = await w.externalEdit({ line: true });
      w.deliver(ada, 50);
      w.disconnect(ada, false, false);
      typedAndDamaged(w, ada, outside);
      await w.roomEnd("lost");
      await w.patch(ada);
      return once(w, outside);
    },
  },
  {
    name: "a device with only the current version sends what was received before somebody else's save", rule: "cumulativeMarks",
    run: async (w, ada, bob) => {
      const mine = w.type(ada);
      await w.patch(ada, { lost: true });
      w.type(bob);
      await w.patch(bob);
      w.type(ada, { after: mine, line: false });
      await w.patch(ada);
      return once(w, mine) && w.recovery.length === 0;
    },
  },
  {
    name: "the room has taken the words and not stored them, somebody is still in it, and the record comes by PATCH", rule: "roomFirst",
    run: async (w, ada, bob) => {
      await both(w, ada, bob);
      const mine = w.type(ada);
      w.send(ada);
      w.disconnect(ada, false, false);
      w.type(ada, { after: mine, line: false });
      await w.patch(ada);
      await w.server.roomFlush();
      return once(w, mine);
    },
  },
  {
    name: "a stopped writer's record is under a new writer's", rule: "stoppedAnywhere",
    run: async (w, ada) => {
      const [, second] = typedAndDamaged(w, ada, undefined, true);
      await w.patch(ada, { lost: true });
      w.reload(ada);
      w.type(ada, { after: second, line: false });
      // the new writer's record arrives before the old one is sent again
      await w.patch(ada);
      return w.broken() === null;
    },
  },
  {
    name: "after a restart somebody else has opened a new room, and the old record is extended and sent", rule: "sameRoomOnly",
    run: async (w, ada, bob) => {
      await w.join(ada);
      const mine = w.type(ada);
      w.send(ada);
      await w.server.roomFlush();
      await w.roomEnd("lost");
      await w.join(bob);
      w.type(ada, { after: mine, line: false });
      await w.patch(ada);
      await w.server.roomFlush();
      return once(w, mine);
    },
  },
  {
    name: "after a restart the same words are sent again into a new room", rule: "sameRoomOnly",
    run: async (w, ada, bob) => {
      await w.join(ada);
      const mine = w.type(ada);
      w.send(ada);
      await w.server.roomFlush();
      await w.roomEnd("lost");
      await w.join(bob);
      await w.patch(ada);
      await w.server.roomFlush();
      return once(w, mine);
    },
  },
  {
    name: "a word is deleted with no room, and somebody who added words has a room open when it is sent", rule: "sameRoomOnly",
    run: async (w, ada, bob) => {
      const [first, last] = typedWords(w.server.current);
      w.type(ada, { delete: last });
      w.type(bob, { after: first, line: false });
      await w.patch(bob);
      await w.join(bob);
      await w.patch(ada);
      await w.server.roomFlush();
      return count(w.server.current, last!) === 0 && w.broken() === null;
    },
  },
  {
    name: "words saved past the open room arrive in it again with a late batch", rule: "sealOnBypass",
    run: async (w, ada, bob) => {
      await both(w, ada, bob);
      const first = w.type(ada, { line: false });
      w.disconnect(ada, true, true);
      // the room of that run can no longer take the record's edits (too old for it), so the record is saved past it
      w.server.trimmed.add(w.server.open!.epoch);
      await w.patch(ada);
      w.lateArrives();
      await w.server.roomFlush();
      return once(w, first);
    },
  },
  {
    name: "the room finds that an older page's save is what it holds, and is then lost", rule: "markRecognised",
    run: async (w, ada) => {
      await w.join(ada);
      const mine = w.type(ada);
      w.send(ada);
      // the ordinary save of the editor's own text, without `typing`
      await w.server.external(w.server.open!.room.text);
      await w.roomEnd("lost");
      w.type(ada, { after: mine, line: false });
      await w.patch(ada);
      return once(w, mine);
    },
  },
  {
    name: "another person's login hands in a record after its words were taken out again", rule: "ownWritersOnly",
    run: async (w, ada, bob) => {
      const first = w.type(ada, { line: true });
      const record = structuredClone(ada.typing), screen = ada.screen;
      await w.patch(ada);
      await w.externalEdit({ delete: first });
      await w.server.patch(bob.person, record, screen);
      return count(w.server.current, first) === 0;
    },
  },
  {
    name: "the record lost an edit the server received, and the new writer carries its words", rule: "markPastRecord",
    run: async (w, ada) => {
      const first = w.type(ada, { line: true });
      const second = w.type(ada, { after: first, line: true });
      await w.patch(ada, { lost: true });
      w.damage(ada);
      w.reload(ada);
      w.type(ada, { after: second, line: false });
      // the new writer's record arrives before the old one is sent again
      await w.patch(ada);
      await w.drain();
      return once(w, second) && w.broken() === null;
    },
  },
  {
    name: "a tab dies, the new writer carries the words its record lost, and the dead tab's own save arrives last", rule: "sealFollowed",
    run: async (w, ada) => {
      const first = w.type(ada, { line: true });
      const second = w.type(ada, { after: first, line: true });
      const onItsWay = { typing: structuredClone(ada.typing), screen: ada.screen };
      w.damage(ada);
      w.reload(ada);
      // the old record is sent with what the device has of it, so it draws what it sends
      ada.queue[0]!.screen = drawn(ada.queue[0]!.typing)!;
      await w.drain();
      // the next page takes the word out again, and then the dead tab's request arrives
      w.type(ada, { delete: second });
      await w.patch(ada);
      await w.server.patch(ada.person, onItsWay.typing, onItsWay.screen);
      return count(w.server.current, second) === 0;
    },
  },
  {
    name: "the old writer's only edit was not written down, and the new writer's record arrives first", rule: "afterMarked",
    run: async (w, ada) => {
      const first = w.type(ada, { line: true });
      w.damage(ada);
      w.reload(ada);
      w.type(ada, { after: first, line: false });
      await w.patch(ada);
      await w.drain();
      return once(w, first) && w.broken() === null;
    },
  },
  {
    name: "the same, and the new writer's record takes the word out again", rule: "afterMarked",
    run: async (w, ada) => {
      const first = w.type(ada, { line: true });
      w.damage(ada);
      w.reload(ada);
      w.type(ada, { delete: first });
      await w.patch(ada);
      await w.drain();
      // the old record is saved first and stops its writer, so the deletion is not merged: the person is told, in the recovery panel
      return w.recovery.length > 0 && w.broken() === null;
    },
  },
  {
    name: "a room record lost somebody else's edit, and they send theirs afterwards", rule: "roomNeverWhole",
    run: async (w, ada, bob) => {
      await both(w, ada, bob);
      w.type(ada);
      const theirs = w.type(bob, { line: true });
      hand(w, bob, ada);
      // the server is gone with both unstored, and ada's device did not write the last edit: bob's
      await w.roomEnd("lost");
      w.damage(ada);
      await w.patch(ada);
      w.type(bob, { after: theirs, line: false });
      await w.patch(bob);
      return once(w, theirs);
    },
  },
  {
    name: "the old record was refused and is gone from the device, and what follows it is not left waiting", rule: "lostParentToRecovery",
    run: async (w, ada) => {
      const first = w.type(ada, { line: true });
      w.reload(ada);
      w.type(ada, { after: first, line: false });
      // refused while this device is still receiving the history; the answer is lost, and so is the device's copy of the record
      w.server.receiving = true;
      await w.patch(ada, { queued: 0, lost: true });
      ada.queue.splice(0, 1);
      try { await w.drain(); } catch { return false; }
      return w.recovery.length > 0;
    },
  },
  {
    name: "the old record leaves the device before it is ever sent, and what follows it is not left waiting", rule: "lostParentToRecovery",
    run: async (w, ada) => {
      const first = w.type(ada, { line: true });
      w.reload(ada);
      w.type(ada, { after: first, line: false });
      ada.queue.splice(0, 1);
      try { await w.drain(); } catch { return false; }
      return w.recovery.length === 1 && w.broken() === null;
    },
  },
  {
    name: "a room record lost the edit that brought in an outside save, and the tab reloads", rule: "roomTailNotClaimed",
    run: async (w, ada) => {
      await w.join(ada);
      const mine = w.type(ada);
      w.send(ada);
      await w.server.roomFlush();
      const outside = await w.externalEdit({ after: mine, line: true });
      w.deliver(ada, 50);
      w.disconnect(ada, false, false);
      w.damage(ada);
      w.reload(ada);
      w.type(ada, { after: outside, line: true });
      // the note has moved on where the outside words are, so the merge cannot see the two as one
      await w.externalEdit({ after: outside, line: false });
      await w.patch(ada);
      await w.drain();
      return once(w, outside) && w.broken() === null;
    },
  },
  {
    name: "a page with no room is shown a saved paragraph while its own record is still to deliver", rule: "othersKeptOff",
    run: async (w, ada) => {
      const [, last] = typedWords(w.server.current);
      w.type(ada, { line: true });
      const outside = await w.externalEdit({ after: last, line: true });
      w.shown(ada, outside, last!);
      // the note moves on where the outside words are, so the merge cannot see the two as one
      await w.externalEdit({ after: outside, line: false });
      await w.patch(ada);
      await w.drain();
      return once(w, outside) && w.broken() === null;
    },
  },
  {
    name: "the same after a lost answer, and the reloaded page types on", rule: "othersKeptOff",
    run: async (w, ada) => {
      const [, last] = typedWords(w.server.current);
      const mine = w.type(ada, { line: true });
      await w.patch(ada, { lost: true });
      const outside = await w.externalEdit({ after: last, line: true });
      w.shown(ada, outside, last!);
      await w.externalEdit({ after: outside, line: false });
      w.reload(ada);
      w.type(ada, { after: mine, line: true });
      // the new writer's record arrives before the old one is sent again
      await w.patch(ada);
      await w.drain();
      return once(w, outside) && w.broken() === null;
    },
  },
  {
    name: "a reloaded page's new record arrives first", rule: "parentOrder",
    run: async (w, ada) => {
      const first = w.type(ada, { line: true });
      await w.patch(ada, { lost: true });
      const second = w.type(ada, { after: first, line: false });
      w.reload(ada);
      w.type(ada, { after: second, line: false });
      await w.patch(ada);
      await w.drain();
      return w.recovery.length === 0 && w.broken() === null;
    },
  },
];

it("a room tab dies with a batch on its way and unwritten: the words are once in the note, and nothing is claimed for them", async () => {
  const w = new TypingWorld(1);
  const ada = w.pages[0]!;
  await w.join(ada);
  const first = w.type(ada, { line: true });
  w.send(ada);
  const second = w.type(ada, { after: first, line: true });
  w.disconnect(ada, true, true);
  w.damage(ada);
  w.reload(ada);
  w.lateArrives();
  await w.drain();
  expect(count(w.server.current, second)).toBe(1);
  expect(w.broken()).toBeNull();
});

// Today's room does this too (the outside save is taken in as a character diff, which deletes the word and writes a copy of it), so it is not the
// contract's: the page still shows the word, and what it shows is saved.
it("a word an outside save moved while the page deleted it stays on the page's screen, and is not reported as a deletion undone", async () => {
  const w = new TypingWorld(1);
  const ada = w.pages[0]!;
  const [first, last] = typedWords(w.server.current);
  await w.join(ada);
  w.type(ada, { delete: first });
  await w.server.external(`${last} ${first}`);
  w.deliver(ada, 50);
  w.disconnect(ada, false, false);
  expect(ada.screen).toContain(first);
  await w.roomEnd("lost");
  await w.patch(ada);
  expect(w.broken()).toBeNull();
});

describe.each(ORDERS)("$name", ({ rule, run }) => {
  // the writers' names and the places typed at come from the seed; these are cases, not a search
  const under = async (rules: Rules) => {
    const world = new TypingWorld(1, rules);
    return run(world, world.pages[0]!, world.pages[1]!);
  };
  it("comes out right under the contract", async () => { expect(await under(CONTRACT)).toBe(true); });
  it(`goes wrong without ${rule}`, async () => { expect(await under(off(rule))).toBe(false); });
});
