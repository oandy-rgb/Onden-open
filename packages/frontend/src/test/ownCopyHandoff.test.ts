// @vitest-environment jsdom
// Changing this browser to keeping its own copy while another tab has the server page open (lib/ownCopyHandoff.ts, lib/deviceMode.ts
// chooseOwnCopy): the choice is written only when no server page still holds anything, and a page that holds something stays and says so.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { answerOwnCopyHandoff, askServerPagesToLetGo, tellServerPages, type HandoffScreen } from "../lib/ownCopyHandoff";
import { chooseOwnCopy, finishOnServerPage, takeFinishMark } from "../lib/deviceMode";

const seen = vi.hoisted(() => [] as string[]);
vi.mock("../lib/data", () => ({ localCopy: { endBeforeErase: () => {} } }));
vi.mock("../lib/pageUrl", async (load) => ({ ...(await load<typeof import("../lib/pageUrl")>()), leaveFor: (address: string) => { seen.push(`leave ${address}`); } }));
vi.mock("../lib/keptProgram", () => ({ releaseProgram: async () => {} }));

const stops: Array<() => void> = [];
/** A server page in another tab: `held` is what it still holds once it has saved and sent. */
const serverPage = (held: () => Promise<number>, untoldAfterMs?: number, chosen: () => Promise<boolean> = async () => false) => {
  const screens: HandoffScreen["kind"][] = [];
  stops.push(answerOwnCopyHandoff(async () => { seen.push("stop and send"); return held(); }, (screen) => { screens.push(screen.kind); }, { untoldAfterMs, chosen }));
  return screens;
};
const quick = { answerWithinMs: 50, sentWithinMs: 500 };
const settle = () => new Promise((done) => setTimeout(done, 50));

beforeEach(() => {
  seen.length = 0;
  sessionStorage.clear();
  vi.stubGlobal("caches", { open: async (name: string) => { seen.push(`choose ${name}`); } });
});
afterEach(() => {
  tellServerPages(false);
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllGlobals();
});

it("with no server page open, nothing stands in the way", async () => {
  expect(await askServerPagesToLetGo(quick)).toBe(0);
});

it("a server page that still holds words after sending keeps the choice from being written, and says so", async () => {
  const screens = serverPage(async () => 2);
  expect(await chooseOwnCopy(async () => 0)).toEqual({ held: 2, elsewhere: true });
  await settle();
  expect(seen).toEqual(["stop and send"]);
  expect(screens).toEqual(["stopped", "held"]);
});

it("once every server page has sent everything, the choice is written and they go over to the own copy", async () => {
  const screens = serverPage(async () => 0);
  expect(await chooseOwnCopy(async () => 0)).toBeUndefined();
  await settle();
  expect(seen).toEqual(["stop and send", "choose onden-own-copy", "leave /own/", "leave /own/"]);
  expect(screens).toEqual(["stopped"]);
});

it("a server page that stopped but does not say in time is taken to hold something", async () => {
  serverPage(() => new Promise(() => {}));
  expect(await askServerPagesToLetGo(quick)).toBe(1);
});

it("two pages: one holding is enough to keep the choice from being written, and the other goes on editing", async () => {
  const holding = serverPage(async () => 1);
  const clear = serverPage(async () => 0);
  expect(await askServerPagesToLetGo(quick)).toBe(1);
  tellServerPages(false);
  await settle();
  expect(holding).toEqual(["stopped", "held"]);
  expect(clear).toEqual(["stopped", "none"]);
  expect(seen.filter((step) => step.startsWith("leave"))).toEqual([]);
});

it("a server page opened after the asking saves and sends when told, and stays if it still holds something", async () => {
  const ask = askServerPagesToLetGo(quick);
  expect(await ask).toBe(0);
  const late = serverPage(async () => 1);
  tellServerPages(true);
  await settle();
  expect(late).toEqual(["stopped", "held"]);
  expect(seen).toEqual(["stop and send"]);
});

it("the asking page closing before it says how it ended does not leave a server page covered", async () => {
  const screens = serverPage(async () => 0, 100);
  const asker = new BroadcastChannel("onden-own-copy-handoff");
  asker.postMessage({ kind: "ask", ask: "gone" });
  asker.close();
  await new Promise((done) => setTimeout(done, 250));
  expect(screens).toEqual(["stopped", "none"]);
});

it("what the page writing the choice holds itself keeps it from being written: a closed tab left it, and no open page answers for it", async () => {
  expect(await chooseOwnCopy(async () => 1)).toEqual({ held: 1, elsewhere: false });
  expect(seen).toEqual([]);
});

it("the own copy's setup page writes no choice itself: it hands the last step to the server page", async () => {
  finishOnServerPage();
  expect(seen).toEqual(["leave /"]);
  expect(takeFinishMark()).toBe(true);
  expect(takeFinishMark()).toBe(false);
});

it.each([
  ["visibilitychange", () => document.dispatchEvent(new Event("visibilitychange"))],
  ["pageshow", () => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }))],
])("a server page that was never told finds the choice when it comes back (%s): it sends, then goes over", async (_name, comeBack) => {
  let chosen = false;
  const screens = serverPage(async () => 0, undefined, async () => chosen);
  comeBack();
  await settle();
  expect(seen).toEqual([]);
  chosen = true;
  comeBack();
  await settle();
  expect(screens).toEqual(["stopped"]);
  expect(seen).toEqual(["stop and send", "leave /own/"]);
});

it("…and one that still holds something stays and says so", async () => {
  const screens = serverPage(async () => 1, undefined, async () => true);
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
  expect(screens).toEqual(["stopped", "held"]);
  expect(seen).toEqual(["stop and send"]);
});
