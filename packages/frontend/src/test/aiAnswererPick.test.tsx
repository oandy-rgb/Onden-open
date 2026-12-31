import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// What is typed in the AI box lives per note for the page's life (noteChatDraft): each test starts with none.
import { noteChatDraft } from "../components/infoAi/noteChatDraft";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ContentNode } from "../lib/api";

// 「誰來回答」(the picker above the AI box) remembers who the person chose: switching to another note and back,
// closing and opening the panel, and a reload all keep it (kept per signed-in account and per space, lib/accountPrefStore).
// A choice that no longer works (the AI is gone, off, or not usable in this space) falls back to the first AI and is
// forgotten, never an error. No real API is reached: `api` is a fake and the pref's server door is a Map.
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", () => ({ getPendingWrites: vi.fn(async () => []) }));
vi.mock("../lib/capabilities", async (original) => ({ ...await original<typeof import("../lib/capabilities")>(), useCapabilities: () => ({ canEdit: () => true }) }));
const server = new Map<string, unknown>();
const writes: { key: string; value: unknown }[] = [];
let serverGate: Promise<void> | null = null; // holds the account's saved-value read back until released
vi.mock("../lib/data", async (original) => {
  const real = await original<typeof import("../lib/data")>();
  return {
    ...real,
    reads: { ...real.reads, people: { ...real.reads.people, myPref: async (key: string) => { await serverGate; return { value: server.get(key) ?? null }; } } },
    accountPrefWriter: { ...real.accountPrefWriter, save: async (key: string, body: { value: unknown }) => { writes.push({ key, value: body.value }); server.set(key, body.value); } },
  };
});
const { api, noWorkspaceData } = await import("../lib/api");
const { resetAppState } = await import("../lib/appStore");
const { setLocalePref } = await import("../lib/i18n");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { default: InfoAiTab } = await import("../components/infoAi/InfoAiTab");
const { answererPref } = await import("../components/infoAi/answererPref");
const { PREFS, setPrefJson } = await import("../lib/prefs");

const apiMock = vi.mocked(api);
const mk = (id: string, space: string): ContentNode => ({ id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual", updated_at: "2026-10-01T00:00:00Z", space_id: space });
const S1 = "5a1f0c2e-0000-4000-8000-0000000000a1";
const S2 = "5a1f0c2e-0000-4000-8000-0000000000a2";
const R1 = "7e000000-0000-4000-8000-000000000001";
const R2 = "7e000000-0000-4000-8000-000000000002";
const R9 = "7e000000-0000-4000-8000-000000000009";
const noteA = mk("a", S1);
const noteB = mk("b", S1); // same space as A
const noteC = mk("c", S2); // another space

const role = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  actor_id: id, handle: id, name, default_runtime: "api", reason: null, model_name: null,
  runtimes: [{ kind: "api", available: true, unavailable_reason: null }, { kind: "mcp", available: false, unavailable_reason: "no_token" }], ...extra,
});
const FIRST = role(R1, "小助手");
const SECOND = role(R2, "第二位");

// What each note's roles request answers (the list differs per space).
let rolesOf: Record<string, unknown[] | (() => Promise<unknown[]>)> = {};
function route() {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const roles = /^\/api\/ai\/panel-chat\/([^/]+)\/roles$/.exec(path);
    if (roles) { const answer = rolesOf[roles[1]!]; return { roles: typeof answer === "function" ? await answer() : answer ?? [] }; }
    if (/^\/api\/ai\/panel-chat\/[^/]+$/.test(path) && !init?.method) return { turns: [] };
    if (path === "/api/spaces") return { spaces: [] };
    if (path === "/api/ai/panel-chat" && init?.method === "POST") return { session_id: "s9", created: true };
    throw new Error(`unexpected ${init?.method ?? "GET"} ${path}`);
  });
}
// The empty box says who answers as its hint; choosing is a command behind `+`.
const box = () => screen.findByPlaceholderText(/^Ask (?!the AI)/);
const answererText = async () => (await box()).getAttribute("placeholder");
/** Open the picker and choose the AI named `name`. */
async function choose(name: string) {
  await box();
  fireEvent.click(screen.getByRole("button", { name: "Sources and commands" }));
  fireEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name: new RegExp(name) }));
}
const rolesAsked = (path: string) => apiMock.mock.calls.filter(([p]) => p === path).length;
const asked = () => apiMock.mock.calls.filter(([path, init]) => path === "/api/ai/panel-chat" && init?.method === "POST").map(([, init]) => JSON.parse(String(init!.body)));

const tab = (node: ContentNode) => <InfoAiTab node={node} onSelectNode={() => {}} />;

beforeEach(() => {
  localStorage.clear();
  server.clear(); writes.length = 0; serverGate = null;
  apiMock.mockReset();
  setLocalePref("en");
  bindAccountStorage("me", "https://onden.test");
  resetAppState({ data: { ...noWorkspaceData, nodes: [noteA, noteB, noteC] }, online: true });
  rolesOf = { a: [FIRST, SECOND], b: [FIRST, SECOND], c: [FIRST, SECOND] };
  route();
});
afterEach(() => { cleanup(); for (const n of [noteA, noteB, noteC]) noteChatDraft(n.id).write(""); resetAppState(); });

describe("who answers is remembered", () => {
  it("a choice that is not the first AI survives going to another note in the space and coming back", async () => {
    const view = render(tab(noteA));
    expect(await answererText()).toContain("小助手");
    await choose("第二位");
    await waitFor(async () => expect(await answererText()).toContain("第二位"));

    view.rerender(tab(noteB)); // another note: the panel loads its roles again
    await waitFor(() => expect(rolesAsked("/api/ai/panel-chat/b/roles")).toBeGreaterThan(0));
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
    view.rerender(tab(noteA)); // and back: still not the first AI
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
  });

  it("closing the panel and opening it again keeps the choice, and the question goes to that AI", async () => {
    const view = render(tab(noteA));
    await choose("第二位");
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
    view.unmount();

    render(tab(noteA));
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
    fireEvent.change(screen.getByLabelText("Ask the AI"), { target: { value: "你好" } });
    fireEvent.click(screen.getByRole("button", { name: "Send question" }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0]).toMatchObject({ agent_actor_id: R2, node_id: "a" });
  });

  it("a reload (the account's saved choice read from the server again) still shows it", async () => {
    const view = render(tab(noteA));
    await choose("第二位");
    await waitFor(() => expect(server.size).toBe(1)); // the choice reached the account
    view.unmount();
    localStorage.clear(); // a new page on a device that has nothing of its own yet
    answererPref.store.forget();

    render(tab(noteA));
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
  });

  it("the list is still loading on the next note: the choice is not washed out by the empty moment", async () => {
    const view = render(tab(noteA));
    await choose("第二位");
    await waitFor(async () => expect(await answererText()).toContain("第二位"));

    let release: (roles: unknown[]) => void = () => {};
    rolesOf.b = () => new Promise<unknown[]>((resolve) => { release = resolve; });
    view.rerender(tab(noteB));
    await waitFor(() => expect(rolesAsked("/api/ai/panel-chat/b/roles")).toBeGreaterThan(0));
    release([FIRST, SECOND]);
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
  });

  it("another space does not borrow the choice made in this one", async () => {
    const view = render(tab(noteA));
    await choose("第二位");
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
    view.rerender(tab(noteC)); // the other space has the same AIs, but nobody chose here
    await waitFor(() => expect(rolesAsked("/api/ai/panel-chat/c/roles")).toBeGreaterThan(0));
    await waitFor(async () => expect(await answererText()).toContain("小助手"));
    view.rerender(tab(noteA)); // the first space kept its own
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
  });

  it("another account on the same device does not see or reuse the choice", async () => {
    const view = render(tab(noteA));
    await choose("第二位");
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
    view.unmount();

    bindAccountStorage("someone-else", "https://onden.test");
    server.clear(); // their server rows are their own: anything shown now could only have come from this device's copy of the first account
    answererPref.store.forget();
    render(tab(noteA));
    expect(await answererText()).toContain("小助手");
    expect(answererPref.store.get().value).toBeNull();
  });
});

/** What this device's copy of the account's choice holds before the page opens (an older copy, not yet seen by the server). */
const seedLocal = (value: unknown) => {
  setPrefJson(PREFS.aiAnswererCopy, { value, dirty: false, editedAt: null });
  answererPref.store.forget();
};
const remembered = (space: string) => (answererPref.store.get().value?.[space] ?? null);

describe("a remembered AI that is gone", () => {
  it("one that is no longer in the note's list falls back to the first AI without an error, and is forgotten", async () => {
    const view = render(tab(noteA));
    await choose("第二位");
    await waitFor(() => expect(remembered(S1)?.roleId).toBe(R2));
    view.unmount();
    rolesOf.a = [FIRST];
    render(tab(noteA));
    await waitFor(async () => expect(await answererText()).toContain("小助手"));
    await waitFor(() => expect(remembered(S1)?.roleId ?? null).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is not forgotten before the account's saved choice has been read: an older copy must not overwrite a newer one", async () => {
    server.set("aiAnswerer", { [S1]: { roleId: R2, at: 5000 }, [S2]: { roleId: R2, at: 5000 } }); // another device chose R2 in both spaces
    seedLocal({ [S1]: { roleId: R9, at: 1000 }, [S2]: { roleId: R2, at: 1000 } }); // this device still has an older, now dead choice
    let release: () => void = () => {};
    serverGate = new Promise<void>((resolve) => { release = resolve; });
    render(tab(noteA)); // the list comes back at once, the account's saved choice does not
    await waitFor(async () => expect(await answererText()).toContain("小助手"));
    await new Promise((done) => setTimeout(done, 60));
    expect(writes).toEqual([]); // nothing written on the strength of an old copy
    release();
    await waitFor(async () => expect(await answererText()).toContain("第二位")); // the other device's choice wins
    expect(writes).toEqual([]);
  });

  it("an empty list forgets nothing", async () => {
    const view = render(tab(noteA));
    await choose("第二位");
    await waitFor(() => expect(remembered(S1)?.roleId).toBe(R2));
    view.unmount();
    rolesOf.a = [];
    render(tab(noteA));
    await screen.findByText("No AI can answer");
    await new Promise((done) => setTimeout(done, 60));
    expect(remembered(S1)?.roleId).toBe(R2);
  });
});

describe("a remembered AI that is in the list but cannot answer right now", () => {
  it.each([
    ["switched off", { reason: "disabled" }],
    ["its monthly limit reached", { runtimes: [{ kind: "api", available: false, unavailable_reason: "cap_reached" }, { kind: "mcp", available: false, unavailable_reason: "no_token" }] }],
    ["not allowed to write in this space", { reason: "agent_cannot_write" }],
  ])("%s: the first usable AI is shown meanwhile, the choice is kept, and it comes back when the AI can answer again", async (_why, off) => {
    const view = render(tab(noteA));
    await choose("第二位");
    await waitFor(() => expect(remembered(S1)?.roleId).toBe(R2));
    view.unmount();

    rolesOf.a = [FIRST, { ...SECOND, ...off }];
    const away = render(tab(noteA));
    await waitFor(async () => expect(await answererText()).toContain("小助手"));
    await new Promise((done) => setTimeout(done, 60));
    expect(remembered(S1)?.roleId).toBe(R2); // not rewritten
    fireEvent.change(screen.getByLabelText("Ask the AI"), { target: { value: "你好" } });
    fireEvent.click(screen.getByRole("button", { name: "Send question" }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0]).toMatchObject({ agent_actor_id: R1 }); // a request never goes out as an AI that cannot answer
    away.unmount();

    rolesOf.a = [FIRST, SECOND]; // it can answer again
    render(tab(noteA));
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
  });
});

describe("the way an AI runs is only ever the remembered AI's own", () => {
  const both = [{ kind: "api", available: true, unavailable_reason: null }, { kind: "mcp", available: true, unavailable_reason: null }];
  const ask = async () => {
    fireEvent.change(screen.getByLabelText("Ask the AI"), { target: { value: "你好" } });
    fireEvent.click(screen.getByRole("button", { name: "Send question" }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    return asked()[0];
  };

  it("while the remembered AI cannot answer, the first usable AI runs the way it itself runs by default, not the way chosen for the other", async () => {
    rolesOf.a = [role(R1, "小助手", { runtimes: both }), role(R2, "第二位", { runtimes: both })];
    const view = render(tab(noteA));
    await choose("第二位 · Your own AI"); // the second AI, run with the person's own AI (mcp)
    await waitFor(() => expect(remembered(S1)?.runtime).toBe("mcp"));
    view.unmount();

    rolesOf.a = [role(R1, "小助手", { runtimes: both }), role(R2, "第二位", { runtimes: both, reason: "disabled" })];
    render(tab(noteA));
    await waitFor(async () => expect(await answererText()).toContain("小助手"));
    expect(await ask()).toMatchObject({ agent_actor_id: R1, runtime: "api" }); // the first AI's default, never the other's "mcp"
    expect(remembered(S1)).toMatchObject({ roleId: R2, runtime: "mcp" }); // and the choice itself is untouched
  });

  it("a remembered way that cannot run now falls to a way that can, and the choice is not rewritten", async () => {
    rolesOf.a = [role(R1, "小助手", { runtimes: both }), role(R2, "第二位", { runtimes: both })];
    const view = render(tab(noteA));
    await choose("第二位 · Your own AI");
    await waitFor(() => expect(remembered(S1)?.runtime).toBe("mcp"));
    view.unmount();

    rolesOf.a = [role(R1, "小助手", { runtimes: both }), role(R2, "第二位", { runtimes: [both[0], { kind: "mcp", available: false, unavailable_reason: "no_token" }] })];
    render(tab(noteA));
    await waitFor(async () => expect(await answererText()).toContain("第二位"));
    expect(await ask()).toMatchObject({ agent_actor_id: R2, runtime: "api" });
    expect(remembered(S1)).toMatchObject({ roleId: R2, runtime: "mcp" });
  });
});

describe("each space is merged on its own", () => {
  it("a choice made here only changes this space's entry in the account's value, not what another device set elsewhere", async () => {
    const view = render(tab(noteA));
    await box();
    await waitFor(() => expect(answererPref.store.get().settled).toBe(true));
    server.set("aiAnswerer", { [S2]: { roleId: R2, at: Date.now() + 60_000 } }); // meanwhile another device chose in the other space
    await choose("第二位");
    await waitFor(() => expect(writes.length).toBeGreaterThan(0));
    const saved = server.get("aiAnswerer") as Record<string, { roleId: string | null }>;
    expect(saved[S1]?.roleId).toBe(R2);
    expect(saved[S2]?.roleId).toBe(R2);
    view.unmount();
  });
});

// An AI on the owner's own AI can be asked while no answering program is there: the question would only wait, so the
// box says why BEFORE it is sent.
describe("an AI that nothing answers for", () => {
  const own = (answering: boolean) => role(R1, "claude", { default_runtime: "mcp", runtimes: [{ kind: "mcp", available: true, unavailable_reason: null, answering }] });
  const why = /The program that answers for this AI has not connected lately/;

  it("says so above the box, where the AI is picked, and still lets the question be asked", async () => {
    rolesOf = { a: [own(false)] };
    render(tab(noteA));
    expect(await screen.findByText(why)).toBeInTheDocument();
    expect(await answererText()).toContain("claude");
    expect(asked()).toEqual([]);
  });

  it("says nothing when an answering program is there", async () => {
    rolesOf = { a: [own(true)] };
    render(tab(noteA));
    await box();
    expect(screen.queryByText(why)).toBeNull();
  });
});
