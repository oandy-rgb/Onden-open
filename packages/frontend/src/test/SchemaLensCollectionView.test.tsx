import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import SchemaLens from "../components/tagPage";
import type { ContentNode, Tag } from "../lib/api";
import { resetAppState } from "../lib/appStore";
import { resetOwnerViews } from "../lib/ownerViews";

// A tag page lists its members itself; its stored views are never a menu inside the page.
vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return {
    ...actual,
    api: vi.fn(async (path: string) => {
      if (typeof path !== "string") return {};
      if (path.endsWith("/delete-preview")) {
        return { members: 0, sample_titles: [], fields: [], views: 0, has_behaviour: false, reversible: true };
      }
      // Tag detail bootstrap (policy/behaviour/fields).
      if (path === "/api/tags") return [{ id: TAG.id, schema_fields: [{ name: "status", type: "select" }], schema_behaviour: {} }];
      return {};
    }),
  };
});

const TAG: Tag = { id: "00000000-0000-4000-8000-0000000000c1", name: "task", color: "", schema_id: "s1" };

// One node carrying #task so the section renders the database (not the empty state).
const NODE = {
  id: "n1", title: "First task", slug: "n1", node_type: "content",
  class_tag_ids: [TAG.id], hidden: false, attrs: { status: "todo" },
} as unknown as ContentNode;

describe("a tag page and its saved views", () => {
  beforeEach(() => { resetAppState(); resetOwnerViews(); localStorage.clear(); });

  it("the tag page lists the members; its saved views are tabs above the page, not a menu in it", async () => {
    render(<SchemaLens tag={TAG} online nodes={[NODE]} canManage />);
    await waitFor(() => expect(screen.getByText("First task")).toBeInTheDocument());
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("button", { name: "View options" })).toBeNull();
    expect(screen.queryByTitle(/Create a new view/)).toBeNull();
  });

  it("compares members field by field without a saved view", async () => {
    // A synthesis matrix for a fielded tag (e.g. #paper-review) needs no
    // view to be created first; it reads the members already loaded.
    render(<SchemaLens tag={{ ...TAG, schema_fields: [{ name: "status", type: "select", label: "Status" }] } as Tag} online nodes={[NODE]} />);
    const table = await screen.findByRole("table");
    expect(table).toHaveTextContent(/status/i);
    expect(table).toHaveTextContent("First task");
    expect(table).toHaveTextContent("todo");
    expect(screen.queryByText(/No views yet/)).toBeNull();
  });
});
