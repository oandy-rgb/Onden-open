// Settings that save a moment after typing (a debounce) must also save when the page is hidden or closed,
// not only when their panel unmounts: a tab closed inside the debounce window would lose the edit.
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ schemaUpdate: vi.fn(), saveSettings: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/data")>();
  return {
    ...mod,
    tagSchemaWriter: { ...mod.tagSchemaWriter, update: spies.schemaUpdate },
    reads: { ...mod.reads, tags: { ...mod.reads.tags, all: vi.fn(async () => []) } },
  };
});
vi.mock("../modules/website/websiteWriter", () => ({ makeWebsiteWriter: () => ({ saveSettings: spies.saveSettings }) }));
vi.mock("../lib/capabilities", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/capabilities")>()), useIsOwner: () => true }));

import { useSchemaDraft } from "../components/tagPage/structure/useSchemaDraft";
import SiteBasicsSettings from "../modules/website/SiteBasicsSettings";
import type { Tag } from "../lib/api";

beforeEach(() => { vi.useFakeTimers(); spies.schemaUpdate.mockResolvedValue({ status: "accepted" }); spies.saveSettings.mockResolvedValue({ status: "accepted" }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

const hide = () => act(() => { window.dispatchEvent(new Event("pagehide")); });

it("tag schema editor: a pending change is sent when the page is hidden, to the tag it was made on", () => {
  const tag = { id: "tag-1", schema_fields: [] } as unknown as Tag;
  const { result } = renderHook(() => useSchemaDraft({ tag }));
  act(() => result.current.save({ fields: [{ name: "price", type: "number" }] } as never));
  expect(spies.schemaUpdate).not.toHaveBeenCalled();
  hide();
  expect(spies.schemaUpdate).toHaveBeenCalledTimes(1);
  expect(spies.schemaUpdate.mock.calls[0]![0]).toBe("tag-1");
});

it("site basics: a typed description is sent (keepalive) when the page is hidden", () => {
  render(<SiteBasicsSettings ctx={{} as never} />);
  fireEvent.change(screen.getAllByRole("textbox")[0]!, { target: { value: "About my site" } });
  expect(spies.saveSettings).not.toHaveBeenCalled();
  hide();
  expect(spies.saveSettings).toHaveBeenCalledTimes(1);
  expect(spies.saveSettings.mock.calls[0]![0]).toMatchObject({ description: "About my site" });
  expect(spies.saveSettings.mock.calls[0]![1]).toMatchObject({ keepalive: true });
});
