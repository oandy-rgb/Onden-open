// A person who may only read a note now: the draft the server refused is let go once recovery holds its words, so the
// page shows the stored note again, whichever of the refusal and the lost permission arrives first. Words recovery does
// not hold stay on screen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recovery = vi.hoisted(() => ({ holds: false }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []), addPendingWrite: vi.fn(async () => null), upsertNode: vi.fn(async () => null),
  storeRejectedWrite: vi.fn(async (request: object, rejection: string) => ({ ...request, id: 1, attempts: 0, rejection })),
}));
vi.mock("../lib/data/writeRecovery", async (original) => ({
  ...await original<typeof import("../lib/data/writeRecovery")>(),
  recoveryHolding: () => recovery.holds ? { id: "held" } : null,
}));

const { noWorkspaceData, api, ApiError } = await import("../lib/api");
const { resetAppState, getAppState, setData } = await import("../lib/appStore");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { publishSpaces, forgetSpaces } = await import("../lib/spacesState");
await import("../lib/capabilities");
const { resetDraftForNode, typeIntoDraft, saveDraft, readOverviewDraft, __resetDraftStateForTests } = await import("../lib/data/draftActions");

const note = { id: "a", title: "A", slug: "a", markdown: "stored", source_type: "manual" as const, node_type: "content" as const, space_id: "s" };
const may = (permission: "view" | "edit") => publishSpaces([{ id: "s", name: "S", kind: "shared", is_default: false,
  owner_actor_id: null, capabilities: {}, permission, can_manage: false }], { fromServer: true });

async function refusedDraft() {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, "forbidden"));
  typeIntoDraft("a", { markdown: "stored UNSENT" });
  await saveDraft("a");
  expect(getAppState().saveStatus).toBe("rejected");
}

beforeEach(() => {
  forgetSpaces();
  recovery.holds = false;
  vi.mocked(api).mockReset();
  bindAccountStorage("unit-test-account", "");
  __resetDraftStateForTests();
  resetAppState({ data: { ...noWorkspaceData, nodes: [note] }, selectedId: "a", online: true });
  resetDraftForNode(note);
});
afterEach(() => { __resetDraftStateForTests(); resetAppState(); });

const theirs = () => setData((data) => ({ ...data, nodes: data.nodes.map((n) => ({ ...n, markdown: "stored, theirs" })) }));
const shown = () => readOverviewDraft("a")?.markdown;

describe("a refused draft of a person who may only read now", () => {
  it("is let go when the permission is lost after the refusal", async () => {
    recovery.holds = true;
    may("edit");
    await refusedDraft();
    theirs();
    expect(shown()).toBe("stored UNSENT");
    may("view");
    expect(shown()).toBe("stored, theirs");
    expect(getAppState().saveStatus).toBe("saved");
  });

  it("is let go when the permission was already lost as the refusal arrived", async () => {
    recovery.holds = true;
    may("view");
    vi.mocked(api).mockRejectedValueOnce(new ApiError(403, "forbidden"));
    typeIntoDraft("a", { markdown: "stored UNSENT" });
    await saveDraft("a");
    await vi.waitFor(() => expect(shown()).toBe("stored"));
    expect(getAppState().saveStatus).toBe("saved");
  });

  it("stays for a person who may still write", async () => {
    recovery.holds = true;
    may("edit");
    await refusedDraft();
    theirs();
    expect(shown()).toBe("stored UNSENT");
  });

  it("stays on screen when recovery does not hold the words", async () => {
    may("edit");
    await refusedDraft();
    may("view");
    expect(shown()).toBe("stored UNSENT");
  });
});
