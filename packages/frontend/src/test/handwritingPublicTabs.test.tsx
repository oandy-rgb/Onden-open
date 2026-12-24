// The question before a change to a note's tabs would put its handwritten pages on the public site
// (lib/handwritingPublic): asked for a drag, the menu's move and a removal, only when something newly becomes public.
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { blankPageRecord, encodeInk, noteDoc, type InkDocument } from "@onden/markdown/ink";
import { encodeNotePages } from "@onden/markdown/note-pages";
import { encodePageText } from "@onden/markdown/page-text";
import { ViewTabs } from "../components/viewTabs";
import { reads } from "../lib/data";
import { resetAppState, setData } from "../lib/appStore";
import { resetOwnerViews } from "../lib/ownerViews";

vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), getPendingWrites: vi.fn(async () => []) }));
const writes = vi.hoisted(() => ({ create: vi.fn(async () => "new-id" as string | null), update: vi.fn(async () => ({ status: "ok" })), remove: vi.fn(async () => {}) }));
vi.mock("../lib/data/domainWriters", async (load) => ({ ...await load<typeof import("../lib/data/domainWriters")>(), viewWriter: writes, canvasWriter: { setListed: vi.fn(async () => {}) } }));
const confirm = vi.hoisted(() => vi.fn(async (_message: string) => true));
vi.mock("../components/ConfirmDialog", async (load) => ({ ...await load<typeof import("../components/ConfirmDialog")>(), confirmDialog: confirm }));

const NODE = "00000000-0000-4000-8000-00000000a001";
const reply = vi.hoisted(() => ({ views: [] as unknown[] }));
vi.mock("../lib/api", async (original) => ({
  ...await original<typeof import("../lib/api")>(),
  api: vi.fn(async () => ({ views: reply.views, content_tab_removable: true })),
}));

const saved = (id: string, name: string, layout: string, pin_order: number, layout_config: Record<string, unknown> = {}) =>
  ({ id, node_id: NODE, name, layout, filters: [], sorts: [], group_by: null, visible_fields: [], layout_config, pin_order });
const CONTENT = saved("c", "Content", "content", 0);
const HAND = saved("h", "Ink", "handwriting", 1);

const KEY = "blank1";
const stroke: InkDocument = { version: 1, erased: {}, page: { width: 1000 }, strokes: [{ id: "s", color: "#15130d", size: 4, toolId: "pen", points: [[10, 10], [90, 40]] }] };
const pageWith = (doc?: InkDocument) => encodeInk(noteDoc({ version: 1, carrier: true, order: [KEY], pages: { [KEY]: { ...blankPageRecord(KEY), ...(doc ? { doc } : {}) } } })!);
const stored: Record<string, string | null> = {};
let carries: ReturnType<typeof vi.spyOn>;
let serverInk: ReturnType<typeof vi.spyOn>;
const boxes = (text: string) => encodePageText({ v: 1, pages: { [KEY]: { boxes: [{ id: "t", x: 10, y: 10, w: 200, text, size: 22, color: "#000000", align: "left", updated_at: "" }] } } });
const PUBLIC = /handwritten pages public/;

beforeEach(() => {
  resetAppState(); resetOwnerViews(); localStorage.clear();
  for (const fn of [writes.create, writes.update, writes.remove, confirm]) fn.mockClear();
  Object.assign(stored, {
    ink_data: null, pdf_url: null, page_text: null, note_ink: pageWith(stroke),
    note_pages: encodeNotePages({ version: 1, runs: [{ id: KEY, kind: "blank" }] }),
  });
  vi.spyOn(reads.notes, "attributeValues").mockImplementation(async () => ({ ...stored }) as never);
  carries = vi.spyOn(reads.modules.website, "noteSiteCarries").mockResolvedValue({ carries: true });
  serverInk = vi.spyOn(reads.notes, "listedInk").mockImplementation(async () => ({ pages: stored.note_pages!, ink: stored.note_ink! }));
  reply.views = [CONTENT, HAND];
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function row(earnsWhiteboard = false) {
  render(<ViewTabs owner={{ kind: "node", id: NODE, name: "n" }} activeKey="content" earnsWhiteboard={earnsWhiteboard} canManage fields={[]} onSelect={() => {}} />);
  await waitFor(() => screen.getByRole("tab", { name: "Ink" }));
}
const tab = (name: string) => screen.getByRole("tab", { name });
function drag(from: string, to: string) {
  const data = { setData: vi.fn(), effectAllowed: "" };
  fireEvent.dragStart(tab(from), { dataTransfer: data });
  fireEvent.dragOver(tab(to), { dataTransfer: data });
  fireEvent.drop(tab(to), { dataTransfer: data });
}
async function menu(on: string, item: string) {
  fireEvent.contextMenu(tab(on));
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}
const moved = () => waitFor(() => expect(writes.update).toHaveBeenCalled());

describe("a tab change that would make handwritten pages public asks first", () => {
  it.each([
    ["dragging", () => drag("Ink", "Content")],
    ["the menu's Move left", () => menu("Ink", "Move left")],
    ["the menu's Move right on 「內容」", () => menu("Content", "Move right")],
  ])("%s: asks, and moves only on yes", async (_name, act) => {
    await row();
    confirm.mockResolvedValueOnce(false);
    await act();
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(PUBLIC), expect.anything()));
    expect(writes.update).not.toHaveBeenCalled();
    await act();
    await moved();
  });

  it("removing 「內容」 says it in the same question", async () => {
    await row();
    confirm.mockResolvedValueOnce(false);
    await menu("Content", "Remove tab");
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]![0]).toMatch(/The text is still there.*handwritten pages public/);
    expect(writes.update).not.toHaveBeenCalled();
  });

  it("removing a view that stood in front of 「手寫」 says it too", async () => {
    reply.views = [saved("t", "Shelf", "table", 0), saved("h", "Ink", "handwriting", 1), saved("c", "Content", "content", 2, { hidden: true })];
    await row();
    await menu("Shelf", "Delete view");
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(PUBLIC), expect.anything()));
  });

  it("words in a text box on an undrawn page count: a quoted area draws them", async () => {
    stored.note_ink = pageWith();
    stored.page_text = boxes("secret");
    await row();
    drag("Ink", "Content");
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(PUBLIC), expect.anything()));
  });

  it("when this device can't say the pages are empty (not synced, offline), asks", async () => {
    stored.note_ink = null;
    serverInk.mockResolvedValue(null);
    carries.mockRejectedValue(new Error("offline"));
    await row();
    drag("Ink", "Content");
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Can't check right now/), expect.anything()));
  });

  it("strokes the server holds and this device does not yet count", async () => {
    const held = stored.note_ink!;
    stored.note_ink = null;
    serverInk.mockResolvedValue({ pages: stored.note_pages!, ink: held });
    await row();
    drag("Ink", "Content");
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(PUBLIC), expect.anything()));
  });

  it("a board with cards and no record kept the pages private: removing it asks", async () => {
    setData((data) => ({ ...data, canvas_memberships: [{ canvas_id: NODE, canvas_title: "n", node_id: "card" }] }));
    reply.views = [saved("h", "Ink", "handwriting", 0), saved("c", "Content", "content", 1)];
    await row(true);
    confirm.mockResolvedValueOnce(false);
    await menu("Canvas", "Remove tab");
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(PUBLIC), expect.anything()));
    expect(writes.create).not.toHaveBeenCalled();
  });

  it("renaming that board stores it where it stands (no place named: the server keeps it in front), so nothing to ask", async () => {
    setData((data) => ({ ...data, canvas_memberships: [{ canvas_id: NODE, canvas_title: "n", node_id: "card" }] }));
    reply.views = [saved("h", "Ink", "handwriting", 0), saved("c", "Content", "content", 1)];
    await row(true);
    await menu("Canvas", "Rename");
    const field = await screen.findByRole("textbox");
    fireEvent.change(field, { target: { value: "Zoo" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(writes.create).toHaveBeenCalled());
    expect((writes.create.mock.calls[0] as unknown[])[1]).not.toHaveProperty("pin_order");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("when the site can't be asked, asks", async () => {
    carries.mockRejectedValue(new Error("offline"));
    await row();
    drag("Ink", "Content");
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Can't check right now/), expect.anything()));
  });

  it.each([
    ["the site does not take the note", () => { carries.mockResolvedValue({ carries: false }); }],
    ["nothing is drawn on the pages", () => { stored.note_ink = pageWith(); }],
    ["only a picture is laid on an undrawn page (the site never draws it)", () => {
      stored.note_ink = pageWith();
      stored.page_images = JSON.stringify({ v: 1, pages: { [KEY]: { images: [{ id: "i", src: "/api/media/p.png", x: 1, y: 1, w: 50, h: 50 }] } } });
    }],
    ["it is a PDF note", () => { stored.note_pages = encodeNotePages({ version: 1, runs: [{ id: KEY, kind: "blank" }, { id: "f", kind: "pdf", file: "/api/media/x.pdf", from: 1, to: null }] }); }],
    ["the handwriting is public already (an older notebook)", () => { stored.ink_data = pageWith(stroke); }],
  ])("no question when %s", async (_name, arrange) => {
    arrange();
    await row();
    drag("Ink", "Content");
    await moved();
    expect(confirm).not.toHaveBeenCalled();
  });

  // A new tab names no place: the server puts it last (backend noteTabPlacement.integration.test.ts), so there is nothing to ask.
  it("adding 「手寫」 with ＋ names no place and asks nothing", async () => {
    reply.views = [saved("t", "Shelf", "table", 0), saved("c", "Content", "content", 1)];
    render(<ViewTabs owner={{ kind: "node", id: NODE, name: "n" }} activeKey="content" earnsWhiteboard={false} canManage fields={[]} onSelect={() => {}} />);
    await waitFor(() => tab("Shelf"));
    fireEvent.click(screen.getByRole("button", { name: "Add a view" }));
    const panel = await screen.findByRole("dialog", { name: "Add a view" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Handwriting" }));
    await waitFor(() => expect(writes.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ layout: "handwriting" })));
    expect((writes.create.mock.calls[0] as unknown[])[1]).not.toHaveProperty("pin_order");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("「Make a variation…」 on 「手寫」 names no place, moves no other tab and asks nothing", async () => {
    reply.views = [saved("c", "Content", "content", 3), saved("h", "Ink", "handwriting", 4)];
    await row();
    await menu("Ink", "Make a variation…");
    await waitFor(() => expect(writes.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ layout: "handwriting" })));
    expect((writes.create.mock.calls[0] as unknown[])[1]).not.toHaveProperty("pin_order");
    expect(writes.update).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("no question for a move that leaves 「內容」 in front", async () => {
    reply.views = [CONTENT, saved("t", "Shelf", "table", 1), saved("h", "Ink", "handwriting", 2)];
    await row();
    drag("Ink", "Shelf");
    await moved();
    expect(confirm).not.toHaveBeenCalled();
  });
});
