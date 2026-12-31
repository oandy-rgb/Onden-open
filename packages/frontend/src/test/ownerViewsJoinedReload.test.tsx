// A reload asked for while the owner's views are already being read joins that read, so its answer can be older than
// the change that asked. With the real useOwnerViews/reloadOwnerViews (only the server read is fake): a slow read (3 s)
// started after one change, a second change landing during it — the list must end on the newest.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/data")>();
  return { ...mod, reads: { ...mod.reads, views: { ...mod.reads.views, list: spies.list } } };
});

import { reloadOwnerViews, resetOwnerViews, useOwnerViews } from "../lib/ownerViews";

const owner = { kind: "tag", id: "t" } as const;
const stored = (name: string) => ({ id: "v1", tag_id: "t", name, layout: "canvas", sorts: [], filters: [], group_by: null, visible_fields: [], layout_config: {}, pin_order: 0 });

beforeEach(() => { vi.useFakeTimers(); resetOwnerViews(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); resetOwnerViews(); });

it("a reload asked for while a slower read is on the way is read again after it: the list ends on the newest", async () => {
  let server = "a";
  spies.list.mockImplementation(async () => {
    const seen = server; // what the database has when the read reaches it
    await new Promise((r) => setTimeout(r, 3000));
    return { views: [stored(seen)] };
  });
  const { result } = renderHook(() => useOwnerViews(owner));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); // the first read is on the way
  server = "ab";
  void reloadOwnerViews(owner);
  const shown: string[] = [];
  for (let t = 0; t < 12_000; t += 100) {
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const name = result.current.views[0]?.name;
    if (name && shown.at(-1) !== name) shown.push(name);
  }
  expect(shown.at(-1)).toBe("ab");
  expect(spies.list).toHaveBeenCalledTimes(2);
});

it("many requests during one read cost one more read, not one each", async () => {
  spies.list.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 1000)); return { views: [stored("")] }; });
  const first = reloadOwnerViews(owner);
  const joined = [reloadOwnerViews(owner), reloadOwnerViews(owner), reloadOwnerViews(owner)];
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await Promise.all([first, ...joined]);
  expect(spies.list).toHaveBeenCalledTimes(2);
});
