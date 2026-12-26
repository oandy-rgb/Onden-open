// A settings panel says "saved on this device" for a save the queue took. Once the server has the write it
// stops saying it: the autosave only knows how its own save ended, the queue knows what still waits.
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ viewUpdate: vi.fn(), schemaUpdate: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/data")>();
  return {
    ...mod,
    viewWriter: { ...mod.viewWriter, update: spies.viewUpdate },
    tagSchemaWriter: { ...mod.tagSchemaWriter, update: spies.schemaUpdate },
  };
});

import ViewBuilder from "../components/collections/ViewBuilder";
import { useSchemaDraft } from "../components/tagPage/structure/useSchemaDraft";
import { noteUnconfirmed, settleUnconfirmed } from "../lib/data/syncStatus";
import type { Tag } from "../lib/api";

const LINE = "Saved on this device — it will sync when the server is reachable.";
/** The writer's answer when the queue keeps the write: it is listed as waiting until the server answers. */
const queues = (idemKey: string, path: string) => async () => {
  noteUnconfirmed({ idemKey, method: "PATCH", path, body: "{}" });
  return { status: "queued" };
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(5000); });

it("view builder: the line goes once the queued save reaches the server", async () => {
  spies.viewUpdate.mockImplementation(queues("k-view", "/api/tags/tag-1/views/v1"));
  const view = { id: "v1", name: "All", layout: "table", filters: [], sorts: [], group_by: null, layout_config: {} } as never;
  render(<ViewBuilder owner={{ kind: "tag", id: "tag-1" } as never} view={view} fieldKeys={["price"]} onSaved={() => {}} />);
  fireEvent.click(screen.getByText("Add sort"));
  await tick();
  expect(screen.getByText(LINE)).toBeTruthy();
  act(() => settleUnconfirmed("k-view"));
  expect(screen.queryByText(LINE)).toBeNull();
});

it("tag fields: \"queued\" ends once the queued save reaches the server", async () => {
  spies.schemaUpdate.mockImplementation(queues("k-schema", "/api/tags/tag-1/schema"));
  const tag = { id: "tag-1", schema_fields: [] } as unknown as Tag;
  const { result } = renderHook(() => useSchemaDraft({ tag }));
  act(() => result.current.save({ fields: [{ name: "price", type: "number" }] } as never));
  await tick();
  expect(result.current.status).toBe("queued");
  act(() => settleUnconfirmed("k-schema"));
  expect(result.current.status).toBe("saved");
});
