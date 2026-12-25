// The tag panel reads the same live field values as the fields under the title, keeps what is being typed when a new
// value arrives, and says when the typing began so the server can record the replacement as a conflict.
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []), getNodeAttributeRecord: vi.fn(async () => null), upsertAttribute: vi.fn(async () => {}), removeAttribute: vi.fn(async () => {}) }));
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import NodeAttributesPanel from "../components/NodeAttributesPanel";
import { getAppState, resetAppState, setData } from "../lib/appStore";
import { noWorkspaceData, type Tag } from "../lib/api";

const tag: Tag = { id: "t", name: "paper", color: "", schema_id: "t", schema_fields: [{ name: "author", type: "text" }] };
const note = { id: "a", title: "A", slug: "a", markdown: "", source_type: "manual" as const, node_type: "content" as const, attrs: {} as Record<string, string> };
const arrives = (value: string) => act(() => {
  setData((data) => ({ ...data, nodes: data.nodes.map((n) => ({ ...n, attrs: { author: value } })) }));
});

function open() {
  const writes: { value: string; client_updated_at: string }[] = [];
  global.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "PUT") writes.push(JSON.parse(String(init.body)));
    return new Response(init?.method === "PUT" ? "{}" : "[]", { headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  resetAppState({ data: { ...noWorkspaceData, nodes: [note] }, online: true });
  render(<NodeAttributesPanel nodeId="a" classTags={[tag]} />);
  return { writes, box: screen.getByRole("textbox", { name: "author" }) as HTMLInputElement };
}

afterEach(() => { vi.useRealTimers(); resetAppState(); });

describe("the tag panel's fields", () => {
  it("shows a value another device wrote", async () => {
    const { box } = open();
    arrives("theirs");
    await waitFor(() => expect(box.value).toBe("theirs"));
    expect(getAppState().data.nodes[0].attrs?.author).toBe("theirs");
  });

  it("keeps the typed text when a value arrives, and dates the write from when the typing began", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const { box, writes } = open();
    fireEvent.change(box, { target: { value: "mine" } });
    vi.setSystemTime(new Date("2026-01-01T00:00:30Z"));
    arrives("theirs");
    expect(box.value).toBe("mine");
    fireEvent.blur(box);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ value: "mine", client_updated_at: "2026-01-01T00:00:00.000Z" });
  });
});

describe("an old property's row", () => {
  it("still sends what was typed when another device removes the property", async () => {
    const writes: unknown[] = [];
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") writes.push(JSON.parse(String(init.body)).value);
      const rows = init?.method !== "PUT" && url.endsWith("/api/nodes/a/attributes") ? [{ key: "old", value: "before", value_type: "text", is_inheritable: false, source: "ui" }] : [];
      return new Response(init?.method === "PUT" ? "{}" : JSON.stringify(rows), { headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;
    resetAppState({ data: { ...noWorkspaceData, nodes: [{ ...note, attrs: { old: "before" } }] }, online: true });
    render(<NodeAttributesPanel nodeId="a" />);
    fireEvent.click(await screen.findByRole("button", { name: "before" }));
    fireEvent.change(screen.getByDisplayValue("before"), { target: { value: "before, mine" } });
    act(() => { setData((data) => ({ ...data, nodes: data.nodes.map((n) => ({ ...n, attrs: {} })) })); });
    await waitFor(() => expect(writes).toEqual(["before, mine"]));
  });
});
