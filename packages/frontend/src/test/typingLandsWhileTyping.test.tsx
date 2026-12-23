// #3104: typing that never pauses still lands. Rule: text not yet on the server (or in the offline queue) is at most
// SAVE_MAX_WAIT_MS old, however the person types. One debounce owns it (lib/persistScheduler createSaveDebounce);
// the note editor's save path (draftActions) uses it for body and title alike.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { resetDraftForNode, setEditorComposing, typeIntoDraft, __resetDraftStateForTests } from "../lib/data/draftActions";
import { api, noWorkspaceData, type ContentNode } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState, setSelectedId } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";
/** The longest wait lib/persistScheduler promises (its SAVE_MAX_WAIT_MS, not exported: nothing else in the app reads it). */
const SAVE_MAX_WAIT_MS = 5000;

vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getPendingWrites: vi.fn(async () => []),
  addPendingWrite: vi.fn(async () => {}),
  searchNodes: vi.fn(async () => []),
}));
vi.mock("../lib/api", async (orig) => ({ ...await orig() as Record<string, unknown>, api: vi.fn(async () => ({})) }));

const node = (id: string, markdown = ""): ContentNode =>
  ({ id, title: id, node_type: "content", parent_id: null, hidden: false, markdown, source_type: "manual", slug: id, sort_order: 1 }) as ContentNode;

type Sent = { at: number; markdown: unknown };
let sent: Sent[] = [];
let answer: (markdown: string) => string = (m) => m;
const t0 = 1_000_000;

beforeEach(async () => {
  vi.useFakeTimers({ now: t0 });
  localStorage.clear();
  bindAccountStorage("typing-lands-test", "");
  setLocalePref("en");
  __resetDraftStateForTests();
  sent = [];
  answer = (m) => m;
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method !== "PATCH") return {} as never;
    const body = JSON.parse(String(init.body)) as { markdown?: string };
    sent.push({ at: Date.now() - t0, markdown: body.markdown });
    return node("s", answer(String(body.markdown ?? ""))) as never;
  });
  window.history.replaceState(null, "", "/?view=notes");
  resetAppState({ online: true, bootstrapped: true, data: { ...noWorkspaceData, nodes: [node("s", "start")], tags: [] } });
  act(() => setSelectedId("s"));
  resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "s")!);
});
afterEach(() => { vi.useRealTimers(); });

/** One keystroke a second for `seconds`, typing "start" + n letters. */
async function typeEverySecond(seconds: number): Promise<void> {
  for (let s = 1; s <= seconds; s++) {
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    typeIntoDraft("s", { markdown: `start${"x".repeat(s)}` });
  }
}

/** The longest stretch a typed letter waited before a request carrying it left. */
function longestUnlanded(seconds: number): number {
  let worst = 0;
  for (let s = 1; s <= seconds; s++) {
    const typedAt = s * 1000;
    const carrier = sent.find((r) => r.at >= typedAt && String(r.markdown).length >= "start".length + s);
    worst = Math.max(worst, carrier ? carrier.at - typedAt : Infinity);
  }
  return worst;
}

describe("typing without a pause", () => {
  it("40 s of a key a second: every letter has left within SAVE_MAX_WAIT_MS of being typed", async () => {
    await typeEverySecond(40);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(sent.length).toBeGreaterThanOrEqual(7);
    expect(longestUnlanded(40)).toBeLessThanOrEqual(SAVE_MAX_WAIT_MS);
    expect(sent.at(-1)!.markdown).toBe(`start${"x".repeat(40)}`);
  });

  it("an IME composition open the whole time: saves still land, and the composing text is never replaced under it", async () => {
    answer = (m) => `${m}\nfrom another device`; // the server merged outside text in
    const owner = Symbol("editor");
    setEditorComposing("s", true, owner);
    await typeEverySecond(20);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(getAppState().overviewDraft).toBe(`start${"x".repeat(20)}`); // the composition is untouched
    setEditorComposing("s", false, owner);
  });

  it("a server that answers after 8 s: never two saves of the note at once, and the last text is complete", async () => {
    let inFlight = 0, worst = 0;
    vi.mocked(api).mockImplementation(async (_path: string, init?: RequestInit) => {
      if (init?.method !== "PATCH") return {} as never;
      const body = JSON.parse(String(init.body)) as { markdown?: string };
      inFlight++; worst = Math.max(worst, inFlight);
      sent.push({ at: Date.now() - t0, markdown: body.markdown });
      await new Promise((r) => setTimeout(r, 8000));
      inFlight--;
      return node("s", String(body.markdown)) as never;
    });
    await typeEverySecond(30);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(worst).toBe(1);
    expect(sent.at(-1)!.markdown).toBe(`start${"x".repeat(30)}`);
    expect(getAppState().overviewDraft).toBe(`start${"x".repeat(30)}`);
  });

  it("stopping lands the last text once; typing back to what the server has sends nothing", async () => {
    await typeEverySecond(12);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    const landed = sent.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(sent.length).toBe(landed); // nothing changed: nothing more is sent

    typeIntoDraft("s", { markdown: `start${"x".repeat(12)}y` });
    typeIntoDraft("s", { markdown: `start${"x".repeat(12)}` }); // typed and typed back
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(sent.length).toBe(landed);
  });
});
