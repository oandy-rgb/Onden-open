// A settings panel says "saved on this device" for a save the queue took. Once the server has the write it
// stops saying it: the autosave only knows how its own save ended, the queue knows what still waits.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ schemaUpdate: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/data")>();
  return {
    ...mod,
    tagSchemaWriter: { ...mod.tagSchemaWriter, update: spies.schemaUpdate },
  };
});

import { useSchemaDraft } from "../components/tagPage/structure/useSchemaDraft";
import { noteUnconfirmed, settleUnconfirmed } from "../lib/data/syncStatus";
import type { Tag } from "../lib/api";

/** The writer's answer when the queue keeps the write: it is listed as waiting until the server answers. */
const queues = (idemKey: string, path: string) => async () => {
  noteUnconfirmed({ idemKey, method: "PATCH", path, body: "{}" });
  return { status: "queued" };
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(5000); });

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
