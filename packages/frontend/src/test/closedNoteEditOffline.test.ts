// Offline, the code that loads on use may not be on this device. An edit of a note no editor shows (a to-do ticked on the
// journal page) must not need any: it goes to the writer, which keeps it, and is not dropped without a word.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../lib/data/draftRewrite", () => { throw new TypeError("Failed to fetch dynamically imported module"); });
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []), addPendingWrite: vi.fn(async () => null), keepSentText: vi.fn(async () => {}),
  upsertNode: vi.fn(async () => null), flushLocalDbSync: vi.fn(async () => {}),
}));

const { noWorkspaceData, api } = await import("../lib/api");
const { resetAppState } = await import("../lib/appStore");
const { addPendingWrite } = await import("../lib/localDb");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { drafts } = await import("../lib/data");
const { __resetDraftStateForTests } = await import("../lib/data/draftActions");

const row = (markdown: string) => ({ id: "journal", title: "J", slug: "journal", markdown, source_type: "manual" as const, node_type: "content" as const });

beforeEach(() => {
  bindAccountStorage("unit-test-account", "");
  resetAppState({ data: { ...noWorkspaceData, nodes: [row("- [ ] milk\n")] }, selectedId: null, online: true });
});
afterEach(() => { __resetDraftStateForTests(); resetAppState(); vi.mocked(api).mockReset(); vi.mocked(addPendingWrite).mockClear(); });

it("a to-do ticked in a note no editor shows reaches the writer though nothing more can be loaded", async () => {
  const sent: string[] = [];
  vi.mocked(api).mockImplementation(async (_path: string, init?: RequestInit) => {
    const { markdown } = JSON.parse(String(init?.body)) as { markdown: string };
    sent.push(markdown);
    return row(markdown) as never;
  });
  await expect(drafts.editText("journal", (body) => body.replace("[ ]", "[x]"))).resolves.toBe("applied");
  expect(sent).toEqual(["- [x] milk\n"]);
});

it("offline, it waits on the device to be sent", async () => {
  resetAppState({ data: { ...noWorkspaceData, nodes: [row("- [ ] milk\n")] }, selectedId: null, online: false });
  vi.mocked(api).mockRejectedValue(new TypeError("Failed to fetch"));
  await expect(drafts.editText("journal", (body) => body.replace("[ ]", "[x]"))).resolves.toBe("applied");
  expect(JSON.stringify(vi.mocked(addPendingWrite).mock.calls)).toContain("- [x] milk");
});
