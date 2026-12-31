import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// What is typed in the AI box lives per note for the page's life (noteChatDraft): each test starts with none.
import { noteChatDraft } from "../components/infoAi/noteChatDraft";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ContentNode } from "../lib/api";

// Choosing what the AI reads (`@`, `+`) in the question box. On a phone both open the place picker as a bottom
// sheet (components/PlaceSheet); on a wide screen `@` stays a small list beside the box, so the hands stay on the
// keyboard. No real API is reached: `api` and EventSource are fakes.
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", () => ({ getPendingWrites: vi.fn(async () => []) }));
const { api, noWorkspaceData } = await import("../lib/api");
const { resetAppState } = await import("../lib/appStore");
const { setLocalePref } = await import("../lib/i18n");
const { drafts } = await import("../lib/data");
const { rememberPlace } = await import("../lib/recentPlaces");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { PREFS, removePref } = await import("../lib/prefs");
const { toggleNoteAi, setNoteAiHeight } = await import("../lib/notePhoneAi");
const { PhoneAiPanel } = await import("../components/infoAi");

const apiMock = vi.mocked(api);
const SPACES = [{ id: "sp", name: "Mine", kind: "personal", role: "owner", capabilities: {} }, { id: "team", name: "Team", kind: "shared", role: "viewer", capabilities: {} }];
const note: ContentNode = { id: "open", title: "今天", slug: "open", markdown: "", node_type: "content", source_type: "manual", updated_at: "2026-10-01T00:00:00Z", space_id: "sp" };
const ROLES = { roles: [{
  actor_id: "r1", handle: "ai", name: "小助手", default_runtime: "api", reason: null, model_name: "m",
  runtimes: [{ kind: "api", available: true, unavailable_reason: null }, { kind: "mcp", available: false, unavailable_reason: "no_token" }],
}] };
const turn = (extra: Record<string, unknown> = {}) => ({
  session_id: "s1", text: "有哪些相關的筆記？", status: "completed", fail_code: null, reply: "這是答案的第一句，後面還有很長的說明", runtime: "api",
  agent_name: "小助手", answerer_seen_at: null, created_at: "2026-10-31T10:00:00Z", scope: { notes: [], tags: [] },
  sources: [], suggestions: { pending: 0, accepted: 0, rejected: 0 }, pending: [], ...extra,
});

class FakeEventSource {
  static CLOSED = 2;
  readyState = 1;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  close() { this.readyState = 2; }
}

let roles: unknown = ROLES;
let spaces: unknown[] = SPACES;
let turns: unknown[] = [];
let asked: Array<Record<string, unknown>> = [];
function route() {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/ai/panel-chat/open/roles") return roles;
    if (path === "/api/spaces") return { spaces };
    if (path === "/api/ai/panel-chat/open" && !init?.method) return { turns };
    if (path === "/api/ai/panel-chat" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      asked.push(body);
      turns = [...turns, turn({ session_id: `q${asked.length}`, text: body.text, status: body.runtime === "api" ? "running" : "queued", reply: null, runtime: body.runtime })];
      return { session_id: `q${asked.length}`, created: true };
    }
    if (path.endsWith("/cancel")) { turns = turns.map((x) => ({ ...(x as object), status: "cancelled" })); return { session: { status: "cancelled" }, changed: true }; }
    throw new Error(`unexpected ${init?.method ?? "GET"} ${path}`);
  });
}

function setPhone(on: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: on && query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
const originalMatchMedia = window.matchMedia;

// A new visit: the store holds one note at a time, so naming another leaves nothing of this note's panel.
const newVisit = () => setNoteAiHeight("a-note-nobody-reads", "bar");
const at = (id: string, title: string, extra: Partial<ContentNode> = {}): ContentNode => ({ ...note, id, title, slug: id, ...extra });
const NODES = [note, at("plan", "專案計畫"), at("sub", "子筆記", { parent_id: "plan" }), at("theirs", "團隊週會", { space_id: "team" })];
const TAGS = [{ id: "t1", name: "專案", parent_id: null, function_ids: [], member_ids: [] }];
const seed = () => resetAppState({ data: { ...noWorkspaceData, nodes: NODES, tags: TAGS as never, actor_is_owner: false }, online: true });

beforeEach(() => {
  apiMock.mockReset();
  setLocalePref("en");
  // The places picked lately are kept per account: bound, and emptied, so one test's picks are not another's.
  bindAccountStorage("ai-scope-test", "");
  removePref(PREFS.recentPlaces);
  setPhone(true);
  roles = ROLES; spaces = SPACES; turns = []; asked = [];
  newVisit();
  vi.spyOn(drafts, "flush").mockResolvedValue(true);
  vi.stubGlobal("EventSource", FakeEventSource);
  seed();
  route();
});
afterEach(() => { cleanup(); newVisit(); noteChatDraft(note.id).write(""); vi.unstubAllGlobals(); vi.restoreAllMocks(); window.matchMedia = originalMatchMedia; resetAppState(); });



const box = () => screen.findByLabelText<HTMLTextAreaElement>("Ask the AI");
const type = async (value: string, inputType = "insertText") => {
  const field = await box();
  field.focus();
  fireEvent.input(field, { target: { value }, inputType });
};
const chips = () => screen.queryByRole("list", { name: "What the AI will read" });
const sheet = (name: string) => screen.findByRole("dialog", { name });
const rows = (dialog: HTMLElement) => within(dialog).getAllByRole("treeitem").map((row) => row.textContent);
const row = (dialog: HTMLElement, title: string) => within(dialog).getByRole("treeitem", { name: title });
async function command(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Sources and commands" }));
  fireEvent.click(within(await screen.findByRole("listbox", { name: "Sources and commands" })).getByRole("option", { name }));
}
async function open() {
  toggleNoteAi(note.id);
  render(<PhoneAiPanel node={note} onSelectNode={() => {}} />);
  const field = await box();
  await waitFor(() => expect(field).toBeEnabled());
  await screen.findByPlaceholderText(/小助手/);
  return field;
}

describe("phone: `@` and `+` open the place picker", () => {
  it("`@` opens the sheet with each space's tree and the tags, without the open note; picking makes a chip, drops the `@` and returns to the box", async () => {
    const field = await open();
    await type("比較一下 @");
    const dialog = await sheet("Notes and tags for the AI to read");
    expect(rows(dialog)).toEqual(expect.arrayContaining(["專案計畫", "團隊週會", "專案"]));
    expect(within(dialog).queryByRole("treeitem", { name: "今天" })).toBeNull(); // the open note
    expect(within(dialog).queryByRole("treeitem", { name: "子筆記" })).toBeNull(); // under a closed branch
    expect(within(dialog).getByRole("group", { name: "Team" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Show what is under “專案計畫”" }));
    fireEvent.click(row(dialog, "子筆記"));
    expect(screen.queryByRole("dialog", { name: "Notes and tags for the AI to read" })).toBeNull();
    expect(field).toHaveValue("比較一下");
    expect(within(chips()!).getByText("子筆記")).toBeInTheDocument();
    expect(field).toHaveFocus();
  });

  it("Back (or Cancel) leaves the text as it was typed, with the box focused, and the sheet stays away until another `@`", async () => {
    const field = await open();
    await type("看看 @");
    fireEvent.click(within(await sheet("Notes and tags for the AI to read")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Notes and tags for the AI to read" })).toBeNull();
    expect(field).toHaveValue("看看 @");
    expect(field).toHaveFocus();
    expect(chips()).toBeNull();
    await type("看看 ", "deleteContentBackward");
    expect(screen.queryByRole("dialog", { name: "Notes and tags for the AI to read" })).toBeNull();
  });

  it("a pasted `@` or one inside a word opens nothing", async () => {
    await open();
    await type("寄到 a@");
    await type("貼上 @", "insertFromPaste");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("`+` › Note lists notes only; searching finds one inside a closed branch, with its parent's name", async () => {
    const field = await open();
    await type("問題");
    await command("Note");
    const dialog = await sheet("Notes for the AI to read");
    expect(within(dialog).queryByRole("treeitem", { name: "專案" })).toBeNull();
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Search notes…" }), { target: { value: "子" } });
    const found = within(dialog).getByRole("option", { name: /子筆記/ });
    expect(found).toHaveTextContent("專案計畫");
    fireEvent.click(found);
    expect(field).toHaveValue("問題");
    expect(within(chips()!).getByText("子筆記")).toBeInTheDocument();
  });

  it("`+` › Tag lists tags; one already added is checked and cannot be added again", async () => {
    await open();
    await command("Tag");
    fireEvent.click(row(await sheet("Tags for the AI to read"), "專案"));
    expect(within(chips()!).getByText("#專案")).toBeInTheDocument();
    await command("Tag");
    // Picked once, it shows under "Recently used" too: checked there as well.
    const again = within(await sheet("Tags for the AI to read")).getAllByRole("treeitem", { name: "專案" });
    expect(again).toHaveLength(2);
    for (const each of again) {
      expect(each).toHaveAttribute("aria-checked", "true");
      expect(each).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(each);
    }
    expect(screen.getByRole("dialog", { name: "Tags for the AI to read" })).toBeInTheDocument();
  });

  it("with one space and something used lately, searching shows only what is found, and clearing it shows the tree once", async () => {
    spaces = [SPACES[0]];
    resetAppState({ data: { ...noWorkspaceData, nodes: NODES.filter((n) => n.space_id === "sp"), tags: TAGS as never }, online: true });
    rememberPlace("plan"); // picked earlier, here or under "Move to…": both share the list
    await open();
    await type("先 @");
    const dialog = await sheet("Notes and tags for the AI to read");
    const search = within(dialog).getByRole("combobox", { name: "Search notes and tags…" });
    fireEvent.change(search, { target: { value: "子" } });
    expect(within(dialog).queryByRole("treeitem", { name: "專案計畫" })).toBeNull();
    expect(within(dialog).getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("子筆記")]);
    fireEvent.change(search, { target: { value: "" } });
    const titles = within(dialog).getAllByRole("treeitem").map((r) => r.textContent).filter((t) => t?.includes("專案計畫"));
    expect(titles).toHaveLength(2); // once under "Recently used", once in the tree
  });

  it("`/note` typed as a command is taken out of the box once a note is picked", async () => {
    const field = await open();
    await type("問題 /note");
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(row(await sheet("Notes for the AI to read"), "專案計畫"));
    expect(field.value.trim()).toBe("問題");
  });
});

describe("wide screen: `@` stays a list beside the box", () => {
  beforeEach(() => setPhone(false));
  it("names each note's parent, goes past six, and the arrows choose", async () => {
    const many = Array.from({ length: 12 }, (_, i) => at(`n${i}`, `筆記 ${i}`, { parent_id: "plan" }));
    resetAppState({ data: { ...noWorkspaceData, nodes: [...NODES, ...many], tags: TAGS as never }, online: true });
    const field = await open();
    await type("看 @筆記");
    expect(screen.queryByRole("dialog")).toBeNull();
    const list = screen.getByRole("listbox", { name: "Notes and tags to add" });
    const options = within(list).getAllByRole("option");
    expect(options.length).toBeGreaterThan(12);
    expect(within(list).getByRole("button", { name: /子筆記/ })).toHaveTextContent("專案計畫");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(field).toHaveAttribute("aria-activedescendant", options[1]!.id);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field).toHaveValue("看");
    expect(chips()).not.toBeNull();
  });
});
