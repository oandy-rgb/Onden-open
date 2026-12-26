// The row of view tabs above a note or a tag (components/viewTabs/ViewTabs):
// 「內容」 first, the page's views, 「＋」; rename, delete, move; the whiteboard
// tab; what 「＋」 offers and says.
// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import { showLanding } from "./helpers/splitLanding";
import "./helpers/offlineNetwork";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ViewTabs } from "../components/viewTabs";
import { reads, tagSchemaWriter } from "../lib/data";
import { onTagFieldsRequest } from "../lib/tagPageRequest";
import { resetAppState, setAppState } from "../lib/appStore";
import { resetOwnerViews } from "../lib/ownerViews";
import { takeViewSettingsRequest } from "../lib/viewSettingsRequest";
import { clearPhoneLayout, setPhoneLayout } from "./phoneMedia";
import { SplitDropHint } from "../components/splitView";
import { onSplitDrop, splitDrag } from "../lib/splitViewStore";
import { ZH_TW_LATE } from "../lib/i18n.zh-TW.late";

vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), getPendingWrites: vi.fn(async () => []) }));

const writes = vi.hoisted(() => ({ create: vi.fn(async () => "new-id" as string | null), update: vi.fn(async () => ({ status: "ok" })), remove: vi.fn(async () => {}) }));
vi.mock("../lib/data/domainWriters", async (load) => {
  const actual = await load<typeof import("../lib/data/domainWriters")>();
  return { ...actual, viewWriter: { create: writes.create, update: writes.update, remove: writes.remove } };
});
const confirm = vi.hoisted(() => vi.fn(async () => true));
const toasts: string[] = [];
vi.mock("../lib/appStore", async (original) => ({ ...await original<typeof import("../lib/appStore")>(), addToast: (message: string) => { toasts.push(message); } }));
vi.mock("../components/ConfirmDialog", async (load) => ({ ...await load<typeof import("../components/ConfirmDialog")>(), confirmDialog: confirm }));

const NODE = "00000000-0000-4000-8000-00000000a001";
// The mock answers like the server: 「內容」 may be removed when another view shows (a board with cards and no record: set `board`).
const reply = vi.hoisted(() => ({ views: [] as Array<{ layout?: string; layout_config?: { hidden?: unknown } }>, board: false }));
vi.mock("../lib/api", async (original) => {
  const actual = await original<typeof import("../lib/api")>();
  return { ...actual, api: vi.fn(async (path: string) => {
    if (path === `/api/nodes/${NODE}/views`) {
      const shows = reply.views.some((v) => v.layout !== "content" && v.layout_config?.hidden !== true);
      return { views: reply.views, content_tab_removable: shows || (reply.board && !reply.views.some((v) => v.layout === "canvas")) };
    }
    if (path === `/api/tags/${NODE}/views`) return { views: reply.views };
    throw new Error(`unexpected ${path}`);
  }) };
});

const saved = (id: string, name: string, layout: string, extra: Record<string, unknown> = {}) =>
  ({ id, node_id: NODE, name, layout, filters: [], sorts: [], group_by: null, visible_fields: ["title"], layout_config: {}, pin_order: 0, ...extra });

function setModules(modules: string[] | null) {
  setAppState((s) => ({ data: { ...s.data, workspace: { ...s.data.workspace, modules } } }));
}

const onSelect = vi.fn();
function renderTabs(props: Partial<React.ComponentProps<typeof ViewTabs>> = {}) {
  return render(<ViewTabs owner={{ kind: "node", id: NODE, name: "Reading list" }} activeKey="content"
    earnsWhiteboard={false} canManage fields={[]} onSelect={onSelect} {...props} />);
}
const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent?.trim());
const tab = (name: string | RegExp) => screen.getByRole("tab", { name });
async function openAdd() {
  fireEvent.click(screen.getByRole("button", { name: "Add a view" }));
  return screen.findByRole("dialog", { name: "Add a view" });
}

describe("ViewTabs", () => {
  beforeEach(() => {
    resetAppState(); resetOwnerViews(); localStorage.clear(); setModules(null);
    reply.views = []; reply.board = false;
    for (const fn of [onSelect, writes.create, writes.update, writes.remove, confirm]) fn.mockClear();
  });

  it("a plain note has only 內容 and ＋", async () => {
    renderTabs();
    expect(tabNames()).toEqual(["Content"]);
    expect(screen.getByRole("button", { name: "Add a view" })).toBeInTheDocument();
    expect(tab("Content")).toHaveAttribute("aria-selected", "true");
  });

  it.each([["wide", false], ["phone", true]])("%s: a note with two views lists them and has ＋; the tab menu still works", async (_name, phone) => {
    setPhoneLayout(phone);
    try {
      reply.views = [saved("v1", "Shelf", "table")];
      renderTabs();
      await waitFor(() => expect(tabNames()).toEqual(["Content", "Shelf"]));
      expect(screen.getByRole("button", { name: "Add a view" })).toBeInTheDocument();
      fireEvent.contextMenu(tab("Shelf"));
      expect((await within(screen.getByRole("menu")).findAllByRole("menuitem")).map((i) => i.textContent)).toEqual([...(phone ? [] : ["Open on the right"]), "Rename", "Move left", "Move right", "Make a variation…", "Delete view"]);
      if (phone) {
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
        fireEvent.contextMenu(tab("Content"));
        // A phone has no 「開在右邊」: 「內容」 moves like any tab (owner 2026-11-23) and can be removed; it keeps its name.
        expect((await within(screen.getByRole("menu")).findAllByRole("menuitem")).map((i) => i.textContent)).toEqual(["Move left", "Move right", "Remove tab"]);
      }
    } finally { clearPhoneLayout(); }
  });

  it("a tag's row keeps ＋ and opens the add panel", async () => {
    renderTabs({ owner: { kind: "tag", id: NODE, name: "Books" } });
    expect((await openAdd())).toBeInTheDocument();
  });

  it("a note with only 內容 still shows its row (that is where ＋ is)", async () => {
    const { container } = renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content"]));
    expect(container.querySelector(".view-tabs")).not.toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: "Add a view" })).toBeInTheDocument();
  });

  it("views already saved on the note become tabs in order, and a click opens one", async () => {
    reply.views = [saved("v1", "Shelf", "table"), saved("v2", "Month", "calendar", { pin_order: 1 })];
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content", "Shelf", "Month"]));
    fireEvent.click(tab("Month"));
    expect(onSelect).toHaveBeenCalledWith("v2");
  });

  it("a note with cards on a board, or a whiteboard note, lists the Canvas tab without anything stored", async () => {
    renderTabs({ earnsWhiteboard: true });
    await waitFor(() => expect(tabNames()).toEqual(["Content", "Canvas"]));
  });

  it("the Canvas tab shows whatever the stored module list says: the whiteboard is always on", async () => {
    setModules(["table"]);
    renderTabs({ earnsWhiteboard: true });
    await waitFor(() => expect(writes.create).not.toHaveBeenCalled());
    expect(tabNames()).toEqual(["Content", "Canvas"]);
  });

  it("＋ lists every view that is turned on", async () => {
    renderTabs();
    const all = within(await openAdd()).getAllByRole("button").map((b) => b.textContent);
    expect(all).toEqual(expect.arrayContaining(["Canvas", "Table", "Calendar"]));
  });

  it("＋ lists every view (slides too: always on) whatever Settings has turned on, and the whiteboard only when it is on and the page has none", async () => {
    setModules(["canvas"]);
    renderTabs({ earnsWhiteboard: true });
    await waitFor(() => expect(tabNames()).toEqual(["Content", "Canvas"]));
    const panel = await openAdd();
    // All at once: no row joins the open menu later.
    expect(within(panel).getAllByRole("button").map((b) => b.textContent)).toEqual(["Table", "Calendar", "Board", "Cards", "Slides", "Handwriting"]);
  });

  it.each([["a handwriting note", { ink_data: "{}", pdf_url: null }], ["a PDF", { ink_data: null, pdf_url: "/f.pdf" }]])(
    "「Handwriting」 on %s opens its content (already pages), and nothing is read until it is chosen", async (_kind, stored) => {
      const attributes = vi.spyOn(reads.notes, "attributeValues");
      try {
        attributes.mockResolvedValue(stored as never);
        renderTabs();
        await waitFor(() => expect(tabNames()).toEqual(["Content"]));
        const row = within(await openAdd()).getByRole("button", { name: "Handwriting" });
        expect(attributes).not.toHaveBeenCalled(); // neither opening the note nor the menu fetches a drawing
        fireEvent.click(row);
        await waitFor(() => expect(onSelect).toHaveBeenCalledWith("content"));
        expect(writes.create).not.toHaveBeenCalled();
      } finally { attributes.mockRestore(); }
    });

  it("「Handwriting」 on a text note adds the tab", async () => {
    const attributes = vi.spyOn(reads.notes, "attributeValues");
    try {
      attributes.mockResolvedValue({ ink_data: null, pdf_url: null } as never);
      renderTabs();
      fireEvent.click(within(await openAdd()).getByRole("button", { name: "Handwriting" }));
      await waitFor(() => expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "handwriting" })));
    } finally { attributes.mockRestore(); }
  });

  it("a handwriting tab such a note already has stays, listed as already there", async () => {
    const attributes = vi.spyOn(reads.notes, "attributeValues");
    try {
      attributes.mockResolvedValue({ ink_data: "{}", pdf_url: null } as never);
      reply.views = [saved("h1", "Handwriting", "handwriting")];
      renderTabs();
      await waitFor(() => expect(tabNames()).toEqual(["Content", "Handwriting"]));
      const row = within(await openAdd()).getByRole("button", { name: /Handwriting/ });
      expect(row).toHaveTextContent("Already here");
    } finally { attributes.mockRestore(); reply.views = []; }
  });

  it("adding a table creates a saved view and opens its tab", async () => {
    renderTabs({ fields: [{ name: "mood", type: "text" }] });
    fireEvent.click(within(await openAdd()).getByRole("button", { name: "Table" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
    expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "table", visible_fields: ["title", "mood", "updated_at"] }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("new-id"));
  });

  it("adding the whiteboard stores a canvas view and opens the Canvas tab", async () => {
    renderTabs();
    fireEvent.click(within(await openAdd()).getByRole("button", { name: "Canvas" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "canvas" })));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("canvas"));
  });

  it("a board with no field to split by says what to add instead of a dead button", async () => {
    renderTabs({ fields: [] });
    fireEvent.click(within(await openAdd()).getByRole("button", { name: "Board" }));
    expect(await screen.findByRole("note")).toHaveTextContent(/needs a field to split into columns.*tag that has a Select field/);
    expect(screen.queryByRole("button", { name: "Add view" })).toBeNull();
  });

  it("on a tag, the board hint offers the tag's field settings", async () => {
    reply.views = [saved("v1", "Shelf", "table")];
    renderTabs({ owner: { kind: "tag", id: NODE, name: "task" }, fields: [], activeKey: "v1" });
    await screen.findByRole("tab", { name: /Shelf/, selected: true });
    fireEvent.click(within(await openAdd()).getByRole("button", { name: "Board" }));
    expect(await screen.findByRole("note")).toHaveTextContent(/Add a Select field/);
    fireEvent.click(screen.getByRole("button", { name: "Edit fields" }));
    expect(onSelect).toHaveBeenCalledWith("content");
    const openFields = vi.fn();
    // Switching views mounts the page after the request. A remount must not replay it.
    onTagFieldsRequest(NODE, openFields)();
    onTagFieldsRequest(NODE, openFields)();
    expect(openFields).toHaveBeenCalledTimes(1);
  });

  // A first view is made at once from the default the chooser has already picked; the field is changed in the view's settings.
  it("adding a calendar places it by the page's date field without asking first", async () => {
    renderTabs({ fields: [{ name: "due", type: "date" }, { name: "mood", type: "text" }] });
    fireEvent.click(within(await openAdd()).getByRole("button", { name: "Calendar" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "calendar", layout_config: { date_field: "due" } }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("new-id"));
  });

  it("a calendar on a page with no date field uses the created date, and is still added at once", async () => {
    renderTabs({ fields: [{ name: "mood", type: "text" }] });
    fireEvent.click(within(await openAdd()).getByRole("button", { name: "Calendar" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
    expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "calendar", layout_config: { date_field: "created_at" } }));
  });

  it("adding cards picks the cover itself (automatic) and asks nothing", async () => {
    renderTabs({ fields: [{ name: "mood", type: "text" }] });
    fireEvent.click(within(await openAdd()).getByRole("button", { name: "Cards" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "gallery" }));
  });

  it("a board with a select field is added at once, split by it", async () => {
    renderTabs({ fields: [{ name: "status", type: "select", options: ["a", "b"] }] });
    fireEvent.click(within(await openAdd()).getByRole("button", { name: "Board" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
    expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "kanban", group_by: "status" }));
  });

  const putTag = (own: unknown[], effective?: unknown[]) => setAppState((s) => ({ data: { ...s.data, tags: [{ id: NODE, name: "task", parent_id: null, schema_fields: own, effective_fields: effective ?? own, schema_extends: [] }] as never } }));

  it("on a tag with nothing to split by, the board's explanation has a button that adds a Status field and then the board", async () => {
    const update = vi.spyOn(tagSchemaWriter, "update").mockResolvedValue({ status: "ok" } as never);
    try {
      putTag([]);
      renderTabs({ owner: { kind: "tag", id: NODE, name: "task" }, fields: [] });
      fireEvent.click(within(await openAdd()).getByRole("button", { name: "Board" }));
      expect(await screen.findByRole("note")).toHaveTextContent(/Add a Select field/);
      fireEvent.click(screen.getByRole("button", { name: "Add a “Status” field" }));
      await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
      // the key is fixed (not the interface language's word); the label is the shown name
      expect(update).toHaveBeenCalledWith(NODE, { fields: [{ name: "status", label: "Status", type: "select", options: ["To do", "In progress", "Done"] }] });
      expect(writes.create).toHaveBeenCalledWith({ kind: "tag", id: NODE }, expect.objectContaining({ layout: "kanban", group_by: "status" }));
    } finally { update.mockRestore(); }
  });

  it("a tag that inherits fields sends only its own list plus the new field: nothing is copied from the tags above", async () => {
    const update = vi.spyOn(tagSchemaWriter, "update").mockResolvedValue({ status: "ok" } as never);
    try {
      const inherited = { name: "author", type: "text", inherited_from: "book" };
      const own = { name: "pages", type: "number" };
      putTag([own], [inherited, own]);
      // A text field is on offer to split by, so the board is not stopped: ask for the field button through a tag with only a number field
      renderTabs({ owner: { kind: "tag", id: NODE, name: "task" }, fields: [] });
      fireEvent.click(within(await openAdd()).getByRole("button", { name: "Board" }));
      fireEvent.click(await screen.findByRole("button", { name: "Add a “Status” field" }));
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      const sent = (update.mock.calls[0]![1] as { fields: Array<{ name: string }> }).fields.map((f) => f.name);
      expect(sent).toEqual(["pages", "status"]);
    } finally { update.mockRestore(); }
  });

  it("the new field's key avoids the names the tag already has or inherits", async () => {
    const update = vi.spyOn(tagSchemaWriter, "update").mockResolvedValue({ status: "ok" } as never);
    try {
      putTag([{ name: "status", type: "text" }]);
      renderTabs({ owner: { kind: "tag", id: NODE, name: "task" }, fields: [] });
      fireEvent.click(within(await openAdd()).getByRole("button", { name: "Board" }));
      fireEvent.click(await screen.findByRole("button", { name: "Add a “Status” field" }));
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect((update.mock.calls[0]![1] as { fields: Array<{ name: string }> }).fields.map((f) => f.name)).toEqual(["status", "status_2"]);
    } finally { update.mockRestore(); }
  });

  it("a refused field write adds no board", async () => {
    const update = vi.spyOn(tagSchemaWriter, "update").mockRejectedValue(new Error("refused"));
    try {
      putTag([]);
      renderTabs({ owner: { kind: "tag", id: NODE, name: "task" }, fields: [] });
      fireEvent.click(within(await openAdd()).getByRole("button", { name: "Board" }));
      fireEvent.click(await screen.findByRole("button", { name: "Add a “Status” field" }));
      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(writes.create).not.toHaveBeenCalled();
    } finally { update.mockRestore(); }
  });

  it("a note's board explanation has no field button (the sub-notes' tag is not this panel's to change)", async () => {
    renderTabs({ fields: [] });
    fireEvent.click(within(await openAdd()).getByRole("button", { name: "Board" }));
    await screen.findByRole("note");
    expect(screen.queryByRole("button", { name: "Add a “Status” field" })).toBeNull();
  });

  it("the keyboard menu follows current permissions and closes when its page changes", async () => {
    reply.views = [saved("v1", "Shelf", "table")];
    const { rerender } = renderTabs();
    const shelf = await screen.findByRole("tab", { name: "Shelf" });
    shelf.focus();
    fireEvent.keyDown(shelf, { key: "F10", shiftKey: true });
    await screen.findByRole("menuitem", { name: "Rename" });
    expect(screen.getByRole("menu")).toHaveFocus();
    const props = { activeKey: "content", earnsWhiteboard: false, canManage: false, fields: [], onSelect };
    rerender(<ViewTabs {...props} owner={{ kind: "node", id: NODE, name: "Reading list" }} />);
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Open on the right" })).toBeInTheDocument();
    rerender(<ViewTabs {...props} owner={{ kind: "tag", id: NODE, name: "Books" }} />);
    await screen.findByRole("tab", { name: "Shelf" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("renames a view from its menu", async () => {
    reply.views = [saved("v1", "Shelf", "table")];
    renderTabs();
    await waitFor(() => tab("Shelf"));
    fireEvent.contextMenu(tab("Shelf"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = screen.getByRole("textbox", { name: "View name" });
    fireEvent.change(input, { target: { value: "Bookshelf" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "v1", { name: "Bookshelf" }));
  });

  it("deletes a view after confirming, leaving its tab", async () => {
    reply.views = [saved("v1", "Shelf", "table")];
    renderTabs({ activeKey: "v1" });
    await waitFor(() => tab("Shelf"));
    fireEvent.contextMenu(tab("Shelf"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete view" }));
    await waitFor(() => expect(writes.remove).toHaveBeenCalledWith({ kind: "node", id: NODE }, "v1"));
    expect(onSelect).toHaveBeenCalledWith("content");
  });

  it("declining the confirmation deletes nothing and stays on the tab", async () => {
    confirm.mockResolvedValueOnce(false);
    reply.views = [saved("v1", "Shelf", "table")];
    renderTabs({ activeKey: "v1" });
    await waitFor(() => tab("Shelf"));
    fireEvent.contextMenu(tab("Shelf"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete view" }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(writes.remove).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("removing the Canvas tab only hides the tab: it stores a hidden record and deletes nothing", async () => {
    renderTabs({ earnsWhiteboard: true, activeKey: "canvas" });
    await waitFor(() => tab("Canvas"));
    fireEvent.contextMenu(tab("Canvas"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove tab" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "canvas", layout_config: { hidden: true } })));
    expect(writes.remove).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith("content");
  });

  it("a stored Canvas tab is hidden by updating its record, never deleting it", async () => {
    reply.views = [saved("w", "Canvas", "canvas")];
    renderTabs();
    await waitFor(() => tab("Canvas"));
    fireEvent.contextMenu(tab("Canvas"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove tab" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "w", { layout_config_patch: { hidden: true } }));
    expect(writes.remove).not.toHaveBeenCalled();
  });

  it("a converted board's Canvas tab (the page opens on it) is removed like any tab: hidden, the board and its opening choice kept", async () => {
    reply.views = [saved("w", "Canvas", "canvas", { layout_config: { opens_first: true } })];
    renderTabs({ activeKey: "canvas" });
    await waitFor(() => tab("Canvas"));
    fireEvent.contextMenu(tab("Canvas"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove tab" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "w", { layout_config_patch: { hidden: true } }));
    expect(writes.remove).not.toHaveBeenCalled();
  });

  it("moves a tab with the menu, storing every changed place", async () => {
    reply.views = [saved("a", "A", "table", { pin_order: 0 }), saved("b", "B", "table", { pin_order: 1 })];
    renderTabs();
    await waitFor(() => tab("B"));
    fireEvent.contextMenu(tab("B"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move left" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "b", { pin_order: 0 });
    expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "a", { pin_order: 1 });
  });

  it("「＋」 marks a kind the page already has, and choosing it opens that tab instead of adding", async () => {
    reply.views = [saved("a", "Shelf", "table"), saved("b", "Plan", "table", { pin_order: 1 })];
    renderTabs();
    await waitFor(() => tab("Shelf"));
    const panel = await openAdd();
    expect(within(panel).getByRole("button", { name: /^Table/ })).toHaveTextContent("Already here");
    expect(within(panel).getByRole("button", { name: /^Calendar/ })).not.toHaveTextContent("Already here");
    fireEvent.click(within(panel).getByRole("button", { name: /^Table/ }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("a"));
    expect(writes.create).not.toHaveBeenCalled();
  });

  it("「Make a variation…」 copies the view's settings into a new last tab and asks for its settings", async () => {
    reply.views = [
      saved("a", "Table", "table", { pin_order: 0, filters: [{ field: "status", op: "eq", value: "Open" }], visible_fields: ["title", "status"] }),
      saved("b", "Month", "calendar", { pin_order: 1 }),
    ];
    renderTabs();
    await waitFor(() => tab("Table"));
    fireEvent.contextMenu(tab("Table"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Make a variation…" }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("new-id"));
    expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({
      name: "Table 2", layout: "table", filters: [{ field: "status", op: "eq", value: "Open" }], visible_fields: ["title", "status"],
    }));
    // No place is named (the server appends) and no other tab is moved.
    expect((writes.create.mock.calls[0] as unknown[])[1]).not.toHaveProperty("pin_order");
    expect(writes.update).not.toHaveBeenCalled();
    expect(takeViewSettingsRequest("new-id")).toBe(true);
  });

  it("the whiteboard's and an inherited tab's menus have no 「Make a variation…」", async () => {
    reply.views = [saved("c", "Canvas", "canvas"), saved("i", "Shelf", "table", { pin_order: 1, inherited_from: "t1", inherited_name: "Books" })];
    renderTabs();
    await waitFor(() => tab("Canvas"));
    fireEvent.contextMenu(tab("Canvas"));
    expect(await screen.findByRole("menuitem", { name: "Rename" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Make a variation…" })).toBeNull();
  });

  it("dragging a tab onto another reorders them", async () => {
    reply.views = [saved("a", "A", "table", { pin_order: 0 }), saved("b", "B", "table", { pin_order: 1 })];
    renderTabs();
    await waitFor(() => tab("B"));
    const data = { setData: vi.fn(), effectAllowed: "" };
    fireEvent.dragStart(tab("B"), { dataTransfer: data });
    fireEvent.dragOver(tab("A"), { dataTransfer: data });
    fireEvent.drop(tab("A"), { dataTransfer: data });
    await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "b", { pin_order: 0 }));
  });

  describe("side by side (docs/agents/decisions-ui.md, 視角＋並排)", () => {
    const drops: Array<[unknown, string, string]> = [];
    let stop = () => {};
    beforeEach(() => { drops.length = 0; stop = onSplitDrop((target, side, from) => { drops.push([target, side, from]); }); showLanding("right"); });
    afterEach(() => { stop(); splitDrag.cancel(); vi.unstubAllGlobals(); });
    const overWindow = (x: number) => act(() => { window.dispatchEvent(new MouseEvent("dragover", { clientX: x })); });

    it("dragging a tab out to the right half opens that view on the right", async () => {
      reply.views = [saved("a", "A", "table", { pin_order: 0 })];
      renderTabs();
      await waitFor(() => tab("A"));
      const data = { setData: vi.fn(), effectAllowed: "" };
      fireEvent.dragStart(tab("A"), { dataTransfer: data });
      expect(splitDrag.active()).toBe(true);
      overWindow(1000);
      act(() => { splitDrag.drop(1000); });
      expect(drops).toEqual([[{ kind: "note", id: NODE, tab: "a" }, "right", "tab"]]);
      expect(writes.update).not.toHaveBeenCalled();
    });

    it("dragging within the row still only reorders: nothing opens on the right", async () => {
      reply.views = [saved("a", "A", "table", { pin_order: 0 }), saved("b", "B", "table", { pin_order: 1 })];
      renderTabs();
      await waitFor(() => tab("B"));
      const data = { setData: vi.fn(), effectAllowed: "" };
      fireEvent.dragStart(tab("B"), { dataTransfer: data });
      overWindow(100);
      fireEvent.dragOver(tab("A"), { dataTransfer: data });
      fireEvent.drop(tab("A"), { dataTransfer: data });
      fireEvent.dragEnd(tab("B"), { dataTransfer: data });
      await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "b", { pin_order: 0 }));
      expect(drops).toEqual([]);
      expect(splitDrag.active()).toBe(false);
    });

    it("Esc during the drag cancels it", async () => {
      reply.views = [saved("a", "A", "table")];
      renderTabs();
      await waitFor(() => tab("A"));
      render(<SplitDropHint />);
      fireEvent.dragStart(tab("A"), { dataTransfer: { setData: vi.fn(), effectAllowed: "" } });
      overWindow(1000);
      act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
      expect(splitDrag.drop(1000)).toBe(false);
      expect(drops).toEqual([]);
    });

    it("the tab's menu has 「開在右邊」 — for the content tab too, which has no other menu entry", async () => {
      reply.views = [saved("a", "A", "table")];
      renderTabs();
      await waitFor(() => tab("A"));
      fireEvent.contextMenu(tab("A"));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Open on the right" }));
      expect(drops).toEqual([[{ kind: "note", id: NODE, tab: "a" }, "right", "menu"]]);
      fireEvent.contextMenu(tab("Content"));
      expect(await screen.findByRole("menuitem", { name: "Open on the right" })).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    });
  });

  describe("touch hold (lib/touchHold, as the sidebar's rows)", () => {
    const touch = (type: string, x: number, y: number, target: EventTarget = window) => act(() => {
      target.dispatchEvent(new PointerEvent(type, { pointerType: "touch", isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    });
    // jsdom has no layout: each tab sits in its own 100px column.
    const layout = () => {
      const tabs = screen.getAllByRole("tab");
      tabs.forEach((el, i) => { el.getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, top: 0, bottom: 30, width: 100, height: 30, x: i * 100, y: 0, toJSON() {} }) as DOMRect; });
      document.elementFromPoint = (x: number) => tabs[Math.min(tabs.length - 1, Math.floor(x / 100))] ?? null;
    };
    const hold = () => act(() => new Promise<void>((done) => setTimeout(done, 350)));
    // A lifted press swallows the click that trails it (swallowNextClick, 500 ms); the browser
    // sends that click at the finger. Send it, or it eats the next test's first click.
    afterEach(() => { window.dispatchEvent(new MouseEvent("click")); });
    async function two() {
      reply.views = [saved("a", "A", "table", { pin_order: 0 }), saved("b", "B", "table", { pin_order: 1 })];
      renderTabs();
      await waitFor(() => tab("B"));
      layout();
    }

    it("unmounted with a tab held: the finger's listeners go with it", async () => {
      await two();
      touch("pointerdown", 250, 10, tab("B"));
      await hold();
      cleanup();
      const after = new Event("touchmove", { cancelable: true });
      window.dispatchEvent(after);
      expect(after.defaultPrevented).toBe(false);
    });

    it("holding a tab and letting go with a little wobble opens its menu, nothing moves", async () => {
      await two();
      touch("pointerdown", 250, 10, tab("B"));
      await hold();
      touch("pointermove", 253, 12);
      touch("pointerup", 253, 12);
      expect(screen.getByRole("menu")).toBeInTheDocument();
      expect(writes.update).not.toHaveBeenCalled();
    });

    it("holding then moving past the slop drags the tab to the place it is dropped, with no menu", async () => {
      await two();
      touch("pointerdown", 250, 10, tab("B"));
      await hold();
      touch("pointermove", 150, 10);
      touch("pointermove", 120, 10);
      touch("pointerup", 120, 10);
      expect(screen.queryByRole("menu")).toBeNull();
      await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "b", { pin_order: 0 }));
    });

    it("a tab cannot be dropped on 內容", async () => {
      await two();
      touch("pointerdown", 250, 10, tab("B"));
      await hold();
      touch("pointermove", 20, 10);
      touch("pointerup", 20, 10);
      expect(writes.update).not.toHaveBeenCalled();
    });

    it("moving before the hold fires is a scroll: no menu, no drag", async () => {
      await two();
      touch("pointerdown", 250, 10, tab("B"));
      touch("pointermove", 200, 10);
      await hold();
      touch("pointerup", 200, 10);
      expect(screen.queryByRole("menu")).toBeNull();
      expect(writes.update).not.toHaveBeenCalled();
    });

    it("a touch press takes the tabs off HTML5 drag; the mouse puts it back", async () => {
      await two();
      expect(tab("B")).toHaveAttribute("draggable", "true");
      touch("pointerdown", 250, 10, tab("B"));
      expect(tab("B")).not.toHaveAttribute("draggable", "true");
      touch("pointerup", 250, 10);
      fireEvent.pointerDown(tab("B"), { pointerType: "mouse", button: 0 });
      expect(tab("B")).toHaveAttribute("draggable", "true");
    });

    it("「內容」 can be held; its menu moves it and removes it, but has nothing to rename (its name is fixed)", async () => {
      await two();
      touch("pointerdown", 20, 10, tab("Content"));
      await hold();
      touch("pointerup", 20, 10);
      expect((await within(screen.getByRole("menu")).findAllByRole("menuitem")).map((i) => i.textContent)).toEqual(["Open on the right", "Move left", "Move right", "Remove tab"]);
    });

    it("the browser's own long-press contextmenu is swallowed while held", async () => {
      await two();
      touch("pointerdown", 250, 10, tab("B"));
      await hold();
      fireEvent.contextMenu(tab("B"));
      expect(screen.queryByRole("menu")).toBeNull();
      touch("pointerup", 250, 10);
      expect(screen.getByRole("menu")).toBeInTheDocument();
    });

    it("delete from the held menu asks first", async () => {
      await two();
      touch("pointerdown", 250, 10, tab("B"));
      await hold();
      touch("pointerup", 250, 10);
      await act(() => new Promise<void>((done) => setTimeout(done, 550))); // the click that trails the lift is swallowed
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete view" }));
      await waitFor(() => expect(confirm).toHaveBeenCalled());
      await waitFor(() => expect(writes.remove).toHaveBeenCalled());
    });
  });

  it("someone who may not change the page sees the tabs and no ＋; the menu only offers 「開在右邊」 and nothing reorders", async () => {
    reply.views = [saved("v1", "Shelf", "table"), saved("v2", "Other", "table")];
    renderTabs({ canManage: false });
    await waitFor(() => tab("Shelf"));
    expect(screen.queryByRole("button", { name: "Add a view" })).toBeNull();
    fireEvent.contextMenu(tab("Shelf"));
    expect((await within(screen.getByRole("menu")).findAllByRole("menuitem")).map((i) => i.textContent)).toEqual(["Open on the right"]);
    // Draggable to the side, but dropping it on another tab changes no order.
    expect(tab("Shelf")).toHaveAttribute("draggable", "true");
    const data = { setData: vi.fn(), effectAllowed: "" };
    fireEvent.dragStart(tab("Other"), { dataTransfer: data });
    fireEvent.drop(tab("Shelf"), { dataTransfer: data });
    expect(writes.update).not.toHaveBeenCalled();
  });

  it("an open tab that no longer exists falls back to 內容", async () => {
    reply.views = [saved("v1", "Shelf", "table")];
    renderTabs({ activeKey: "gone" });
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("content"));
  });

  it("a saved tab id is not given up before the views are known", async () => {
    reply.views = [saved("v1", "Shelf", "table")];
    renderTabs({ activeKey: "v1" });
    await waitFor(() => tab("Shelf"));
    expect(onSelect).not.toHaveBeenCalled();
  });
});

// 「內容」 can be removed from any note's row (a record of layout content says it is hidden) and added back from 「＋」;
// the text is never touched. The strip, the phone's row and the whiteboard drawer's list are this one component.
describe("ViewTabs: removing and adding back 「內容」", () => {
  beforeEach(() => {
    resetAppState({ online: true }); resetOwnerViews(); localStorage.clear(); setModules(null);
    reply.views = [];
    for (const fn of [onSelect, writes.create, writes.update, writes.remove, confirm]) fn.mockClear();
    toasts.length = 0;
  });
  const hiddenRecord = (extra: Record<string, unknown> = {}) => saved("c1", "Content", "content", { layout_config: { hidden: true }, pin_order: 1, ...extra });
  const openMenuOf = async (name: string) => {
    fireEvent.contextMenu(tab(name));
    const menu = screen.getByRole("menu");
    await within(menu).findAllByRole("menuitem");
    return menu;
  };

  it("an existing note (no record): 「內容」 stays first, and its menu offers 「Remove tab」, which asks once in plain words and then hides it", async () => {
    reply.views = [saved("v1", "Shelf", "table")];
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content", "Shelf"]));
    fireEvent.click(within(await openMenuOf("Content")).getByRole("menuitem", { name: "Remove tab" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(1);
    const message = String((confirm.mock.calls[0] as unknown[])[0]);
    expect(message).toBe("Remove the “Content” tab? The text is still there; only the tab is hidden. Search, publishing and export still include it.");
    expect(ZH_TW_LATE[message.replace("“Content”", "“{name}”")]).toContain("文字還在，只是分頁看不見；搜尋、發布、匯出仍然包含它");
    // Only the record is written: a hidden tab of layout content; the note's text has no writer here at all.
    // Stored under the English word whatever the interface language is, and never as a second record's name.
    expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ name: "Content", layout: "content", layout_config: { hidden: true } }), "Removing the tab needs a connection.");
    expect(writes.update).not.toHaveBeenCalled();
  });

  it("a board with cards and no whiteboard record is a tab the server counts: 「內容」 may be removed; when the server says no, it is not offered", async () => {
    reply.board = true;
    renderTabs({ earnsWhiteboard: true });
    await waitFor(() => expect(tabNames()).toEqual(["Content", "Canvas"]));
    fireEvent.click(within(await openMenuOf("Content")).getByRole("menuitem", { name: "Remove tab" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
    cleanup(); resetOwnerViews(); writes.create.mockClear();
    // The server does not count the board (say, its tab is hidden): two tabs are drawn here, but nothing is offered.
    reply.board = false;
    renderTabs({ earnsWhiteboard: true });
    await waitFor(() => expect(tabNames()).toEqual(["Content", "Canvas"]));
    expect(within(await openMenuOf("Content")).queryByRole("menuitem", { name: "Remove tab" })).toBeNull();
  });

  it("offline, the first removal (it makes the record) is refused before anything is asked: one sentence, nothing changes", async () => {
    resetAppState({ online: false });
    reply.views = [saved("v1", "Shelf", "table")];
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content", "Shelf"]));
    fireEvent.click(within(await openMenuOf("Content")).getByRole("menuitem", { name: "Remove tab" }));
    await waitFor(() => expect(toasts).toEqual(["Removing the tab needs a connection."]));
    expect(confirm).not.toHaveBeenCalled();
    expect(writes.create).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("an existing note (no record): 「內容」 moves off the front (owner 2026-11-23); the first move makes its record, shown, at its new place", async () => {
    reply.views = [saved("a", "A", "table", { pin_order: 0 }), saved("b", "B", "table", { pin_order: 1 })];
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content", "A", "B"]));
    const menu = await openMenuOf("Content");
    expect(within(menu).getByRole("menuitem", { name: "Move left" })).toBeDisabled();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Move right" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
    // Not hidden, under the English word, at place 1; the table after it moves on to 2. A keeps 0. Nothing is asked.
    expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, { name: "Content", layout: "content", visible_fields: [], pin_order: 1 }, "Moving the Content tab the first time needs a connection.");
    await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "b", { pin_order: 2 }));
    expect(writes.update).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(ZH_TW_LATE["Moving the Content tab the first time needs a connection."]).toBe("第一次移動「內容」分頁需要連線。");
  });

  it("moving another tab in front of 「內容」 also makes its record; a move behind it does not", async () => {
    reply.views = [saved("a", "A", "table", { pin_order: 0 }), saved("b", "B", "table", { pin_order: 1 })];
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content", "A", "B"]));
    fireEvent.click(within(await openMenuOf("B")).getByRole("menuitem", { name: "Move left" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(writes.create).not.toHaveBeenCalled();
    expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "b", { pin_order: 0 });
    expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "a", { pin_order: 1 });
    cleanup(); resetOwnerViews(); writes.update.mockClear();
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content", "A", "B"]));
    fireEvent.click(within(await openMenuOf("A")).getByRole("menuitem", { name: "Move left" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledWith({ kind: "node", id: NODE }, expect.objectContaining({ layout: "content", pin_order: 1 }), expect.any(String)));
    expect((writes.create.mock.calls[0] as unknown[])[1]).not.toHaveProperty("layout_config");
  });

  it("another device made the 「內容」 record after this page read the tabs: the move gives that record the place, no second record", async () => {
    reply.views = [saved("a", "A", "table", { pin_order: 0 }), saved("b", "B", "table", { pin_order: 1 })];
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content", "A", "B"]));
    reply.views = [...reply.views, saved("c9", "Content", "content", { pin_order: 7 })];
    fireEvent.click(within(await openMenuOf("Content")).getByRole("menuitem", { name: "Move right" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "c9", { pin_order: 1 }));
    expect(writes.create).not.toHaveBeenCalled();
  });

  it("on a tag page the list keeps its place: the next tab cannot move in front of it, and no 「內容」 record is asked for", async () => {
    reply.views = [saved("a", "A", "table", { pin_order: 0 }), saved("b", "B", "table", { pin_order: 1 })];
    renderTabs({ owner: { kind: "tag", id: NODE, name: "Books" } });
    await waitFor(() => expect(tabNames()).toHaveLength(3));
    expect(within(await openMenuOf("A")).getByRole("menuitem", { name: "Move left" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.click(within(await openMenuOf("B")).getByRole("menuitem", { name: "Move left" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(2));
    expect(writes.update).toHaveBeenCalledWith({ kind: "tag", id: NODE }, "b", { pin_order: 0 });
    expect(writes.create).not.toHaveBeenCalled();
  });

  it("offline, the first move of 「內容」 (it makes the record) is refused: one sentence, no tab moves", async () => {
    resetAppState({ online: false });
    reply.views = [saved("a", "A", "table", { pin_order: 0 }), saved("b", "B", "table", { pin_order: 1 })];
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content", "A", "B"]));
    fireEvent.click(within(await openMenuOf("Content")).getByRole("menuitem", { name: "Move right" }));
    await waitFor(() => expect(toasts).toEqual(["Moving the Content tab the first time needs a connection."]));
    expect(writes.create).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
  });

  it("removing the last other tab while 「內容」 is hidden: one request, nothing is selected before the write, and the page lands on 「內容」 once the server shows it again", async () => {
    reply.views = [saved("h1", "Handwriting", "handwriting"), hiddenRecord()];
    // The server's guarantee (services/functionRefs keepContentTabShowing): without another view record, 「內容」 is not hidden.
    writes.remove.mockImplementationOnce(async () => { reply.views = reply.views.filter((v) => (v as { id: string }).id !== "h1").map((v) => ((v as { layout: string }).layout === "content" ? { ...(v as object), layout_config: {} } : v)); });
    const selected: string[] = [];
    function Page() {
      const [key, setKey] = useState("h1");
      return <ViewTabs owner={{ kind: "node", id: NODE, name: "Reading list" }} activeKey={key} earnsWhiteboard={false} canManage fields={[]} onSelect={(next) => { selected.push(next); setKey(next); }} />;
    }
    render(<Page />);
    await waitFor(() => expect(tabNames()).toEqual(["Handwriting"]));
    fireEvent.click(within(await openMenuOf("Handwriting")).getByRole("menuitem", { name: "Delete view" }));
    await waitFor(() => expect(tabNames()).toEqual(["Content"]));
    await waitFor(() => expect(selected).toEqual(["content"]));
    expect(writes.remove).toHaveBeenCalledTimes(1);
    expect(writes.update).not.toHaveBeenCalled(); // no second request from the row
    expect(tab("Content")).toHaveAttribute("aria-selected", "true");
    expect(toasts).toEqual([]);
  });

  it("＋ → 「內容」: the tab is opened only once the write was accepted; a refused one opens nothing", async () => {
    reply.views = [saved("v1", "Shelf", "table"), hiddenRecord()];
    renderTabs({ activeKey: "v1" });
    await waitFor(() => expect(tabNames()).toEqual(["Shelf"]));
    writes.update.mockRejectedValueOnce(new Error("refused"));
    const panel = await openAdd();
    fireEvent.click(within(panel).getByRole("button", { name: "Content" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("declining the question changes nothing; removing the open 「內容」 moves the page to the tab it opens on", async () => {
    reply.views = [saved("v1", "Shelf", "table")];
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content", "Shelf"]));
    confirm.mockResolvedValueOnce(false);
    fireEvent.click(within(await openMenuOf("Content")).getByRole("menuitem", { name: "Remove tab" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(writes.create).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(within(await openMenuOf("Content")).getByRole("menuitem", { name: "Remove tab" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledTimes(1));
    expect(onSelect).toHaveBeenCalledWith("v1");
  });

  it("a note whose only tab is 「內容」 cannot remove it (no menu), and a read-only member has no removal anywhere", async () => {
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Content"]));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(tab("Content"));
    expect(within(screen.getByRole("menu")).queryByRole("menuitem", { name: "Remove tab" })).toBeNull();
  });

  it.each([["wide", false], ["phone", true]])("%s: read-only members get no remove and no ＋, even with 「內容」 hidden", async (_name, phone) => {
    setPhoneLayout(phone);
    try {
      reply.views = [saved("v1", "Shelf", "table"), hiddenRecord()];
      renderTabs({ canManage: false });
      await waitFor(() => expect(tabNames()).toEqual(["Shelf"]));
      expect(screen.queryByRole("button", { name: "Add a view" })).toBeNull();
      fireEvent.contextMenu(tab("Shelf"));
      const items = screen.queryByRole("menu") ? within(screen.getByRole("menu")).queryAllByRole("menuitem").map((i) => i.textContent) : [];
      expect(items.filter((text) => /Remove|Delete|Rename|Move/.test(text ?? ""))).toEqual([]);
    } finally { clearPhoneLayout(); }
  });

  it("a record that says hidden leaves 「內容」 out; the first tab showing is first; 「＋」 lists 「內容」 first and choosing it shows it again, last", async () => {
    reply.views = [saved("v1", "Shelf", "table"), saved("v2", "Month", "calendar", { pin_order: 2 }), hiddenRecord()];
    renderTabs({ activeKey: "v1" });
    await waitFor(() => expect(tabNames()).toEqual(["Shelf", "Month"]));
    const panel = await openAdd();
    expect(within(panel).getAllByRole("button")[0]!.textContent).toBe("Content");
    fireEvent.click(within(panel).getByRole("button", { name: "Content" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledTimes(1));
    // The hidden flag goes by itself (another device's other settings are kept) and the tab takes the place after the last one.
    expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "c1", { layout_config_patch: { hidden: null }, pin_order: 3 });
    expect(writes.create).not.toHaveBeenCalled();
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("content"));
  });

  it("a note whose 「內容」 shows is not offered it in 「＋」", async () => {
    reply.views = [saved("v1", "Shelf", "table"), hiddenRecord({ layout_config: {}, pin_order: 1 })];
    renderTabs();
    await waitFor(() => expect(tabNames()).toEqual(["Shelf", "Content"]));
    const panel = await openAdd();
    expect(within(panel).queryByRole("button", { name: "Content" })).toBeNull();
  });

  it("with a record, 「內容」 is a tab like the others: it moves, and removing it only sets the flag", async () => {
    reply.views = [saved("v1", "Shelf", "table"), hiddenRecord({ layout_config: {}, pin_order: 1 })];
    renderTabs({ activeKey: "content" });
    await waitFor(() => expect(tabNames()).toEqual(["Shelf", "Content"]));
    const menu = await openMenuOf("Content");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(expect.arrayContaining(["Move left", "Remove tab"]));
    // 「內容」 keeps its name: the question, 「＋」 and the removal all call it that.
    expect(within(menu).queryByRole("menuitem", { name: "Rename" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Move left" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "c1", { pin_order: 0 }));
    fireEvent.click(within(await openMenuOf("Content")).getByRole("menuitem", { name: "Remove tab" }));
    await waitFor(() => expect(writes.update).toHaveBeenCalledWith({ kind: "node", id: NODE }, "c1", { layout_config_patch: { hidden: true } }));
    expect(writes.remove).not.toHaveBeenCalled();
  });

  it("an open 「內容」 that a record hides (here or on another device) falls back to the first tab showing, not to 「內容」", async () => {
    reply.views = [saved("v1", "Shelf", "table"), hiddenRecord()];
    renderTabs({ activeKey: "content" });
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("v1"));
    expect(onSelect).not.toHaveBeenCalledWith("content");
  });

  it("the same row serves the strip, the phone's row and the whiteboard drawer's list", async () => {
    for (const phone of [false, true]) {
      setPhoneLayout(phone);
      try {
        reply.views = [saved("v1", "Shelf", "table"), hiddenRecord()];
        const { unmount } = render(<div className={phone ? "phone-view-tabs" : "center-lens-bar"}>
          <ViewTabs owner={{ kind: "node", id: NODE, name: "Reading list" }} activeKey="v1" earnsWhiteboard={false} canManage fields={[]} onSelect={onSelect} /></div>);
        await waitFor(() => expect(tabNames()).toEqual(["Shelf"]));
        expect((await openAdd())).toBeInTheDocument();
        unmount();
        resetOwnerViews();
      } finally { clearPhoneLayout(); }
    }
    // Where NotesWorkspace draws it: the strip, the phone's row and the board drawer's sheet are all this component.
    const source = readFileSync(join(__dirname, "../components/workspace/NotesWorkspace.tsx"), "utf8");
    expect(source.match(/<ViewTabs /g)).toHaveLength(3);
  });
});
