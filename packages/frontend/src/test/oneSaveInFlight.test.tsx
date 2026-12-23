// The note editor on a slow or missing network (#3111 review): one save of a note in flight, one waiting, the newest
// text wins, and the waiting text is in the durable queue as soon as the person pauses or SAVE_MAX_WAIT_MS passes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { flushPendingSave, joinDraft, readOverviewDraft, resetDraftForNode, typeIntoDraft, __resetDraftStateForTests } from "../lib/data/draftActions";
import "../lib/data/keptWrites"; // loaded on demand by the editor; here already, so fake time is enough
import { api, noWorkspaceData, type ContentNode } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState, setSelectedId } from "../lib/appStore";

type Row = { id: number; method: string; path: string; body: string | null; idem_key: string };
const queue = vi.hoisted(() => ({ rows: [] as Row[], next: 0, added: 0, rewritten: 0 }));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getPendingWrites: vi.fn(async () => queue.rows.map((row) => ({ ...row }))),
  getRejectedWrites: vi.fn(async () => []),
  addPendingWrite: vi.fn(async (method: string, path: string, body: string | null, key: string) => {
    if (queue.rows.some((row) => row.idem_key === key)) return;
    queue.added++;
    queue.rows.push({ id: ++queue.next, method, path, body, idem_key: key });
  }),
  replacePendingWrite: vi.fn(async (method: string, path: string, body: string | null, key: string) => {
    const row = queue.rows.find((r) => r.idem_key === key);
    queue.rewritten++;
    if (row) Object.assign(row, { method, path, body });
    else queue.rows.push({ id: ++queue.next, method, path, body, idem_key: key });
  }),
  clearPendingWrite: vi.fn(async (_id: number, key: string) => { queue.rows = queue.rows.filter((row) => row.idem_key !== key); }),
  upsertNode: vi.fn(async () => {}),
  searchNodes: vi.fn(async () => []),
}));
vi.mock("../lib/api", async (orig) => ({ ...await orig() as Record<string, unknown>, api: vi.fn(async () => ({})) }));

const node = (id: string, markdown = "", title = id): ContentNode =>
  ({ id, title, node_type: "content", parent_id: null, hidden: false, markdown, source_type: "manual", slug: id, sort_order: 1 }) as ContentNode;

type Body = { markdown?: string; title?: string; base_markdown?: string };
type Sent = Body & { at: number; id: string };
let sent: Sent[] = [];
let flying = 0, mostFlying = 0;
const t0 = 1_000_000;
const text = (n: number) => `start${"x".repeat(n)}`;
const bodyOf = (row: Row) => JSON.parse(row.body!) as Body;

/** A server that answers each save after `ms`. */
function answersAfter(ms: number): void {
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method !== "PATCH") return {} as never;
    const body = JSON.parse(String(init.body)) as Body;
    const id = path.split("/").at(-1)!;
    sent.push({ ...body, at: Date.now() - t0, id });
    mostFlying = Math.max(mostFlying, ++flying);
    await new Promise((done) => setTimeout(done, ms));
    flying--;
    return node(id, body.markdown ?? "", body.title ?? id) as never;
  });
}

function open(online = true): void {
  window.history.replaceState(null, "", "/?view=notes");
  resetAppState({ online, bootstrapped: true, data: { ...noWorkspaceData, nodes: [node("s", "start"), node("o", "other")], tags: [] } });
  act(() => setSelectedId("s"));
  resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "s")!);
}
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** One letter a second: letter `s` is typed `s` seconds after the start. */
async function typeLetters(from: number, to: number): Promise<void> {
  for (let s = from; s <= to; s++) { await pass(1000); typeIntoDraft("s", { markdown: text(s) }); }
}

beforeEach(() => {
  vi.useFakeTimers({ now: t0 });
  localStorage.clear();
  bindAccountStorage("one-save-in-flight", "");
  __resetDraftStateForTests();
  Object.assign(queue, { rows: [], next: 0, added: 0, rewritten: 0 });
  sent = []; flying = 0; mostFlying = 0;
});
afterEach(() => { vi.useRealTimers(); });

describe("answers after 12 s, one letter a second for 60 s", () => {
  it("one save in flight at a time, and the newest text is in the queue 1.5 s after the last key", async () => {
    answersAfter(12_000);
    open();
    await typeLetters(1, 60);
    await pass(1500); // where main would first save this text
    expect(queue.rows.some((row) => bodyOf(row).markdown === text(60))).toBe(true);
    expect(queue.rows.length).toBeLessThanOrEqual(2); // the one in flight and the one waiting
    expect(mostFlying).toBe(1);
    expect(sent.length).toBe(5); // 6, 18, 30, 42, 54 s (5 s after the first letter, then as each is answered)
    await pass(60_000);
    expect(sent.length).toBe(6);
    expect(mostFlying).toBe(1);
    expect(sent.at(-1)!.markdown).toBe(text(60));
    expect(sent.at(-1)!.at).toBeLessThanOrEqual(66_000);
    expect(sent.at(-1)!.base_markdown).toBe(sent.at(-2)!.markdown);
    expect(queue.rows).toEqual([]);
    expect(queue.added).toBe(sent.length); // the waiting row is the one its save is sent under
  });

  it("title and body typed while a save is in flight go out together", async () => {
    answersAfter(12_000);
    open();
    typeIntoDraft("s", { markdown: text(1) });
    await pass(1500);
    typeIntoDraft("s", { title: "Renamed" });
    await pass(1500);
    typeIntoDraft("s", { markdown: text(2) });
    await pass(1500);
    expect(bodyOf(queue.rows.at(-1)!)).toMatchObject({ title: "Renamed", markdown: text(2), base_markdown: text(1) });
    await pass(30_000);
    expect(sent.map((s) => [s.title, s.markdown])).toEqual([[undefined, text(1)], ["Renamed", text(2)]]);
  });

  it("typed back to what is in flight: the waiting row does not keep the older text", async () => {
    answersAfter(12_000);
    open();
    typeIntoDraft("s", { markdown: text(1) });
    await pass(1500);
    typeIntoDraft("s", { markdown: text(2) });
    await pass(1500);
    typeIntoDraft("s", { markdown: text(1) });
    await pass(1500);
    expect(queue.rows.map((row) => bodyOf(row).markdown)).toEqual([text(1), text(1)]);
    await pass(30_000);
    expect(sent.length).toBe(1);
    expect(queue.rows).toEqual([]);
  });

  it("the page leaves with one in flight and one waiting: the newest is handed over once, after the one in flight", async () => {
    answersAfter(12_000);
    open();
    typeIntoDraft("s", { markdown: text(1) });
    await pass(1500);
    typeIntoDraft("s", { markdown: text(2) });
    await pass(1500);
    typeIntoDraft("s", { markdown: text(3) });
    await act(async () => { void flushPendingSave({ keepalive: true }); await vi.advanceTimersByTimeAsync(0); });
    expect(queue.rows.map((row) => bodyOf(row).markdown)).toEqual([text(1), text(3)]);
    await pass(60_000);
    expect(sent.map((s) => s.markdown)).toEqual([text(1), text(3)]);
    expect(queue.rows).toEqual([]);
  });

  it("switching note and back keeps the waiting text on screen, and it lands", async () => {
    answersAfter(12_000);
    open();
    const other = getAppState().data.nodes.find((n) => n.id === "o")!;
    typeIntoDraft("s", { markdown: text(1) });
    await pass(1500);
    typeIntoDraft("s", { markdown: text(2) });
    act(() => { setSelectedId("o"); resetDraftForNode(other); });
    await pass(100);
    expect(queue.rows.at(-1) && bodyOf(queue.rows.at(-1)!).markdown).toBe(text(2));
    act(() => { setSelectedId("s"); resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "s")!); });
    expect(getAppState().overviewDraft).toBe(text(2));
    act(() => { setSelectedId("o"); resetDraftForNode(other); });
    await pass(60_000);
    expect(sent.map((s) => [s.id, s.markdown])).toEqual([["s", text(1)], ["s", text(2)]]);
    expect(readOverviewDraft("s")).toBeNull(); // nothing left waiting: the draft is closed
  });

  it("the same note in two panes shares one draft: one in flight, the newest next", async () => {
    answersAfter(12_000);
    open();
    const leave = joinDraft(getAppState().data.nodes.find((n) => n.id === "s")!);
    await typeLetters(1, 8);
    leave();
    await typeLetters(9, 20);
    await pass(60_000);
    expect(mostFlying).toBe(1);
    expect(sent.length).toBe(3); // 6, 18, 30 s
    expect(sent.at(-1)!.markdown).toBe(text(20));
  });
});

describe("offline for 60 s of typing", () => {
  it("queues one save per SAVE_MAX_WAIT_MS, sends none, and the last holds everything", async () => {
    answersAfter(0);
    open(false);
    await typeLetters(1, 60);
    await pass(1500);
    expect(sent).toEqual([]);
    expect(queue.rows.length).toBe(12);
    expect(bodyOf(queue.rows.at(-1)!).markdown).toBe(text(60));
  });
});
