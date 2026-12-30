// A space's own page (modules/spacepage) and the diary a shared space keeps (dayNotes.openDay with a space).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const submitted = vi.hoisted(() => vi.fn());
vi.mock("../lib/data/writeQueue", async (original) => ({
  ...await original<typeof import("../lib/data/writeQueue")>(),
  submitWrite: async (r: { method: string; path: string; body: string | null }) => {
    submitted(r.method, r.path, r.body);
    return { status: "queued" };
  },
}));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  upsertNode: async () => {}, removeNode: async () => {}, upsertAttribute: async () => {},
}));
const MINE = "11111111-1111-4111-8111-111111111111";
const SHARED = "22222222-2222-4222-8222-222222222222";
vi.mock("../lib/spacesState", async (original) => ({
  ...await original<typeof import("../lib/spacesState")>(),
  personalSpaceId: () => MINE,
}));

import { noWorkspaceData, type ContentNode } from "../lib/api";
import { getAppState, resetAppState, setData } from "../lib/appStore";
import { spaceDiaryId } from "../lib/dayNode";
import { makeDayNotes } from "../lib/data/dayNotes";
import type { DataCtx } from "../lib/data/types";
import { spacePageLists } from "../lib/spaces";
import { spaceDiaries } from "../modules/daily/spaceDiaries";
import "../modules";

const note = (id: string, extra: Partial<ContentNode> = {}): ContentNode =>
  ({ id, title: id, slug: id, markdown: "", source_type: "manual", node_type: "content", space_id: SHARED, ...extra });

const ctx = (): DataCtx => ({
  get data() { return getAppState().data; },
  setData: (next) => setData(typeof next === "function" ? next(getAppState().data) : next),
  online: false,
  addToast: () => {},
  scheduleUserFolderSync: () => {},
  refresh: async () => {},
});
const posted = () => submitted.mock.calls.filter(([method, path]) => method === "POST" && path === "/api/nodes")
  .map(([, , body]) => JSON.parse(body as string) as { id: string; title: string; space_id?: string });

beforeEach(() => {
  submitted.mockClear();
  setData({ ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "w", modules: ["daily"] } });
});
afterEach(() => { resetAppState(); });

describe("a shared space's diary", () => {
  it("is started in that space under the id every device derives, and found again", async () => {
    const days = makeDayNotes(ctx());
    const first = await days.openDay("2026-01-02", { space: SHARED });
    expect(first).toMatchObject({ created: true });
    expect(posted()).toEqual([expect.objectContaining({ id: spaceDiaryId(SHARED, "2026-01-02"), title: "2026-01-02", space_id: SHARED })]);
    const again = await days.openDay("2026-01-02", { space: SHARED });
    expect(again).toMatchObject({ created: false, node: { id: first!.node.id } });
    expect(posted()).toHaveLength(1);
  });

  it("is not a note someone only dated in the space", async () => {
    setData({ ...getAppState().data, nodes: [note("dated", { title: "2026-01-02" })] });
    const opened = await makeDayNotes(ctx()).openDay("2026-01-02", { space: SHARED });
    expect(opened).toMatchObject({ created: true, node: { id: spaceDiaryId(SHARED, "2026-01-02") } });
  });

  it("lists by date, each space its own", () => {
    const nodes = [
      note(spaceDiaryId(SHARED, "2026-01-02"), { title: "2026-01-02" }),
      note(spaceDiaryId(SHARED, "2026-01-03"), { title: "2026-01-03" }),
      note("dated", { title: "2026-01-04" }),
      note("mine", { title: "2026-01-05", space_id: MINE }),
    ];
    expect(spaceDiaries(nodes, SHARED, MINE).map(([date]) => date)).toEqual(["2026-01-03", "2026-01-02"]);
    expect(spaceDiaries(nodes, MINE, MINE).map(([date]) => date)).toEqual(["2026-01-05"]);
  });
});

describe("what a space's page lists", () => {
  const mine = { kind: "personal" as const, capabilities: {} };
  const shared = { kind: "shared" as const, capabilities: {} };
  it("lists every feature on the person's own space, and only those made for sharing on a shared one", () => {
    expect(spacePageLists(mine, { id: "rss" })).toBe(true);
    expect(spacePageLists(shared, { id: "rss" })).toBe(false);
    expect(spacePageLists(shared, { id: "tasks", inShared: true })).toBe(true);
  });
  it("follows what was chosen for the space", () => {
    expect(spacePageLists({ ...mine, capabilities: { "page:rss": false } }, { id: "rss" })).toBe(false);
    expect(spacePageLists({ ...shared, capabilities: { "page:rss": true } }, { id: "rss" })).toBe(true);
  });
});
