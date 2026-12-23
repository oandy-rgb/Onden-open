// A reload asked for while the owner's views are already being read joins that read, so its answer can be older than
// the save that asked. With the real useOwnerViews/reloadOwnerViews (only the server read and the view save are fake):
// a slow read (3 s) started after the first save, a second save landing during it — the box must end on the newest
// text, not on what that first read saw.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ update: vi.fn(), list: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/data")>();
  return {
    ...mod,
    reads: { ...mod.reads, views: { ...mod.reads.views, list: spies.list } },
    viewWriter: { ...mod.viewWriter, update: spies.update },
  };
});

import ViewBuilder from "../components/collections/ViewBuilder";
import { reloadOwnerViews, resetOwnerViews, useOwnerViews } from "../lib/ownerViews";

const owner = { kind: "tag", id: "t" } as const;
type Filters = Array<{ field: string; op: string; value: string }>;
const stored = (value: string) => ({
  id: "v1", tag_id: "t", name: "All", layout: "table", sorts: [], group_by: null, visible_fields: [], layout_config: {}, pin_order: 0,
  // jsonb gives the shortest key first
  filters: [{ op: "contains", field: "title", value }],
});

beforeEach(() => { vi.useFakeTimers(); resetOwnerViews(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); resetOwnerViews(); });

/** Like CollectionView: the view comes from useOwnerViews, and each accepted save asks reloadOwnerViews again. */
function Host() {
  const { views } = useOwnerViews(owner);
  const view = views[0];
  if (!view) return null;
  return <ViewBuilder owner={owner as never} view={view as never} fieldKeys={[]} onSaved={() => { void reloadOwnerViews(owner); }} />;
}

it("a reload asked for while a slower read is on the way is read again after it: the box ends on the newest saved text", async () => {
  let server = "";
  spies.list.mockImplementation(async () => {
    const seen = server; // what the database has when the read reaches it
    await new Promise((r) => setTimeout(r, 3000));
    return { views: [stored(seen)] };
  });
  spies.update.mockImplementation(async (_o: unknown, _id: string, changes: { filters?: Filters }) => {
    await new Promise((r) => setTimeout(r, 1000));
    server = changes.filters![0]!.value;
    return { status: "accepted" };
  });
  render(<Host />);
  await act(async () => { await vi.advanceTimersByTimeAsync(3500); }); // first list on screen
  const box = () => screen.getByPlaceholderText("value") as HTMLInputElement;

  fireEvent.change(box(), { target: { value: "a" } });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); // "a" saved; a reload (3 s) starts and sees "a"
  expect(server).toBe("a");
  fireEvent.change(box(), { target: { value: "ab" } });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); // "ab" saved while that read is on the way
  expect(server).toBe("ab");

  const shown: string[] = [];
  for (let t = 0; t < 12_000; t += 100) {
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    if (shown.at(-1) !== box().value) shown.push(box().value);
  }
  expect(box().value).toBe("ab");
  expect(shown).toEqual(["ab"]);
});

it("many requests during one read cost one more read, not one each", async () => {
  spies.list.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 1000)); return { views: [stored("")] }; });
  const first = reloadOwnerViews(owner);
  const joined = [reloadOwnerViews(owner), reloadOwnerViews(owner), reloadOwnerViews(owner)];
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await Promise.all([first, ...joined]);
  expect(spies.list).toHaveBeenCalledTimes(2);
});
