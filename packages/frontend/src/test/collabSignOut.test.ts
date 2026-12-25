// Signing out of a shared note while others go on typing: once it is granted, this device keeps no note's text but what holds
// words of the person's own that are not stored. Real sessions, drafts and sign-out, against the real server room
// (test/helpers/collabPages.ts).
import { describe, expect, it, vi, beforeEach } from "vitest";
import { PROPS_RUNS } from "../../../../scripts/lib/testSeed.mjs";
import { checkLines, conflicted, eachTestStartsClean, keptVersions, pages as openPages, peopleOnNote, records, seeded, setTabs, settle, tabs, times, NoteServer, Page, rooms } from "./helpers/collabPages";

eachTestStartsClean();

/** Every case runs once per merge engine of the room. */
describe.each(["ot", "eg-walker"] as const)("engine %s", (of) => {
beforeEach(() => { rooms.kind = of; });

describe("signing out of a shared note", () => {
  it("granted while another goes on typing: no record of the note's text stays on this device", async () => {
    const { server, pages: [ann, bo] } = await peopleOnNote("ann", "bo");
    ann!.type("‹a›", 0);
    await vi.advanceTimersByTimeAsync(8000);
    let n = 1;
    const typing = setInterval(() => bo!.type(`‹b${n++}›`, 9), 400);
    await vi.advanceTimersByTimeAsync(1000);
    const granted = await ann!.signOut();
    clearInterval(typing);
    expect(granted).toBe(true);
    expect(times(server.body, "‹a›")).toBe(1);
    expect(records("ann")).toBe("");
  });

  it("called off: the record stays as it was", async () => {
    const { pages: [ann, bo] } = await peopleOnNote("ann", "bo");
    ann!.type("‹a›", 0);
    await vi.advanceTimersByTimeAsync(8000);
    let n = 1;
    const typing = setInterval(() => bo!.type(`‹b${n++}›`, 9), 400);
    await vi.advanceTimersByTimeAsync(1000);
    const granted = await ann!.signOut(true);
    clearInterval(typing);
    expect(granted).toBe(false);
    expect(records("ann")).toContain("‹a›");
  });

  it("granted in one tab while another of theirs holds a word the server never had: that record stays", async () => {
    const { server, pages } = await tabs("one", "two");
    for (const page of pages) { await page.load(); await page.open(); }
    const [one, two] = pages;
    two!.disconnect();
    two!.type("‹mine›", 0);
    await vi.advanceTimersByTimeAsync(500); // that tab has written it, and writes no more on its own
    expect(await one!.signOut()).toBe(true);
    expect(times(server.body, "‹mine›")).toBe(0);
    expect(records("ann")).toContain("‹mine›");
  });

  // Another tab of theirs has the note open: it hears of the sign-out (lib/sessionStore), and from then on writes nothing
  // of the others' words either, also once it is out of the room and every request is refused.
  it("granted in one tab: another of theirs writes no record of the others' words afterwards", async () => {
    const { server, pages: [one, two, bo] } = await twoTabsAndBo();
    let n = 1;
    const typing = setInterval(() => bo!.type(`‹b${n++}›`, 9), 400);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await one!.signOut()).toBe(true);
    await vi.advanceTimersByTimeAsync(700);
    two!.signedOut = true;
    two!.leave();
    await vi.advanceTimersByTimeAsync(3000);
    clearInterval(typing);
    await two!.close();
    expect(records("ann")).toBe("");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.body).toContain("‹b1›");
  });

  it("granted in one tab: what another of theirs has not stored is kept, also what is typed there after it heard", async () => {
    const { server, pages: [one, two] } = await twoTabsAndBo();
    two!.disconnect();
    two!.type("‹mine›", 0);
    await vi.advanceTimersByTimeAsync(500);
    expect(await one!.signOut()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    two!.type("‹later›", 0);
    await vi.advanceTimersByTimeAsync(500);
    await two!.close();
    expect(times(server.body, "‹mine›")).toBe(0);
    expect(records("ann")).toContain("‹mine›");
    expect(records("ann")).toContain("‹later›");
  });

  it("signed in again in that other tab: a room's record is written as before", async () => {
    const { pages: [one, two, bo] } = await twoTabsAndBo();
    expect(await one!.signOut()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    two!.leave();
    await vi.advanceTimersByTimeAsync(3000);
    await two!.open();
    expect(two!.inRoom).toBe(true);
    bo!.type("‹b›", 9);
    await vi.advanceTimersByTimeAsync(500);
    expect(records("ann")).toContain("‹b›");
  });

  // The tab that writes a record may write it again between the sign-out reading it and dropping it.
  it("a record rewritten since it was read is not dropped", async () => {
    const { pages: [ann] } = await peopleOnNote("ann", "bo");
    const newer = { noteId: "n", clientId: "other-tab", version: 1, steps: [], others: 0, since: null, pending: [], base: "start\n", end: "start\n", text: "start\n‹mine›\n", own: true };
    ann!.whileRecordsAreRead({ ...newer, own: false, text: "start\n" }, newer);
    expect(await ann!.signOut()).toBe(true);
    expect(records("ann")).toContain("‹mine›");
  });

  // The room goes while the sign-out waits for it. With the server there, the page brings its list and saves the ordinary
  // way, which changes the draft, so this attempt is called off and the next one is granted. Without it, the words stay on
  // the device and the sign-out is called off.
  for (const reachable of [true, false]) {
    it(`the room is lost during the wait, the server ${reachable ? "" : "not "}reachable: called off, and nothing lost`, async () => {
      const { server, pages: [ann] } = await peopleOnNote("ann", "bo");
      ann!.type("‹a›", 0);
      let lost = false;
      const lose = setTimeout(() => { lost = true; if (!reachable) ann!.disconnect(); void server.restart(false); }, 200);
      const granted = await ann!.signOut();
      clearTimeout(lose);
      expect([lost, granted]).toEqual([true, false]);
      if (!reachable) {
        expect(records("ann")).toContain("‹a›");
        await ann!.reconnect();
      }
      await vi.advanceTimersByTimeAsync(20_000);
      expect(times(server.body, "‹a›") + (keptVersions.some((k) => k.markdown.includes("‹a›")) ? 1 : 0), server.body).toBe(1);
      expect(conflicted).toEqual([]);
      if (!reachable) return;
      expect(await ann!.signOut()).toBe(true);
      expect(records("ann")).toBe("");
    });
  }
});

/** Ann with the note open in two tabs, both of which watch their session as the app does (components/LoginGate), and bo. */
async function twoTabsAndBo() {
  const server = new NoteServer();
  const [one, two, bo] = [new Page("one", server, "ann"), new Page("two", server, "ann"), new Page("bo", server)];
  setTabs(one!, two!, bo!);
  for (const page of [one!, two!, bo!]) { await page.load(); await page.open(); }
  await one!.watchSession();
  await two!.watchSession();
  return { server, pages: [one!, two!, bo!] };
}

// ── anyone, in any order ─────────────────────────────────────────────────────

/** Ann's lines that the server does not have (nor keeps for them). */
const unstored = (server: NoteServer, lines: string[]) => lines.filter((line) =>
  !server.body.includes(line) && !keptVersions.some((k) => k.markdown.includes(line)) && !conflicted.some((k) => k.markdown.includes(line)));

/** The records this browser holds for ann. */
const annsRecords = () => Object.keys(localStorage).filter((key) => key.includes("onden.collab.left:") && key.includes("user-ann"))
  .map((key) => JSON.parse(localStorage.getItem(key)!) as { own: boolean; text: string });

async function randomRun(seed: number, count: { asked: number; granted: number }) {
  const random = seeded(seed);
  const below = (n: number) => Math.floor(random() * n);
  const { server, pages } = await peopleOnNote("ann", "bo");
  const [ann, bo] = pages as [Page, Page];
  const anns: string[] = [], all: string[] = [];
  const type = (who: Page) => {
    if (who.reloading) return;
    // three of one character nobody else uses: the merge joins what two writers' insertions share
    const line = String.fromCodePoint(0x4e00 + all.length).repeat(3);
    who.type(line, 1 + below(50));
    all.push(line);
    if (who === ann) anns.push(line);
  };
  for (let step = 0; step < 30; step++) {
    const roll = below(100);
    const who = below(2) ? ann : bo;
    if (roll < 35) type(who);
    else if (roll < 42) who.leave();
    else if (roll < 50) await who.open();
    else if (roll < 56) who.disconnect();
    else if (roll < 64) await who.reconnect();
    else if (roll < 67) await server.restart(random() < 0.5);
    else if (roll < 70) { await who.reload(); await who.open(); }
    else if (roll < 80) await vi.advanceTimersByTimeAsync(100 + below(3000));
    else {
      const label = `seed ${seed}, step ${step}`;
      if (random() < 0.6) type(ann);
      // bo goes on typing through the wait; sometimes ann types once more after asking
      const others = random() < 0.7 ? setInterval(() => type(bo), 150 + below(600)) : undefined;
      const again = random() < 0.2 ? setTimeout(() => type(ann), below(400)) : undefined;
      await vi.advanceTimersByTimeAsync(below(1500));
      const granted = await ann.signOut(random() < 0.1);
      clearInterval(others);
      clearTimeout(again);
      count.asked++;
      if (granted) {
        count.granted++;
        expect(unstored(server, anns), `${label}: ann signed out and these are not on the server: ${JSON.stringify(server.body)}`).toEqual([]);
        for (const record of annsRecords()) {
          expect(record.own && unstored(server, anns).some((line) => record.text.includes(line)), `${label}: a record stayed without unstored words of ann's: ${JSON.stringify(record)}`).toBe(true);
        }
        await ann.load();
        await ann.open();
      }
    }
    await vi.advanceTimersByTimeAsync(below(300));
  }
  await settle(server, pages);
  for (const line of all) expect(times(server.body, line), `seed ${seed}: ${line} twice in ${JSON.stringify(server.body)}`).toBeLessThanOrEqual(1);
  checkLines(server, pages, all, `seed ${seed}`);
  expect(annsRecords(), `seed ${seed}`).toEqual([]);
}

const SEEDS = (process.env.COLLAB_SEEDS ?? "1,2,3").split(",").map(Number);
const RUNS = Math.max(1, Math.round((PROPS_RUNS ?? 12) / 2));

describe("typing, leaving, cuts, restarts and signing out, in any order", () => {
  for (const seed of SEEDS) {
    it(`seed ${seed}, ${RUNS} runs: no word of the person signing out is lost, and no record stays without one`, async () => {
      const count = { asked: 0, granted: 0 };
      for (let run = 0; run < RUNS; run++) {
        await randomRun(seed * 1000 + run, count);
        for (const page of openPages) await page.close();
        setTabs();
        localStorage.clear();
        keptVersions.length = conflicted.length = 0;
      }
      console.log(`[sign-outs] seed ${seed}: asked ${count.asked}, granted ${count.granted}`);
      expect(count.granted).toBeGreaterThan(0);
    }, 600_000);
  }
});
});
