import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The editor says which version of the note's text a save started from (`based_on_version`, beside `base_markdown`;
// docs/architecture/proposals/eg-walker-step1-2026-12-13.md §4 batch 2): the server's edit log then records the save on exactly that
// version, also when two versions hold the same text. The version is what the server said the base text is — a read of the note
// (lib/data/bodyVersions.ts, storeOps.serverCopyOver) or the answer of the save before — and is sent only with exactly that text.
// It is an addition: what is sent, queued and merged is what it was.
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []),
  addPendingWrite: vi.fn(async () => null),
  upsertNode: vi.fn(async () => null),
  flushLocalDbSync: vi.fn(async () => {}),
}));

const { noWorkspaceData, api } = await import("../lib/api");
const { resetAppState } = await import("../lib/appStore");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { resetDraftForNode, saveDraft, typeIntoDraft, applyRemoteNode, __resetDraftStateForTests } = await import("../lib/data/draftActions");
const { serverCopyOver } = await import("../lib/data/storeOps");
const { rememberBodyVersion } = await import("../lib/data/bodyVersions");
const { clearModuleState } = await import("../lib/moduleState");

const base = { id: "a", title: "A", slug: "a", source_type: "manual" as const, node_type: "content" as const };
type Sent = { markdown?: string; base_markdown?: string; based_on_version?: string };
const sent: Sent[] = [];
/** The versions the fake server mints, one per accepted save, and the text each holds. */
let minted = 0;

function serverStoresWhatItGets(options: { merges?: string } = {}) {
  vi.mocked(api).mockImplementation(async (_path: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Sent;
    sent.push(body);
    return { ...base, markdown: options.merges ?? body.markdown ?? "", body_version: `s:srv:${++minted}:1` } as never;
  });
}
/** A note row as the server sends it on a read: the text and which version it is. */
const read = (markdown: string, version: string | null | undefined) => ({ ...base, markdown, ...(version === undefined ? {} : { body_version: version }) });
/** The editor opens the note as a read gave it. */
function open(markdown: string, version: string | null | undefined) {
  const row = read(markdown, version);
  serverCopyOver(row, undefined); // the one door a server row takes into the store
  resetAppState({ data: { ...noWorkspaceData, nodes: [row] }, selectedId: "a", online: true });
  resetDraftForNode(row);
}

beforeEach(() => {
  bindAccountStorage("unit-test-account", "");
  clearModuleState("all");
  __resetDraftStateForTests();
  sent.length = 0; minted = 0;
  serverStoresWhatItGets();
});
afterEach(() => { __resetDraftStateForTests(); resetAppState(); vi.mocked(api).mockReset(); });

describe("an editor save names the version it started from", () => {
  it("loaded text: the first save sends its version; the next sends the one the answer gave; each with its own text", async () => {
    open("hello", "s:srv:90:1");
    typeIntoDraft("a", { markdown: "hello world" });
    await saveDraft("a");
    expect(sent[0]).toMatchObject({ base_markdown: "hello", based_on_version: "s:srv:90:1" });

    typeIntoDraft("a", { markdown: "hello world!" });
    await saveDraft("a");
    expect(sent[1]).toMatchObject({ base_markdown: "hello world", based_on_version: "s:srv:1:1" });
    typeIntoDraft("a", { markdown: "hello world!!" });
    await saveDraft("a");
    expect(sent[2]).toMatchObject({ base_markdown: "hello world!", based_on_version: "s:srv:2:1" });
  });

  it("no version known (a text read before the server said, a note it said has none): nothing is sent, the save is as before", async () => {
    open("hello", undefined);
    typeIntoDraft("a", { markdown: "hello world" });
    await saveDraft("a");
    expect(sent[0]).toMatchObject({ base_markdown: "hello", markdown: "hello world" });
    expect("based_on_version" in sent[0]!).toBe(false);

    __resetDraftStateForTests();
    clearModuleState("all");
    open("shown merged", null);
    typeIntoDraft("a", { markdown: "shown merged, edited" });
    await saveDraft("a");
    expect("based_on_version" in sent[1]!).toBe(false);
  });

  it("a version belongs to its text: text typed over a row that was read before is never sent with that row's version", async () => {
    open("hello", "s:srv:90:1");
    // the editor's base is "hello"; the version the server told for another text is not lent to it
    rememberBodyVersion("a", "other text", "s:srv:91:1");
    typeIntoDraft("a", { markdown: "hello there" });
    await saveDraft("a");
    expect(sent[0]).toMatchObject({ base_markdown: "hello", based_on_version: "s:srv:90:1" });
    // the save's answer was for "hello there"; the draft moves on from it
    typeIntoDraft("a", { markdown: "hello there, friend" });
    await saveDraft("a");
    expect(sent[1]).toMatchObject({ base_markdown: "hello there", based_on_version: "s:srv:1:1" });
  });

  it("a change undone: the editor keeps the version it loaded, though a later read says the same text is a newer version", async () => {
    open("A", "s:srv:10:1");
    typeIntoDraft("a", { markdown: "AC" });
    // meanwhile another device made B and then A again; this device's read of the note now says "A" is version 12
    serverCopyOver(read("A", "s:srv:12:1"), undefined);
    await saveDraft("a");
    expect(sent[0]).toMatchObject({ base_markdown: "A", based_on_version: "s:srv:10:1" });
  });

  it("the server merged the save with newer text: the draft shows the merge, and its version is the one the answer gave", async () => {
    serverStoresWhatItGets({ merges: "hello world + theirs" });
    open("hello", "s:srv:90:1");
    typeIntoDraft("a", { markdown: "hello world" });
    await saveDraft("a");
    typeIntoDraft("a", { markdown: "hello world + theirs, and mine" });
    await saveDraft("a");
    // the base of the second save is the merged text the first answer carried, with that answer's version
    expect(sent[1]).toMatchObject({ base_markdown: "hello world + theirs", based_on_version: "s:srv:1:1" });
  });

  it("a newer read adopted into the draft brings its version along", async () => {
    open("hello", "s:srv:90:1");
    const newer = read("hello, and more", "s:srv:95:1");
    serverCopyOver(newer, undefined);
    applyRemoteNode(newer);
    typeIntoDraft("a", { markdown: "hello, and more!" });
    await saveDraft("a");
    expect(sent[0]).toMatchObject({ base_markdown: "hello, and more", based_on_version: "s:srv:95:1" });
  });
});
