// Text typed into a note, then the page killed with no event (a browser closed as a whole, a killed process, a tab the
// system took back) before its save was made. The rule (docs/architecture/note-writes.md「打的字先留在這台裝置」):
//
//   DRAFT_KEEP_MS after a key (plus one row write) the text is in the offline queue, under the key its save will use,
//   and the next page sends it, once; until then the page says it is not kept (draftJournal.undurable).
//
// Where the text is kept: in the note's typing record (lib/data/typingRecord.ts), as in every browser with a database; or in the
// draft's own row (lib/data/draftJournal.ts), for the notes no record can hold. The rule is one, so each case runs on both.
//
// Each run is the real client stack (tabWorld: draftActions → noteWriter → writeQueue → localDb → localDbWorker with
// sql.js), fresh module instances per page, over one fake IndexedDB that outlives the page.

import "./helpers/offlineNetwork";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  const shared = globalThis as { __ondenSql?: ReturnType<typeof real.default>; __ondenDatabases?: Array<{ close(): void }> };
  return {
    default: async () => {
      const SQL = await (shared.__ondenSql ??= real.default());
      class TrackedDatabase extends SQL.Database {
        constructor(data?: ArrayLike<number> | Buffer | null) { super(data); (shared.__ondenDatabases ??= []).push(this); }
      }
      return { ...SQL, Database: TrackedDatabase };
    },
  };
});
vi.mock("../lib/api", async (original) => {
  const { tabApi } = await import("./helpers/tabWorld");
  // Not vi.fn: vitest keeps every mock and the values it returned, and a returned promise carries its tab.
  return { ...await original<typeof import("../lib/api")>(), api: tabApi };
});

/** Whether the pages keep typing records. */
const how = vi.hoisted(() => ({ records: true }));
vi.mock("../lib/data/typingDue", async (original) => ({ ...await original<typeof import("../lib/data/typingDue")>(), get RECORDS_TYPING() { return how.records; } }));

import { noteVersion, tabContext, theWorld, type Tab } from "./helpers/tabWorld";

const w = theWorld;
beforeAll(async () => { await (await import("sql.js")).default(); });
afterEach(() => w.uninstall());

type Page = {
  tab: Tab;
  /** Types `vN` into the note's editor. */
  type(n: number): void;
  drafts: typeof import("../lib/data/draftActions");
  journal?: typeof import("../lib/data/draftJournal").draftJournal;
};

/** Looked up, not imported: on code without the journal the cases then fail on what they assert, not on loading. */
const journals = import.meta.glob<typeof import("../lib/data/draftJournal")>("../lib/data/draftJournal.ts");

/** A booted page with note n0 open in its editor. */
async function editing({ locks = true } = {}): Promise<Page> {
  w.install();
  // A page served over plain http (a self-hosted server on the local network), or an old browser.
  if (!locks) Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  const tab = await w.createTab("A");
  await w.drive(w.start(tab, () => tab.mods.syncEngine.boot()), "deliver");
  await w.advance(20_000);
  await w.drainStorage();
  const drafts = await import("../lib/data/draftActions");
  const journal = (await journals["../lib/data/draftJournal.ts"]?.())?.draftJournal;
  tabContext.run(tab, () => drafts.resetDraftForNode(tab.mods.appStore.getNode("n0")!));
  return { tab, drafts, journal, type: (n) => tabContext.run(tab, () => drafts.typeIntoDraft("n0", { markdown: `v${n}` })) };
}

/** Time passes and the disk keeps up; no request is answered. */
async function pass(ms: number): Promise<void> {
  // The journal's code loads with the first key (a real import, which the faked clock does not wait for).
  await vi.dynamicImportSettled();
  await w.advance(ms);
  await w.drainStorage();
}

/** A second tab of the same browser, booted while the first goes on (no time passes for it beyond the boot's own). */
async function secondTab(): Promise<{ tab: Tab; shown(): number }> {
  const tab = await w.createTab("B");
  await w.drive(w.start(tab, () => tab.mods.syncEngine.boot()), "deliver");
  const drafts = await import("../lib/data/draftActions");
  tabContext.run(tab, () => drafts.resetDraftForNode(tab.mods.appStore.getNode("n0")!));
  return { tab, shown: () => noteVersion(tabContext.run(tab, () => drafts.readOverviewDraft("n0")!.markdown)) };
}

async function drain(tab: Tab): Promise<void> {
  for (let round = 0; round < 3; round++) {
    await w.drive(w.start(tab, () => tab.mods.writeQueue.flushPendingWrites()), "deliver");
    await w.advance(30_000);
    await w.drainStorage();
  }
}

const patches = () => w.server.requests.filter((r) => r.method === "PATCH");
const textOf = (body: string | null) => noteVersion((JSON.parse(body ?? "{}") as { markdown?: string }).markdown);

/** The page dies; another opens on the same disk, boots and sends what waits. The text the server then holds. */
async function killAndReopen(page: Page): Promise<number> {
  w.kill(page.tab, false, false);
  const tab = await w.createTab("A2");
  await w.drive(w.start(tab, () => tab.mods.syncEngine.boot()), "deliver");
  for (let round = 0; round < 3; round++) {
    await w.drive(w.start(tab, () => tab.mods.writeQueue.flushPendingWrites()), "deliver");
    await w.advance(30_000);
    await w.drainStorage();
  }
  return w.server.notes.get("n0")!.n;
}

describe.each([["its typing record", true], ["the draft's own row", false]] as const)("typed text of a page killed before its save, kept in %s", (_where, records) => {
  beforeEach(() => { how.records = records; });
  /** Nothing of the note was saved. (A record may be sent all the same: two edits, the second taking the first back.) */
  const expectNoSave = () => { if (records) expect(w.server.changes.get("n0")).toBeUndefined(); else expect(patches().length).toBe(0); };
  /** The page says the text is not kept yet (what a record holds is said by the draft's status instead). */
  const undurable = (page: Page) => (records ? null : page.journal?.undurable());
  it("is sent by the next page", async () => {
    const page = await editing();
    page.type(1);
    await pass(500);
    expect(patches().length).toBe(0); // not a save yet: only kept
    expect(undurable(page)).not.toBe(true);
    expect(await killAndReopen(page)).toBe(1);
  }, 60_000);

  // A browser closed as a whole sends no page event, so only the row written by then is left. 100 ms is under the gap
  // between two keys of ordinary typing: the newest key is at risk, not the last word.
  it("is on this device 100 ms after the key", async () => {
    const page = await editing();
    page.type(1);
    await pass(100);
    page.type(2);
    await pass(100);
    expect(await killAndReopen(page)).toBe(2);
  }, 60_000);

  it("is the newest text the row was rewritten with", async () => {
    const page = await editing();
    page.type(1);
    await pass(500);
    page.type(2);
    expect(undurable(page)).not.toBe(false); // typed, and no row holds it yet
    await pass(500);
    expect(undurable(page)).not.toBe(true);
    expect(await killAndReopen(page)).toBe(2);
  }, 60_000);

  it("is kept while its save waits behind one the server has not answered", async () => {
    const page = await editing();
    page.type(1);
    await pass(2_000); // saved, never answered
    expect(patches().map((r) => textOf(r.body))).toEqual([1]);
    page.type(2);
    // The save is made before any row of this text was due (⌘S, a switch of notes), and waits.
    void tabContext.run(page.tab, () => page.drafts.flushPendingSave());
    await pass(0);
    expect(await killAndReopen(page)).toBe(2);
  }, 60_000);

  it("is the page-exit save's text even when the row is older than it", async () => {
    const page = await editing();
    page.type(1);
    await pass(500);
    page.type(2);
    page.tab.fire("pagehide");
    window.dispatchEvent(new Event("pagehide"));
    void tabContext.run(page.tab, () => page.drafts.flushPendingSave({ keepalive: true })); // what the editor does on it
    expect(await killAndReopen(page)).toBe(2); // killed before any storage step of that save
  }, 60_000);

  it("is sent once: under the key of its row, or as what the server already took of the record", async () => {
    const page = await editing();
    page.type(1);
    await pass(500);
    await w.advance(2_000);
    await w.drive(w.start(page.tab, () => page.drafts.flushPendingSave()), "deliver");
    await pass(2_000);
    expect(await killAndReopen(page)).toBe(1);
    expect(new Set(patches().map((r) => r.key)).size).toBe(1);
    expect(w.server.changes.get("n0")).toBe(1);
  }, 60_000);

  it("typed back to what the server holds: no row is left", async () => {
    const page = await editing();
    page.type(1);
    await pass(500);
    page.type(0);
    await pass(500);
    expect(await killAndReopen(page)).toBe(0);
    expectNoSave();
  }, 60_000);

  it("typed back and killed at once: the text that was taken away does not come back", async () => {
    const page = await editing();
    page.type(1);
    await pass(500);
    page.type(0);
    await pass(0); // the disk keeps up; no timer of the journal is due
    expect(await killAndReopen(page)).toBe(0);
    expectNoSave();
  }, 60_000);

  it("typed back while the next row is still being written: it is taken out as soon as that write ends", async () => {
    const page = await editing();
    page.type(1);
    await pass(500);
    page.type(2);
    await w.advance(50); // the row write of v2 has started
    page.type(0);
    await pass(0);
    expect(await killAndReopen(page)).toBe(0);
  }, 60_000);

  it("without Web Locks another tab cannot send a row of text still being typed: the save is applied", async () => {
    const page = await editing({ locks: false });
    page.type(1);
    await pass(500);
    const other = await w.createTab("B");
    await w.drive(w.start(other, () => other.mods.syncEngine.boot()), "deliver");
    await w.drive(w.start(other, () => other.mods.writeQueue.flushPendingWrites()), "deliver");
    await w.drainStorage();
    page.type(2);
    await w.drive(w.start(page.tab, () => page.drafts.flushPendingSave()), "deliver");
    await w.advance(30_000);
    await w.drainStorage();
    expect(w.server.notes.get("n0")!.n).toBe(2);
  }, 60_000);

  it("typed back to what the save in flight carries, killed at once: the row takes that", async () => {
    const page = await editing();
    page.type(1);
    await pass(2_000); // saved, never answered
    page.type(2);
    await pass(500);
    page.type(1);
    await pass(50);
    expect(await killAndReopen(page)).toBe(1);
  }, 60_000);

  it("without Web Locks, a save waiting for the one in flight is still kept", async () => {
    const page = await editing({ locks: false });
    page.type(1);
    await pass(2_000);
    page.type(2);
    void tabContext.run(page.tab, () => page.drafts.flushPendingSave());
    await pass(0);
    expect(await killAndReopen(page)).toBe(2);
  }, 60_000);

  // Another tab shows the server's text while this one is still typing: editing on top of unsent text duplicated it.
  it("a second tab shows the server's text while the first is typing, and the typed text once that page is gone", async () => {
    const page = await editing();
    page.type(1);
    await pass(500);
    const other = await secondTab();
    expect(patches().length).toBe(0);
    expect(other.shown()).toBe(0);
    w.kill(page.tab, false, false);
    w.kill(other.tab, false, false);
    const next = await w.createTab("C");
    await w.drive(w.start(next, () => next.mods.syncEngine.boot()), "deliver");
    await drain(next);
    expect(next.display("n0")).toBe(1);
    expect(w.server.notes.get("n0")!.n).toBe(1);
  }, 60_000);

  for (const [status, what] of [[403, "no permission"], [409, "conflict"], [413, "too large"], [404, "note deleted"]] as const) {
    it(`refused with ${status} (${what}) on the next page: the text is in recovery`, async () => {
      const page = await editing();
      page.type(1);
      await pass(500);
      w.kill(page.tab, false, false);
      const respond = w.server.respond.bind(w.server);
      w.server.respond = (req, outcome) => {
        if (req.method !== "PATCH") return respond(req, outcome);
        req.state = "done";
        req.reject(new req.tab.mods.api.ApiError(status, JSON.stringify({ error: "x" })));
      };
      const next = await w.createTab("A2");
      await w.drive(w.start(next, () => next.mods.syncEngine.boot()), "deliver");
      await drain(next);
      const kept = await w.drive(w.start(next, () => next.mods.localDb.getRejectedWrites()), "deliver");
      expect(kept!.map((write) => textOf(write.body))).toEqual([1]);
      expect(tabContext.run(next, () => next.mods.writeRecovery.getRecoveryWrites()).map((write) => write.noteText?.markdown)).toEqual(["v1"]);
      w.server.respond = respond;
    }, 60_000);
  }
});
