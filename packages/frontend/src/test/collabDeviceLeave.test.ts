// A page on one of the owner's joined devices, in the server's live-editing room (docs/architecture/proposals/
// coedit-own-copy-devices-2026-12-24.md §3): the device keeps a copy of the note of its own, so what the page may write into it
// after losing the room is stricter than on the server's web page. Same harness as collabLeave.test.ts, with the page's backend a
// helpers/collabPages JoinedDevice: the last rows of the proposal's table (§3.3), then anything at random.
//
//   COLLAB_DEVICE_SEED=<the seed a red test names> repeats it (first of the eight); COLLAB_DEVICE_RUNS=200 runs more of each.
import { describe, expect, it, vi } from "vitest";
import { JoinedDevice, NoteServer, Page, UNKEPT_BEFORE_KILL_MS, conflicted, eachTestStartsClean, keptVersions, records, seeded, setTabs, settle, times } from "./helpers/collabPages";
import { seedFrom } from "./helpers/propsConfig";
import { addToList, askAboutLeft, typedSince, type RoomLeft } from "../lib/data/roomLeave";

eachTestStartsClean();

async function onDevice() {
  const server = new NoteServer();
  const page = new Page("ann", server);
  const device = new JoinedDevice(server);
  page.device = device;
  const web = new Page("bo", server);
  setTabs(page, web);
  for (const p of [page, web]) { await p.load(); await p.open(); }
  return { server, device, page, web };
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const kept = (line: string) => keptVersions.filter((k) => k.markdown.includes(line)).length;

// (a page can hardly be in this state through the editor: the first send is due a moment after a key. The rule itself:)
describe("what a device's page may write before it has asked the room", () => {
  const left: RoomLeft = { noteId: "n", clientId: "c", version: 1, own: true, base: "start\n", steps: [], others: 0, pending: [], end: "start\n", since: null, text: "start\nmine", ownCopy: { mayBeInRoom: false } };
  const never = { handBack: () => Promise.reject(new Error("asked")), current: () => Promise.resolve("theirs"), failure: () => "offline" as const };
  it("nothing sent and nothing taken in: written onto the text the device has", async () => {
    expect(await askAboutLeft(left, never, true)).toEqual({ kind: "save", base: "start\n", read: false });
  });
  it("once a batch may be in the room, or something was taken in from it, the room is asked first", async () => {
    expect(await askAboutLeft({ ...left, ownCopy: { mayBeInRoom: true } }, never, true)).toEqual({ kind: "wait" });
  });
  it("a page that did not make the list never writes it", async () => {
    expect(await askAboutLeft(left, never, false)).toEqual({ kind: "wait" });
  });
});

// (recorded typing may only be made on a text the note has had: the server refuses any other)
describe("whether the text a left room ends on is said to be the note's", () => {
  const left: RoomLeft = { noteId: "n", clientId: "c", version: 1, own: true, base: "start\n", steps: [], others: 0, pending: [], end: "start\nmine\n", since: null, text: "start\nmine\n" };
  const server = (over: Partial<Parameters<typeof askAboutLeft>[1]>) => ({ handBack: async () => true, current: async () => "start\nmine\ntheirs\n", failure: () => "refused" as const, ...over });
  const unreadable = () => Promise.reject(new Error("no answer"));
  it("read out by the server: yes", async () => {
    expect(await askAboutLeft(left, server({}), true)).toEqual({ kind: "stored", current: "start\nmine\ntheirs\n", read: true });
  });
  it("the room took the words and the note could not be read after: no", async () => {
    expect(await askAboutLeft(left, server({ current: unreadable }), true)).toEqual({ kind: "stored", current: left.end, read: false });
  });
  it.each([true, false])("the room has none of it and the note is refused (its maker: %s): no", async (maker) => {
    expect(await askAboutLeft(left, server({ handBack: async () => false, current: unreadable }), maker)).toMatchObject({ kind: maker ? "save" : "keep", read: false });
  });
});

describe("a device's page cut off from its server", () => {
  it("cut off with words the room took: they are not written into the device's note, and the screen says so", async () => {
    const { server, device, page } = await onDevice();
    server.timing.idleFlushMs = server.timing.maxFlushMs = 600_000;
    await server.restart(false);
    page.leave(); await wait(2000); await page.open();
    page.type("‹oen›", 1);
    await wait(150);
    page.unlink();
    page.correct("‹oen›", "‹one›");
    await wait(60_000);
    expect(device.body).toBe("start\n");
    expect(page.status).toBe("held");
    expect(page.text).toContain("‹one›");
    await page.reconnect();
    await wait(20_000);
    await server.room?.flush();
    await device.exchange();
    expect(server.body).toBe("start\n‹one›\n");
    expect(device.body).toBe(server.body);
    expect(keptVersions).toEqual([]);
  });

  it("cut off a day and the room gone, words had been sent: kept as another version for the person, never merged", async () => {
    const { server, device, page } = await onDevice();
    page.type("‹a›", 1);
    await wait(150);
    page.unlink();
    page.type("‹a2›", 1);
    await wait(10_000);
    await server.restart(true);
    await page.reconnect();
    await wait(60_000);
    expect(times(server.body, "‹a›")).toBe(1);
    expect(times(server.body, "‹a2›")).toBe(0);
    expect(kept("‹a2›")).toBe(1);
    expect(device.body).toBe(server.body);
  });

  for (const killed of [false, true]) {
    it(`the page ${killed ? "is killed" : "is closed"} while cut off: each word stands once, in the note or kept`, async () => {
      const { server, device, page, web } = await onDevice();
      page.type("‹p1›", 1);
      await wait(150);
      web.type("‹w›", 1);
      page.unlink();
      page.type("‹p2›", 1);
      await wait(400);
      await page.reload(killed);
      await wait(10_000);
      await settle(server, [page, web]);
      await device.exchange();
      for (const line of ["‹p1›", "‹p2›", "‹w›"]) expect(times(server.body, line) + kept(line), `${line} in ${JSON.stringify(server.body)} ${JSON.stringify(keptVersions)}`).toBeGreaterThanOrEqual(1);
      for (const line of ["‹p1›", "‹p2›", "‹w›"]) expect(times(server.body, line), line).toBeLessThanOrEqual(1);
      expect(device.body).toBe(server.body);
    });
  }

  it("the server will not take this device again: the page stops waiting, keeps the words for the person, and signing out goes through", async () => {
    const { device, page } = await onDevice();
    page.type("‹a›", 1);
    await wait(150);
    device.refused = true;
    page.type("‹b›", 1);
    await wait(60_000);
    expect(kept("‹b›")).toBe(1);
    expect(records("ann")).toBe("");
    expect(times(device.body, "‹b›")).toBe(0);
    expect(await page.exitReady()).toBe(true);
  });
});

// Anything at random: the page on the device and another person's web page type; the device loses and finds its server; the page
// is left, closed, killed and opened again; the server restarts. In the end every line stands once in the note, or is kept
// for the person (and then not in the note), and the device's note is the server's.
const SEEDS = Array.from({ length: 8 }, (_, i) => seedFrom("COLLAB_DEVICE_SEED") + i);
const RUNS = Number(process.env.COLLAB_DEVICE_RUNS ?? 25);

describe("a device's page at random", () => {
  for (const seed of SEEDS) {
    it(`seed ${seed}, ${RUNS} runs: every line once, both notes the same`, async () => {
      for (let run = 0; run < RUNS; run++) {
        const random = seeded(seed * 1000 + run);
        const int = (n: number) => Math.floor(random() * n);
        keptVersions.length = conflicted.length = 0;
        localStorage.clear();
        const { server, device, page, web } = await onDevice();
        const typed: string[] = [];
        const log: string[] = [];
        // a killed page loses what it had not written yet: its record follows a key by a moment
        const typedAt = new Map<string, number>(), mayVanish = new Set<string>();
        for (let step = 0; step < 14; step++) {
          const what = int(10);
          // (no character in common with another line: the merge works by characters)
          const line = String.fromCodePoint(0x4e00 + step).repeat(3);
          if (what <= 2) { typed.push(line); typedAt.set(line, Date.now()); page.type(line, int(20)); }
          else if (what === 3) { typed.push(line); web.type(line, int(20)); }
          else if (what === 4) page.unlink();
          else if (what === 5) await page.reconnect();
          else if (what === 6) {
            const killed = random() < 0.5;
            if (killed) for (const [at, when] of typedAt) if (Date.now() - when < UNKEPT_BEFORE_KILL_MS) mayVanish.add(at);
            await page.reload(killed);
          }
          else if (what === 7) { if (random() < 0.5) page.leave(); else await page.open(); }
          else if (what === 8) await server.restart(random() < 0.5);
          else await device.exchange();
          const t = [0, 60, 150, 600, 3000, 12_000][int(6)]!;
          log.push(`${["page", "page", "page", "web", "unlink", "reconnect", "reload", "leave/open", "restart", "exchange"][what]}+${t} linked=${device.linked} ${page.status} dev=${JSON.stringify(device.body)} page=${JSON.stringify(page.text)} web=${JSON.stringify(web.text)}`);
          await wait(t);
        }
        await settle(server, [page, web]);
        await device.exchange();
        const where = `seed ${seed} run ${run} \n${log.join("\n")}\n ${JSON.stringify(server.body)} kept ${JSON.stringify(keptVersions.map((k) => k.markdown))}`;
        for (const line of typed) {
          const n = times(server.body, line);
          expect(n, `${line} twice; ${where}`).toBeLessThanOrEqual(1);
          if (n === 0 && !mayVanish.has(line)) expect(kept(line), `${line} lost; ${where}`).toBeGreaterThanOrEqual(1);
        }
        expect(device.body, where).toBe(server.body);
        for (const p of [page, web]) await p.close();
        await server.restart(false);
        setTabs();
      }
    }, 600_000);
  }
});

// A record a device still holds from before the room's lists were edits: plain changes of text, no `graph`, no `typing`.
describe("a stored record whose list is changes of text", () => {
  // "start\n" → "start\nmine", as ChangeSet JSON
  const left: RoomLeft = { noteId: "n", clientId: "c", version: 1, own: true, base: "start\n", steps: [], others: 0, pending: [[6, [0, "mine"]]], end: "start\nmine", since: null, text: "start\nmine" };
  const server = (current: string) => ({ handBack: async () => false, current: async () => current, failure: () => "refused" as const });
  it("no room has it: the note itself answers", async () => {
    expect(await askAboutLeft(left, server("start\nmine"), true)).toMatchObject({ kind: "stored" });
    expect(await askAboutLeft(left, server("start\n"), true)).toMatchObject({ kind: "save", base: "start\n" });
    expect(await askAboutLeft(left, server("someone else's\n"), true)).toMatchObject({ kind: "keep" });
  });
  it("what is typed after joins the list in the same form", () => {
    const more = addToList(typedSince(left, "start\nmine!"));
    expect(more.pending).toHaveLength(2);
    expect(more.graph).toBeUndefined();
    expect(more.end).toBe("start\nmine!");
  });
});
