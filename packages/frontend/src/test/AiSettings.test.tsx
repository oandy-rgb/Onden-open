// 設定 › AI: one row per AI whatever the counts, first use, a key that is tested before it is kept, an AI that
// lost its key, and above all: no flow ever turns a space's 「AI 可以讀」 switch on or puts an AI in a space; a new
// AI's row offers that step (「把 AI 加進空間」) and the owner picks the role.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn(), postRead: vi.fn() }));
vi.mock("../lib/moduleLibrary", async (original) => ({ ...await original<typeof import("../lib/moduleLibrary")>(), changeModuleImport: vi.fn(async () => ({ moduleTagId: null })) }));
vi.mock("../components/ConfirmDialog", () => ({ confirmDialog: vi.fn(async () => true) }));

import { api, ApiError, postRead } from "../lib/api";
import { confirmDialog } from "../components/ConfirmDialog";
import { changeModuleImport } from "../lib/moduleLibrary";
import { getAppState, resetAppState, setAppState } from "../lib/appStore";
import { resetSpacesForTest } from "../lib/spaces";
import AiSettings from "../settings/ai";
import { installFakeCloseWatcher, requestClose } from "./fakeCloseWatcher";
import type { SettingContext } from "../lib/settingsTypes";

const apiMock = vi.mocked(api);
const postReadMock = vi.mocked(postRead);
const confirmMock = vi.mocked(confirmDialog);
const ctx = { online: true, onClose: vi.fn(), onImportDone: vi.fn(), onConnect: vi.fn() } as unknown as SettingContext;

const OPEN = { id: "open", name: "Lab", kind: "shared", is_default: false, owner_actor_id: null, capabilities: { external_ai: true }, permission: "edit", can_manage: true };
const CLOSED = { id: "closed", name: "Diary", kind: "shared", is_default: false, owner_actor_id: null, capabilities: { external_ai: false }, permission: "edit", can_manage: true };
const SECRET = "sk-test-0123456789abcdef";

type Call = { method: string; path: string; body: Record<string, unknown> | undefined; idem?: string };
let calls: Call[];
let keys: Array<Record<string, unknown>>;
let roles: Array<Record<string, unknown>>;
let codes: Record<string, Array<Record<string, unknown>>>;
let testResult: "ok" | "rejected" | "unreachable";
// What the server does this time: refuse the runtime change, or answer a retry as `deduped` (it already did it).
let failRuntime = false;
let dedupe: Set<string> = new Set();

const key = (id: string, label = id) => ({ id, label, last4: "1234", created_at: "2026-11-01T00:00:00Z", revoked_at: null, base_url: "https://ai.example.com" });
const role = (id: string, over: Record<string, unknown> = {}) => ({
  actor_id: id, handle: id, name: id.toUpperCase(), enabled: true, default_runtime: "api",
  runtimes: [{ kind: "api", available: true, unavailable_reason: null, answering: true, answerer_seen_at: null }, { kind: "mcp", available: false, unavailable_reason: "no_token", answerer_seen_at: null }],
  review_rule_locked: true, direct_space_ids: [], spaces: { open: "view" },
  usage_this_month: { input_tokens: 0, output_tokens: 0, cost_estimate_micro_usd: null },
  api: { model: "m-1", model_retired: false, small_actions_only: false, web_search: false, credential_id: "k1", key_label: "k1", key_last4: "1234", cap: "unlimited", monthly_cap_tokens: null, used_this_month_tokens: 0 },
  ...over,
});

function serve() {
  // A POST that writes nothing (the test of a key) goes through postRead; the same handler answers it.
  postReadMock.mockImplementation((async (path: string, body: unknown) => apiMock(path, { method: "POST", body: JSON.stringify(body) })) as never);
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body, idem: (init?.headers as Record<string, string> | undefined)?.["Idempotency-Key"] });
    if (method !== "GET" && dedupe.has(`${method} ${path}`)) return { deduped: true };
    if (method === "GET" && path === "/api/spaces") return { spaces: [OPEN, CLOSED], is_owner: true };
    if (method === "GET" && path === "/api/ai/status") return { api_runtime_offered: true };
    if (method === "GET" && path === "/api/ai/credentials") return { credentials: keys };
    if (method === "GET" && path === "/api/ai/roles") return { roles };
    if (method === "GET" && /^\/api\/ai\/credentials\/[^/]+\/models$/.test(path)) return { models: [{ id: "m-1", display_name: "M one", lifecycle: "active", web_search: false }] };
    if (method === "GET" && /^\/api\/actors\/[^/]+\/tokens$/.test(path)) return codes[path.split("/")[3]!] ?? [];
    if (method === "GET" && /^\/api\/actors\/[^/]+\/stats$/.test(path)) return { days: 30, last_active: null, tool_calls: 0, tool_failures: 0, tool_time_ms: 0, by_tool: [], changes: [] };
    if (method === "GET" && path === "/api/agent-sessions/runners") return { runners: roles.map((r) => ({ actor_id: r.actor_id, handle: r.handle, enabled: true })) };
    if (method === "POST" && path.endsWith("/test")) {
      if (testResult === "rejected") throw new ApiError(422, JSON.stringify({ error: "credential_rejected" }));
      if (testResult === "unreachable") throw new ApiError(422, JSON.stringify({ error: "service_unreachable" }));
      return { ok: true, protocol: "v1_messages", models: [{ id: "m-1", display_name: "M one", lifecycle: "active", web_search: false }] };
    }
    if (method === "POST" && path === "/api/ai/roles") {
      const conn = body!.connection as { kind: string };
      const id = "ai";
      if (conn.kind === "api_new") keys = [...keys, key("k-new", "ai.example.com")];
      roles = [...roles, role(id, { ...(conn.kind === "mcp" ? { runtimes: [{ kind: "mcp", available: true, unavailable_reason: null, answering: false, answerer_seen_at: null }] } : {}), name: body!.name, handle: id, spaces: {}, api: conn.kind === "mcp" ? null : { ...(role(id).api as object), credential_id: conn.kind === "api_new" ? "k-new" : (conn as { credential_id?: string }).credential_id }, default_runtime: conn.kind === "mcp" ? "mcp" : "api" })];
      if (conn.kind === "mcp") codes[id] = [{ id: "t1", name: String(body!.name), access: "write", last_used_at: null, revoked_at: null }];
      return { actor_id: id, handle: id, credential_id: conn.kind === "api_new" ? "k-new" : null, token: conn.kind === "mcp" ? "onden_CODE_once" : null };
    }
    if (method === "POST" && path === "/api/ai/credentials") { keys = [...keys, key("k-saved", String(body!.label))]; return { credential: { id: "k-saved" } }; }
    if (method === "PUT" && /^\/api\/ai\/roles\/[^/]+\/runtime$/.test(path)) {
      if (failRuntime) throw new ApiError(409, JSON.stringify({ error: "model_unavailable" }));
      const id = path.split("/")[4]!;
      roles = roles.map((r) => r.actor_id === id ? { ...r, default_runtime: "api", api: { ...(r.api as object ?? role(id).api), credential_id: (body!.api as { credential_id: string }).credential_id } } : r);
      return { default_runtime: "api" };
    }
    if (method === "PATCH" && /^\/api\/ai\/roles\/[^/]+$/.test(path) && body && "external_service_name" in body) {
      const id = path.split("/")[4]!;
      roles = roles.map((r) => r.actor_id === id ? { ...r, external_service_name: body.external_service_name } : r);
      return { role: roles.find((r) => r.actor_id === id) };
    }
    if (method === "DELETE" && path.startsWith("/api/ai/credentials/")) {
      const id = path.split("/")[4]!;
      keys = keys.filter((k) => k.id !== id);
      roles = roles.map((r) => (r.api as { credential_id?: string } | null)?.credential_id === id ? { ...r, api: keys.length === 0 ? null : { ...(r.api as object), credential_id: null, key_label: null, key_last4: null } } : r);
      return { credential: { id } };
    }
    return { ok: true };
  });
}
// A POST that only asks (the test of a key) writes nothing.
const writes = () => calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/test"));
const spaceWrites = () => writes().filter((c) => c.path.startsWith("/api/spaces"));

async function openPage() {
  const user = userEvent.setup();
  render(<AiSettings ctx={ctx} />);
  await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
  return user;
}

beforeEach(() => {
  calls = []; keys = []; roles = []; codes = {}; testResult = "ok"; failRuntime = false; dedupe = new Set();
  confirmMock.mockClear(); confirmMock.mockResolvedValue(true);
  resetAppState(); resetSpacesForTest();
  setAppState((s) => ({ data: { ...s.data, actor_role: "admin", actor_is_owner: true, workspace: { ...s.data.workspace, modules: ["ai"] } } }));
  serve();
});
afterEach(cleanup);

async function fillKeyForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Service address"), "https://ai.example.com");
  await user.type(screen.getByLabelText("API key"), SECRET);
}

/** 「Add an AI」 → 「Add a new API key」: the key form, with "a new AI" picked. */
async function openNewKey(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Add an AI" }));
  await user.click(within(await screen.findByRole("dialog", { name: "Add an AI" })).getByRole("button", { name: "Add a new API key" }));
  return screen.getByRole("dialog", { name: "Add an AI" });
}

describe("設定 › AI: first use", () => {
  it("offers the two ways, and a key can be saved only after a passed test; the AI made is called AI and no space is touched", async () => {
    const user = await openPage();
    expect(screen.getByRole("button", { name: /With an API key/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Let your own AI connect in/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /With an API key/ }));
    await fillKeyForm(user);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText("It works. 1 model is available.")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Model"), "m-1");
    await user.selectOptions(screen.getByLabelText("Monthly limit"), "unlimited");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes().some((c) => c.path === "/api/ai/roles")).toBe(true));
    const made = writes().find((c) => c.path === "/api/ai/roles")!;
    expect(made.body).toMatchObject({ name: "AI", connection: { kind: "api_new", base_url: "https://ai.example.com", model: "m-1", cap: { kind: "unlimited" } } });
    expect(spaceWrites()).toEqual([]);            // no space's 「AI 可以讀」 is opened by this flow
    // One row for the AI, and its key listed under it.
    await waitFor(() => expect(rowOf("AI")).toBeDefined());
  });

  it("a key the service refuses says so in plain words, cannot be saved, and creates nothing", async () => {
    testResult = "rejected";
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: /With an API key/ }));
    await fillKeyForm(user);
    await user.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText("The service did not accept this key.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(writes()).toEqual([]);
    testResult = "unreachable";
    await user.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText(/could not be reached/)).toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it("a connection code makes the AI and shows the code once with the steps to connect", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: /Let your own AI connect in/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("onden_CODE_once")).toBeInTheDocument();
    expect(screen.getByText("Shown only this once. Copy it now.")).toBeInTheDocument();
    expect(writes().find((c) => c.path === "/api/ai/roles")!.body).toMatchObject({ name: "AI", connection: { kind: "mcp" } });
    expect(spaceWrites()).toEqual([]);
  });

  it("turns the AI feature on when it was off", async () => {
    setAppState((s) => ({ data: { ...s.data, workspace: { ...s.data.workspace, modules: [] } } }));
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: /Let your own AI connect in/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes().some((c) => c.path === "/api/ai/roles")).toBe(true));
    await waitFor(() => expect(changeModuleImport).toHaveBeenCalledWith("ai", true, true));
  });
});

const code = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id, access: "write", last_used_at: null, revoked_at: null, expires_at: null, ...over });
/** An AI on the owner's own AI: what the server says about it, `answering` = an answering program is there. */
const ownAi = (id: string, over: Record<string, unknown> = {}, answering = false, seen: string | null = null) => role(id, {
  default_runtime: "mcp", api: null, program_used_at: null,
  runtimes: [{ kind: "mcp", available: true, unavailable_reason: null, answering, answerer_seen_at: seen }], ...over,
});
const cards = () => [...document.querySelectorAll<HTMLElement>(".ai-row")];
const rowOf = (name: string) => cards().find((c) => c.querySelector("strong")!.textContent === name)!;
const line = (where: HTMLElement, ability: "tools" | "answering") => where.querySelector(`[data-ability="${ability}"]`)?.textContent ?? null;
const sentenceOf = (row: HTMLElement) => row.querySelector(".ai-row-text > span")!.textContent;
/** The buttons of a row other than the row itself. */
const steps = (row: HTMLElement) => within(row).queryAllByRole("button").filter((b) => !b.classList.contains("ai-row-main")).map((b) => b.textContent);
const openAi = async (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(rowOf(name).querySelector<HTMLElement>(".ai-row-main")!);
const openConnection = async (user: ReturnType<typeof userEvent.setup>, name: string) => { await openAi(user, name); await user.click(screen.getByRole("button", { name: "Connection" })); };
/** An element of the page by its class: the AI's page and its connection page are both `.ai-editor`. */
const page = () => document.querySelector<HTMLElement>(".ai-editor")!;

describe("設定 › AI: one row per AI", () => {
  const usable = () => ownAi("muse", { program_used_at: new Date().toISOString() }, true);

  // Owner 2026-12-29: 「我會不知道要按哪個按鈕」. One sentence, and at most the one step that fixes it.
  it.each([
    ["usable", usable(), [code("muse")], "Ready to use", []],
    ["no answering program", ownAi("muse"), [code("muse")], "Can't be asked inside Onden: no answering program has connected.", ["How to let it answer"]],
    ["no connection", ownAi("muse"), [], "It has no connection yet.", ["Make a connection code"]],
    ["in no space", ownAi("muse", { spaces: {} }, true), [code("muse")], "It isn't in any space, so it can't read any notes.", ["Add MUSE to a space"]],
    ["paused", ownAi("muse", { enabled: false, paused: true }, true), [code("muse")], "Paused", ["Resume"]],
    ["two codes", usable(), [code("laptop"), code("server")], "Ready to use", []],
  ] as const)("%s: one sentence and at most one button", async (_case, who, its, sentence, buttons) => {
    roles = [who]; codes = { muse: [...its] };
    await openPage();
    expect(cards()).toHaveLength(1);
    expect(sentenceOf(rowOf("MUSE"))).toBe(sentence);
    expect(steps(rowOf("MUSE"))).toEqual([...buttons]);
    // The @name is only on the name page.
    expect(rowOf("MUSE").textContent).not.toContain("@muse");
  });

  it("「Resume」 turns it on again", async () => {
    roles = [ownAi("muse", { enabled: false, paused: true }, true)]; codes = { muse: [code("muse")] };
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(writes().length).toBeGreaterThan(0));
    expect(writes()[0]!.path).toContain("muse");
  });

  it("the row opens the AI's page: the same sentence and step, the spaces, and name, connection and remove", async () => {
    roles = [ownAi("claude")]; codes = { claude: [code("claude")] };
    const user = await openPage();
    await openAi(user, "CLAUDE");
    expect(within(page()).getByRole("status")).toHaveTextContent("no answering program has connected");
    expect(within(page()).getByRole("region", { name: "Spaces of CLAUDE" })).toBeInTheDocument();
    for (const name of ["Name", "Connection", "Remove this AI", "How to let it answer"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    expect(page().textContent).not.toContain("@claude");
    await user.click(screen.getByRole("button", { name: "Name" }));
    expect(screen.getByDisplayValue("claude")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to CLAUDE" }));
    await user.click(screen.getByRole("button", { name: "Back to AI" }));
    expect(cards()).toHaveLength(1);
  });

  it("Back steps out one level at a time: connection → the AI's page → the list, then it is the dialog's to answer", async () => {
    installFakeCloseWatcher();
    try {
      roles = [ownAi("claude")]; codes = { claude: [code("claude")] };
      const user = await openPage();
      await openConnection(user, "CLAUDE");
      expect(screen.getByRole("button", { name: "Back to CLAUDE" })).toBeInTheDocument();
      expect(requestClose()).toBe(true);
      expect(screen.getByRole("button", { name: "Back to AI" })).toBeInTheDocument();
      expect(requestClose()).toBe(true);
      expect(cards()).toHaveLength(1);
      // Nothing of the AI pages is left to answer: the next Back reaches the settings dialog around them.
      expect(requestClose()).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });

  it("「How to let it answer」 opens the connection with the steps, and the other way is an API key", async () => {
    roles = [ownAi("claude")]; codes = { claude: [code("claude")] };
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "How to let it answer" }));
    const shown = screen.getByRole("group", { name: "How to let it answer" });
    expect(shown.textContent).toContain("Another Onden server");
    expect(shown.textContent).toContain("onden-ai-answerer.mjs run --server");
    expect(line(page(), "tools")).toMatch(/^Asking in CLAUDE’s own app: yes, not used yet/);
    await user.click(screen.getByRole("button", { name: "Use an API key instead" }));
    expect(await screen.findByRole("dialog", { name: "Change connection of CLAUDE" })).toBeInTheDocument();
  });

  it("an AI that was only named does not say its own app is paused; a paused one does", async () => {
    roles = [ownAi("muse", { enabled: false, paused: false }), ownAi("claude", { enabled: false, paused: true })];
    codes = { muse: [code("muse")], claude: [code("claude")] };
    const user = await openPage();
    await openConnection(user, "MUSE");
    expect(line(page(), "tools")).toBe("Asking in MUSE’s own app: yes, not used yet");
    await user.click(screen.getByRole("button", { name: "Back to MUSE" }));
    await user.click(screen.getByRole("button", { name: "Back to AI" }));
    await openConnection(user, "CLAUDE");
    expect(line(page(), "tools")).toBe("Asking in CLAUDE’s own app: paused");
  });

  it("API keys are listed on their own, each saying who uses it, only when there is one", async () => {
    keys = [key("k1")]; roles = [role("ai"), role("reader")];
    await openPage();
    expect(cards()).toHaveLength(2);
    expect(within(screen.getByRole("region", { name: "API keys" })).getByText("Used by AI, READER")).toBeInTheDocument();
    expect(sentenceOf(rowOf("AI"))).toBe("Ready to use");
  });

  it("several codes are listed on the connection page, each with its own disconnect, and disconnecting asks first", async () => {
    roles = [ownAi("claude")]; codes = { claude: [code("laptop", { last_used_at: "2026-11-01T00:00:00Z" }), code("server")] };
    const user = await openPage();
    await openConnection(user, "CLAUDE");
    const list = screen.getByRole("list", { name: "Connection codes of CLAUDE" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(list.textContent).toContain("Never used");
    await user.click(within(list).getByRole("button", { name: "Disconnect the connection code “server”" }));
    await waitFor(() => expect(writes().map((c) => c.path)).toEqual(["/api/actors/claude/tokens/server/revoke"]));
    expect(confirmMock).toHaveBeenCalledTimes(1);
  });

  it("two connections of one name say the day each was made, in the list and in the question", async () => {
    roles = [ownAi("claude")];
    codes = { claude: [code("one", { name: "My program", created_at: "2026-11-01T08:00:00Z" }), code("two", { name: "My program", created_at: "2026-11-20T08:00:00Z" }), code("server", { created_at: "2026-11-20T08:00:00Z" })] };
    const user = await openPage();
    await openConnection(user, "CLAUDE");
    const list = screen.getByRole("list", { name: "Connection codes of CLAUDE" });
    const buttons = within(list).getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(buttons[0]).toMatch(/“My program \(added .+\)”/);
    expect(buttons[1]).toMatch(/“My program \(added .+\)”/);
    expect(buttons[0]).not.toBe(buttons[1]);
    expect(buttons[0]).toContain("2026"); // the year, so two Novembers are not one
    expect(buttons[2]).toBe("Disconnect the connection code “server”");
    await user.click(within(list).getAllByRole("button")[1]!);
    await waitFor(() => expect(confirmMock).toHaveBeenCalledWith(expect.stringMatching(/My program \(added /), expect.anything()));
    await waitFor(() => expect(writes().map((c) => c.path)).toEqual(["/api/actors/claude/tokens/two/revoke"]));
  });

  it("a revoked or expired code is not a code: one step makes a new one, without changing what the AI runs on", async () => {
    roles = [ownAi("claude", { program_used_at: "2026-11-01T00:00:00Z", runtimes: [{ kind: "mcp", available: false, unavailable_reason: "no_token", answering: false, answerer_seen_at: null }] })];
    codes = { claude: [code("gone", { revoked_at: "2026-11-02T00:00:00Z" }), code("old", { expires_at: "2026-11-02T00:00:00Z" })] };
    const user = await openPage();
    expect(steps(rowOf("CLAUDE"))).toEqual(["Make a connection code"]);
    await openConnection(user, "CLAUDE");
    expect(line(page(), "tools")).toMatch(/not yet, it needs a new connection code\. Last used /);
    expect(line(page(), "answering")).toBe("Asking inside Onden: not yet");
    expect(screen.queryByRole("button", { name: /Disconnect/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Connect a program" }));
    await waitFor(() => expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual(["POST /api/actors/claude/tokens"]));
  });

  it("「Connect another program」 makes another code with no wider access than the ones there, even for an AI that runs on a key", async () => {
    keys = [key("k1")]; roles = [role("ai")]; codes = { ai: [code("t1", { access: "read" })] };
    const user = await openPage();
    await openConnection(user, "AI");
    expect(line(page(), "tools")).toBe("Asking in AI’s own app: yes, not used yet");
    expect(line(page(), "answering")).toBe("Asking inside Onden: yes, with the key “k1”");
    await user.click(screen.getByRole("button", { name: "Connect another program" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "POST", path: "/api/actors/ai/tokens", body: { access: "read" } });
  });

  it("removing the last key leaves the AI's row and no key list", async () => {
    keys = [key("k1")]; roles = [role("ai")];
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Delete the key “k1”" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "API keys" })).toBeNull());
    expect(cards()).toHaveLength(1);
  });
});

describe("設定 › AI: an AI that lost its connection", () => {
  it("shows it stopped with the reason and Change connection; choosing another key brings it back, and no space switch is touched", async () => {
    keys = [key("k1"), key("k2")]; roles = [role("ai"), role("reader", { api: { ...(role("x").api as object), credential_id: "k2", key_label: "k2" } })];
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Delete the key “k1”" }));
    await waitFor(() => expect(screen.getByText("The key it used was deleted.")).toBeInTheDocument());
    const stopped = document.querySelector<HTMLElement>('[data-ai-state="off"]')!;
    await user.click(within(stopped).getByRole("button", { name: "Change connection" }));
    const dialog = await screen.findByRole("dialog", { name: "Change connection of AI" });
    await user.selectOptions(within(dialog).getByLabelText("API key"), "k2");
    await user.selectOptions(within(dialog).getByLabelText("Model"), "m-1");
    await user.selectOptions(within(dialog).getByLabelText("Monthly limit"), "unlimited");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByText("The key it used was deleted.")).toBeNull());
    expect(writes().find((c) => c.method === "PUT")!.body).toMatchObject({ default_runtime: "api", api: { credential_id: "k2", model: "m-1" } });
    expect(spaceWrites()).toEqual([]);
  });
});

describe("設定 › AI: a space that does not let AI read", () => {
  it("a new AI on a saved key leaves it closed, and the AI is not in it", async () => {
    keys = [key("k1")]; roles = [role("ai")];
    const user = await openPage();
    // New AI on the saved key.
    await user.click(screen.getByRole("button", { name: "Add an AI" }));
    const dialog = await screen.findByRole("dialog", { name: "Add an AI" });
    await user.type(within(dialog).getByLabelText("What should this AI be called?"), "Reader");
    await user.selectOptions(within(dialog).getByLabelText("API key"), "k1");
    await waitFor(() => expect(within(dialog).getByLabelText("Model")).not.toBeDisabled());
    await user.selectOptions(within(dialog).getByLabelText("Model"), "m-1");
    await user.selectOptions(within(dialog).getByLabelText("Monthly limit"), "unlimited");
    await user.click(within(dialog).getByRole("button", { name: "Add AI" }));
    await waitFor(() => expect(writes().some((c) => c.path === "/api/ai/roles")).toBe(true));
    expect(spaceWrites()).toEqual([]);
    expect(writes().find((c) => c.path === "/api/ai/roles")!.body).toMatchObject({ name: "Reader", connection: { kind: "api", credential_id: "k1" } });
  });

  it("on the AI's page the closed space's row is turned off, says so, and the button asks before it opens the switch", async () => {
    keys = [key("k1")]; roles = [role("ai")];
    const user = await openPage();
    await openAi(user, "AI");
    const dialog = page();
    const rows = within(dialog).getAllByRole("listitem").filter((li) => li.classList.contains("standing-cell"));
    const closed = rows.find((li) => li.dataset.aiRead === "off")!;
    const open = rows.find((li) => li.dataset.aiRead === "on")!;
    expect(within(closed).getByText("This space doesn't let AI read.")).toBeInTheDocument();
    expect(within(closed).getByRole("button", { name: /AI in Diary/ })).toBeDisabled();
    expect(within(open).getByRole("button", { name: /AI in Lab: View only/ })).not.toBeDisabled();
    // Said no: nothing is written.
    confirmMock.mockResolvedValueOnce(false);
    await user.click(within(closed).getByRole("button", { name: "Let AI read here" }));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(spaceWrites()).toEqual([]);
    // Said yes: only that one space's switch.
    await user.click(within(closed).getByRole("button", { name: "Let AI read here" }));
    await waitFor(() => expect(spaceWrites()).toHaveLength(1));
    expect(spaceWrites()[0]).toMatchObject({ method: "PATCH", path: "/api/spaces/closed", body: { capabilities: { external_ai: true } } });
  });

  it("a connection saved without an AI changes no space either", async () => {
    keys = [key("k1")]; roles = [role("ai")];
    const user = await openPage();
    const dialog = await openNewKey(user);
    await user.type(within(dialog).getByLabelText("Service address"), "https://two.example.com");
    await user.type(within(dialog).getByLabelText("API key"), SECRET);
    await user.click(within(dialog).getByRole("button", { name: "Test" }));
    await within(dialog).findByText("It works. 1 model is available.");
    await user.click(within(dialog).getByLabelText("Nobody yet. Only keep the key."));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes().some((c) => c.path === "/api/ai/credentials")).toBe(true));
    expect(spaceWrites()).toEqual([]);
  });
});

describe("設定 › AI: a new AI is in no space until the owner adds it", () => {
  const notInAnySpace = /isn't in any space, so/;

  it("first use: the AI made is in no space, and its row says so and offers 「把 AI 加進空間」", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: /Let your own AI connect in/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes().some((c) => c.path === "/api/ai/roles")).toBe(true));
    expect(spaceWrites()).toEqual([]);
    expect(await screen.findByText(notInAnySpace)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add AI to a space" })).toBeInTheDocument();
  });

  it("「把 AI 加進空間」 opens its page at the spaces; the owner picks 可編輯 in one space and only that is written", async () => {
    keys = [key("k1")];
    roles = [role("ai", { spaces: {}, runtimes: [{ kind: "api", available: false, unavailable_reason: "external_ai_off", answerer_seen_at: null }, { kind: "mcp", available: false, unavailable_reason: "no_token", answerer_seen_at: null }] })];
    const user = await openPage();
    expect(screen.getByText(notInAnySpace)).toBeInTheDocument();
    // The next step replaces the API's own "needs a space" sentence; it is not said twice.
    expect(screen.queryByText("Give it “Can edit” in a space that lets AI read, so it can suggest changes there.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add AI to a space" }));
    const dialog = page();
    const open = within(dialog).getAllByRole("listitem").find((li) => li.dataset.aiRead === "on")!;
    fireEvent.click(within(open).getByRole("button", { name: "AI in Lab: Not in" }));
    const entry = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) => /^Suggests/.test(el.textContent ?? ""))!;
    fireEvent.click(entry);
    await waitFor(() => expect(spaceWrites()).toHaveLength(1));
    expect(spaceWrites()[0]).toMatchObject({ method: "PUT", path: "/api/spaces/open/members/ai", body: { permission: "edit" } });
  });

  it("an AI that is in a space shows no such step", async () => {
    keys = [key("k1")]; roles = [role("ai")];
    await openPage();
    expect(screen.queryByText(notInAnySpace)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add AI to a space" })).toBeNull();
  });
});

describe("設定 › AI: owner only", () => {
  it("a member sees a sentence, not the page, and nothing is read", async () => {
    setAppState((s) => ({ data: { ...s.data, actor_role: "editor", actor_is_owner: false } }));
    render(<AiSettings ctx={ctx} />);
    expect(screen.getByText("Only the owner can set up AI.")).toBeInTheDocument();
    expect(calls.filter((c) => c.path.startsWith("/api/ai"))).toEqual([]);
  });
});

describe("設定 › AI: a retry never pretends", () => {
  async function toSaveWithExistingAi(user: ReturnType<typeof userEvent.setup>) {
    const dialog = await openNewKey(user);
    await user.type(within(dialog).getByLabelText("Service address"), "https://two.example.com");
    await user.type(within(dialog).getByLabelText("API key", { exact: true }), SECRET);
    await user.click(within(dialog).getByRole("button", { name: "Test" }));
    await within(dialog).findByText("It works. 1 model is available.");
    await user.click(within(dialog).getByLabelText("An AI you already have"));
    await user.selectOptions(within(dialog).getByLabelText("Model"), "m-1");
    await user.selectOptions(within(dialog).getByLabelText("Monthly limit"), "unlimited");
    return dialog;
  }

  it("the key is saved, the AI could not take it: another try saves no second key, and a new AI uses the key that was saved, with a key of its own", async () => {
    keys = [key("k1")]; roles = [role("ai")];
    const user = await openPage();
    const dialog = await toSaveWithExistingAi(user);
    failRuntime = true;
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes().filter((c) => c.method === "PUT")).toHaveLength(1));
    // Retry: still the same key, the change is asked again, nothing is saved twice.
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes().filter((c) => c.method === "PUT")).toHaveLength(2));
    expect(writes().filter((c) => c.path === "/api/ai/credentials")).toHaveLength(1);
    // Now a new AI instead: it runs on the key that was saved (no second key), under its own idempotency key.
    await user.click(within(dialog).getByLabelText("A new AI"));
    await user.type(within(dialog).getByLabelText("What should this AI be called?"), "Reader");
    failRuntime = false;
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes().some((c) => c.path === "/api/ai/roles")).toBe(true));
    const created = writes().find((c) => c.path === "/api/ai/roles")!;
    expect(created.body).toMatchObject({ name: "Reader", connection: { kind: "api", credential_id: "k-saved" } });
    expect(created.idem).toBeTruthy();
    expect(created.idem).not.toBe(writes().find((c) => c.path === "/api/ai/credentials")!.idem);
    expect(writes().filter((c) => c.path === "/api/ai/credentials")).toHaveLength(1);
  });

  it("a replayed key save (answered deduped, no key id) finds the key that was kept instead of failing", async () => {
    keys = [key("k1")]; roles = [role("ai")];
    dedupe = new Set(["POST /api/ai/credentials"]);
    const user = await openPage();
    const dialog = await toSaveWithExistingAi(user);
    // The replay saved it earlier: it is in the list under its name.
    keys = [...keys, key("k-earlier", "two.example.com")];
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes().some((c) => c.method === "PUT")).toBe(true));
    expect(writes().find((c) => c.method === "PUT")!.body).toMatchObject({ api: { credential_id: "k-earlier" } });
  });

  it("a connection code whose reply was lost is not shown as made: it says so", async () => {
    dedupe = new Set(["POST /api/ai/roles"]);
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: /Let your own AI connect in/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes().some((c) => c.path === "/api/ai/roles")).toBe(true));
    await waitFor(() => expect(getAppState().toasts.map((x) => x.message).join(" ")).toMatch(/reply was lost/));
    expect(screen.queryByText(/onden_CODE/)).toBeNull();
  });
});

describe("設定 › AI: who answers, in one line (informational only)", () => {
  const viaCode = (over: Record<string, unknown>) => {
    codes = { ai: [{ id: "t1", name: "AI", access: "write", last_used_at: null, revoked_at: null }] };
    roles = [role("ai", { default_runtime: "mcp", api: null, ...over })];
  };

  it("a watched answerer names the computer and the tool; an outside one names its service; none says nothing", async () => {
    viaCode({ answerer: { mode: "managed", tool: "Tool X", host: "laptop" } });
    await openAi(await openPage(), "AI");
    expect(screen.getByText("Watched: it can only use Onden's tools (laptop, Tool X)")).toBeInTheDocument();
    cleanup();
    viaCode({ answerer: { mode: "external", service_name: "Muse" } });
    await openAi(await openPage(), "AI");
    expect(screen.getByText("External AI: Onden can't control what else it can do, and questions and the notes they involve are sent to Muse")).toBeInTheDocument();
    cleanup();
    viaCode({ answerer: { mode: "external", service_name: null } });
    await openAi(await openPage(), "AI");
    expect(screen.getByText(/are sent to that service$/)).toBeInTheDocument();
    cleanup();
    viaCode({ answerer: null });
    await openAi(await openPage(), "AI");
    expect(document.querySelector("[data-answerer]")).toBeNull();
  });

  it("the owner names the outside service on the connection page; empty goes back to the reported name", async () => {
    viaCode({ answerer: { mode: "external", service_name: "Muse" }, external_service_name: null });
    const user = await openPage();
    await openConnection(user, "AI");
    const field = await screen.findByLabelText("Name of the outside AI service");
    await user.type(field, "My helper");
    await user.click(screen.getByRole("button", { name: "Save service name" }));
    await waitFor(() => expect(writes()).toContainEqual(expect.objectContaining({ method: "PATCH", path: "/api/ai/roles/ai", body: { external_service_name: "My helper" } })));
    await waitFor(() => expect(screen.getByLabelText("Name of the outside AI service")).toHaveValue("My helper"));
    await user.clear(screen.getByLabelText("Name of the outside AI service"));
    await user.click(screen.getByRole("button", { name: "Save service name" }));
    await waitFor(() => expect(writes()).toContainEqual(expect.objectContaining({ method: "PATCH", path: "/api/ai/roles/ai", body: { external_service_name: null } })));
  });

  it("an AI on an API key has no service-name field", async () => {
    keys = [key("k1")]; roles = [role("ai")];
    const user = await openPage();
    await openConnection(user, "AI");
    await screen.findByText("Connection of AI");
    expect(screen.queryByLabelText("Name of the outside AI service")).toBeNull();
  });
});

describe("設定 › AI: a standing that is stored in a closed space", () => {
  it("is shown as stored, said to have no effect now, and opening the switch asks first", async () => {
    keys = [key("k1")]; roles = [role("ai", { spaces: { open: "view", closed: "edit" } })];
    const user = await openPage();
    await openAi(user, "AI");
    const dialog = page();
    const closed = within(dialog).getAllByRole("listitem").find((li) => li.dataset.aiRead === "off")!;
    expect(within(closed).getByRole("button", { name: /AI in Diary: Suggests/ })).toBeDisabled();
    expect(within(closed).getByText(/has no effect now/)).toBeInTheDocument();
    confirmMock.mockResolvedValueOnce(false);
    await user.click(within(closed).getByRole("button", { name: "Let AI read here" }));
    expect(spaceWrites()).toEqual([]);
  });
});
