// The room is still being joined and something happens: a line typed before that, not yet saved, is in the note once.
// Two moments: the save that goes before joining has no answer yet, and the join itself has none. Until the session has
// joined, the line is the draft's (lib/data/draftActions) and saved the ordinary way; the session never takes it.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { CUTS, eachTestStartsClean, onceOnly, pages, settle, tabs, type NoteServer, type Page, rooms } from "./helpers/collabPages";

eachTestStartsClean();

const LINE = "‹typed›";

async function typedThenOpening(...names: string[]) {
  const { server } = await tabs(...names);
  for (const p of pages) await p.load();
  pages[0]!.type(LINE, 1);
  return { server, a: pages[0]!, b: pages[1] };
}

const inNoteOnce = async (server: NoteServer, ...open: Page[]) => {
  await settle(server, open);
  onceOnly(server, LINE);
  expect(server.body).toContain(LINE);
};

/** Every case runs with a cut page that stays in its room, and with one that ends its session. */
describe.each(CUTS)("a cut page that %s", (_mode, staying) => {
beforeEach(() => { rooms.stays = staying; });

describe.each(["save", "join"] as const)("while the %s of a visit is under way", (at) => {
  it("the connection drops", async () => {
    const { server, a } = await typedThenOpening("a");
    a.during[at] = () => a.disconnect();
    await a.open();
    expect(a.during[at], "the moment never came").toBeUndefined();
    await inNoteOnce(server, a);
  });

  it("the person leaves the note", async () => {
    const { server, a } = await typedThenOpening("a");
    a.during[at] = () => a.leave();
    await a.open();
    expect(a.during[at], "the moment never came").toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    await inNoteOnce(server, a);
  });

  it.each([false, true])("the tab is closed (killed: %s) and opened again", async (killed) => {
    const { server, a } = await typedThenOpening("a");
    // the answer never comes: the tab is gone before it
    const there = new Promise<void>((reached) => { a.during[at] = () => { reached(); return new Promise<void>(() => {}); }; });
    void a.open().catch(() => {}); // (never done: it may still be waiting when the test ends)
    await there;
    // (not Page.reload: that waits for the draft's save first, and a page that is going does not)
    if (!killed) window.dispatchEvent(new Event("pagehide"));
    await a.close();
    await a.load();
    await a.open();
    await inNoteOnce(server, a);
  });

  it("the person signs out: allowed only once the note has the line", async () => {
    const { server, a } = await typedThenOpening("a");
    let ready: Promise<boolean> | undefined;
    let held = false;
    a.during[at] = () => { ready = a.exitReady().then((ok) => { held = server.body.includes(LINE); return ok; }); };
    await a.open();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await ready).toBe(true);
    expect(held, server.body).toBe(true);
    await inNoteOnce(server, a);
  });

  it("a second tab of the same person opens the note", async () => {
    const { server, a, b } = await typedThenOpening("a", "b");
    a.during[at] = () => b!.open();
    await a.open();
    expect(a.during[at], "the moment never came").toBeUndefined();
    await inNoteOnce(server, a, b!);
  });
});
});
