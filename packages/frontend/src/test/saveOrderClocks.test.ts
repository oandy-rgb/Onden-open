// A save refused, then another one typed on its text: the server never had that text, so the next save goes with the
// server's (writeRecovery.withoutRefusedBase). Which save came first is told by stamps (lib/saveOrder.ts), made by pages
// whose clocks need not agree: each case here gives one of them another time.
//
// The real client stack (tabWorld: draftActions → noteWriter → writeQueue → localDb → localDbWorker with sql.js).

import "./helpers/offlineNetwork";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  const shared = globalThis as { __ondenSql?: ReturnType<typeof real.default> };
  return { default: () => (shared.__ondenSql ??= real.default()) };
});
vi.mock("../lib/api", async (original) => {
  const { tabApi } = await import("./helpers/tabWorld");
  return { ...await original<typeof import("../lib/api")>(), api: tabApi };
});

import { tabContext, theWorld, type Outcome, type Tab } from "./helpers/tabWorld";

const w = theWorld;
const HOUR = 3_600_000;
/** How far each page's clock is off (ms); a page not named reads the machine's. */
const off = new Map<Tab, number>();
const realNow = performance.now.bind(performance);
beforeAll(async () => { await (await import("sql.js")).default(); });
beforeEach(() => {
  off.clear();
  localStorage.clear();
  performance.now = () => realNow() + (off.get(tabContext.getStore()!) ?? 0);
});
afterEach(() => { performance.now = realNow; w.uninstall(); });

async function open(name: string, clockOff = 0, answer: Outcome = "deliver") {
  const tab = await w.createTab(name);
  off.set(tab, clockOff);
  await w.drive(w.start(tab, () => tab.mods.syncEngine.boot()), answer);
  await w.advance(20_000);
  await w.drainStorage();
  const drafts = await import("../lib/data/draftActions");
  tabContext.run(tab, () => drafts.resetDraftForNode(tab.mods.appStore.getNode("n0")!));
  return {
    tab,
    async type(n: number, outcome: Outcome) {
      tabContext.run(tab, () => drafts.typeIntoDraft("n0", { markdown: `v${n}` }));
      await w.drive(w.start(tab, () => drafts.flushPendingSave()), outcome);
      await w.drainStorage();
    },
  };
}

/** The queued save is sent and refused; then `v2` is typed and saved. What that save says its text was typed on, on a
 *  page that showed the refused `v1`. */
async function refusedThenTyped(page: Awaited<ReturnType<typeof open>>): Promise<string> {
  await w.drive(w.start(page.tab, () => page.tab.mods.writeQueue.flushPendingWrites()), "refuse");
  await w.drainStorage();
  // Back online, so that the save goes straight out: a queued one is numbered past the refused row by the queue itself.
  page.tab.goOnline();
  await w.advance(30_000);
  await w.drainStorage();
  await page.type(2, "deliver");
  await w.drive(w.start(page.tab, () => page.tab.mods.writeQueue.flushPendingWrites()), "deliver");
  const sent = w.server.requests.filter((request) => request.method === "PATCH")
    .map((request) => JSON.parse(request.body!) as { markdown: string; base_markdown: string })
    .find((body) => body.markdown === "v2");
  expect(sent, "the text typed after the refusal was sent").toBeDefined();
  return sent!.base_markdown;
}

describe("a refused save is not the base of the next one, whatever the clocks say", () => {
  it("the clock is set back between two page loads", async () => {
    w.install();
    const first = await open("A", HOUR);
    await first.type(1, "net");
    w.kill(first.tab, true, false);
    const second = await open("A2", 0, "net");
    expect(await refusedThenTyped(second)).toBe("v0");
  }, 60_000);

  it("another tab, whose clock is ahead, queued it", async () => {
    w.install();
    const ahead = await open("B");
    await ahead.type(1, "net");
    w.kill(ahead.tab, true, false);
    const behind = await open("A", -8 * HOUR, "net");
    expect(await refusedThenTyped(behind)).toBe("v0");
  }, 60_000);

  // Typed text is kept by rewriting its row (replacePendingWrite); a row not there yet is added by the worker, whose own
  // clock must not be the one that dates it.
  it("a row the worker adds carries the stamp of the page", async () => {
    w.install();
    const page = await open("A");
    const saveOrder = await import("../lib/saveOrder");
    const stamped = await w.drive(w.start(page.tab, async () => {
      await page.tab.mods.localDb.replacePendingWrite("PATCH", "/api/nodes/n0", JSON.stringify({ markdown: "v1", base_markdown: "v0" }), "kept-key");
      const [row] = await page.tab.mods.localDb.getPendingWrites();
      return { row: row!.handed_at, page: saveOrder.saveStampOf("kept-key") };
    }), null);
    expect(stamped!.row).toBe(stamped!.page);
  }, 60_000);

  // The hand-over is its own column: a row written late is placed last in the queue and still says when it was handed
  // over, also in the next page's copy (the journal carries it).
  it("a row written late keeps its hand-over apart from its place, across a reload", async () => {
    w.install();
    const page = await open("A");
    const saveOrder = await import("../lib/saveOrder");
    const early = tabContext.run(page.tab, () => saveOrder.handedAt("late-key"));
    await w.drive(w.start(page.tab, async () => {
      const db = page.tab.mods.localDb;
      await db.addPendingWrite("PATCH", "/api/nodes/n0", JSON.stringify({ markdown: "v2", base_markdown: "v0" }), "second-key");
      await db.addPendingWrite("PATCH", "/api/nodes/n0", JSON.stringify({ markdown: "v1", base_markdown: "v0" }), "late-key");
    }), null);
    await w.drainStorage();
    w.kill(page.tab, true, false);
    const next = await w.createTab("A2");
    const rows = await w.drive(w.start(next, async () => {
      await next.mods.localDb.initLocalDb();
      return next.mods.localDb.getPendingWrites();
    }), null);
    expect(rows!.map((row) => row.idem_key)).toEqual(["second-key", "late-key"]);
    expect(rows![1]!.handed_at).toBe(early);
    expect(rows![1]!.made_at).toBeGreaterThan(rows![0]!.made_at!);
    expect(saveOrder.inSaveOrder(rows!).map((row) => row.idem_key)).toEqual(["late-key", "second-key"]);
  }, 60_000);
});
