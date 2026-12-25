// @vitest-environment jsdom
// A phone's note page has no avatar, so the line above the note is what says its text has not reached the server. After
// a reload no draft remembers that; the queue does.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { resetAppState } from "../lib/appStore";

const writes = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getPendingWrites: vi.fn(async () => writes.list),
  getOldestPendingWriteAt: vi.fn(async () => "2026-11-12 08:00:00"),
  getStoredBody: vi.fn(async () => null),
}));
vi.mock("../lib/api", async (original) => ({
  ...await original<typeof import("../lib/api")>(),
  api: vi.fn(async (path: string) => (path.includes("versions") ? [] : { views: [] })),
  apiFetch: vi.fn(async () => Response.json({ attributes: [] })),
}));

import OverviewEditorHost from "../components/OverviewEditorHost";
import { refreshPendingCount } from "../lib/data/syncStatus";

Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const note = { id: "n1", title: "Trip plan", slug: "n1", markdown: "text", node_type: "content", source_type: "manual", parent_id: null } as ContentNode;
const row = (path: string) => ({ id: 1, method: "PATCH", path, body: "{}", idem_key: "k", attempts: 1 });

beforeEach(async () => { resetAppState({ data: { ...noWorkspaceData, nodes: [note] }, online: true }); writes.list = []; await refreshPendingCount(null); });
afterEach(async () => { cleanup(); writes.list = []; await refreshPendingCount(null); });

it("says the open note is waiting to sync while the queue holds its write, and stops once it is sent", async () => {
  writes.list = [row("/api/nodes/n1")];
  await refreshPendingCount("server");
  render(<OverviewEditorHost paneNode={note} onOpenWikilink={vi.fn()} onCreateFirst={vi.fn()} />);
  expect(await screen.findByText("Waiting to sync")).toBeTruthy();
  writes.list = [];
  await act(async () => { await refreshPendingCount(null); });
  expect(screen.queryByText("Waiting to sync")).toBeNull();
});

it("says nothing about another note's waiting write", async () => {
  writes.list = [row("/api/nodes/other")];
  await refreshPendingCount("server");
  render(<OverviewEditorHost paneNode={note} onOpenWikilink={vi.fn()} onCreateFirst={vi.fn()} />);
  await screen.findByDisplayValue("Trip plan");
  expect(screen.queryByText("Waiting to sync")).toBeNull();
});
