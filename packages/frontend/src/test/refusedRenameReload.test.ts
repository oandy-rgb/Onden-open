// A rename the server refuses, on a page that is reloaded right after: the local copy must not come back with the
// refused name. The copy's rows are saved as a whole snapshot 2 s after the last change; here that save falls between
// the optimistic name and the refusal, the one order in which the refused name is already on disk.
//
// The real client stack (tabWorld: noteWriter → writeLifecycle → writeQueue → localDb → localDbWorker with sql.js).

import "./helpers/offlineNetwork";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  const shared = globalThis as { __ondenSql?: ReturnType<typeof real.default> };
  return { default: () => (shared.__ondenSql ??= real.default()) };
});
vi.mock("../lib/api", async (original) => {
  const { tabApi } = await import("./helpers/tabWorld");
  return { ...await original<typeof import("../lib/api")>(), api: tabApi };
});

import { dataCtx, tabContext, theWorld, type Tab } from "./helpers/tabWorld";

const w = theWorld;
beforeAll(async () => { await (await import("sql.js")).default(); });
beforeEach(() => localStorage.clear());
afterEach(() => w.uninstall());

async function open(name: string) {
  const tab = await w.createTab(name);
  await w.drive(w.start(tab, () => tab.mods.syncEngine.boot()));
  await w.advance(20_000);
  await w.drainStorage();
  return tab;
}

const titleIn = (tab: Tab) => tab.mods.appStore.getAppState().data.nodes.find((node) => node.id === "n0")?.title;

it("a refused rename is not on the page reloaded right after it", async () => {
  w.install();
  const first = await open("A");
  let refused = false;
  const rename = w.start(first, () => tabContext.run(first, () => first.mods.noteWriter.makeNoteWriter(dataCtx(first)).patch("n0", { title: "refused name" })),
    () => { refused = true; });
  // Sent, not yet answered; the copy's 2 s save lands now.
  await w.drive(vi.waitFor(() => expect(w.server.inflight.some((req) => req.method === "PATCH")).toBe(true)), null);
  await w.drive(w.start(first, () => first.mods.localDb.flushLocalDbSync()), null);
  await w.drainStorage();
  await w.drive(rename, "refuse");
  expect(refused, "the server refused the rename").toBe(true);
  expect(titleIn(first), "the page takes the name back").toBe("n0");
  await w.drainStorage(); // the save the refusal started reaches disk; the 2 s debounce's timer has not run
  // Gone at once: no timer runs and nothing still being stored is kept.
  w.kill(first, false, false);

  const second = await w.createTab("A2");
  second.goOffline(); // what it shows is the local copy's
  await w.drive(w.start(second, () => second.mods.syncEngine.boot()), "net");
  await w.drainStorage();
  expect(titleIn(second)).toBe("n0");
}, 60_000);
