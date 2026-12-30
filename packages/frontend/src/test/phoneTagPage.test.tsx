// A phone's tag page: one top row (back, the tag's views, ＋, search, ⋯), the title, the description, one line of
// field names, the notes. What the computer's title row and functions row hold is in ⋯.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { loadQuickAddRow } from "../components/collections";
import TagPage from "../components/tagPage/TagPage";
import { ViewStripProvider } from "../components/viewTabs";
import NotesWorkspace from "../components/workspace/NotesWorkspace";
import { api, noWorkspaceData, type ContentNode, type Tag } from "../lib/api";
import { resetAppState } from "../lib/appStore";
import { resetOwnerViews } from "../lib/ownerViews";
import { clearPhoneLayout, setPhoneLayout } from "./phoneMedia";

vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), getPendingWrites: vi.fn(async () => []) }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));

const ID = "00000000-0000-4000-8000-00000000b001";
const book = { id: ID, name: "書籍", schema_fields: [{ name: "status", label: "狀態", type: "text" }, { name: "year", label: "年份", type: "number" }], schema_behaviour: {} } as unknown as Tag;
const bare = { ...book, schema_fields: [] } as unknown as Tag;
const note = (title: string, attrs: Record<string, string>): ContentNode =>
  ({ id: title, title, slug: title, markdown: "", node_type: "content", source_type: "manual", class_tag_ids: [ID], attrs, updated_at: "2026-10-05T04:00:00Z" }) as unknown as ContentNode;

// The add row is loaded when first shown; its file is read here so that no test waits for the disk.
beforeAll(async () => { await loadQuickAddRow(); }, 60_000);
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  resetAppState({ data: { ...noWorkspaceData, actor_role: "admin", actor_is_owner: true, workspace: { ...noWorkspaceData.workspace, modules: ["skills"], modules_to_confirm: [] } }, online: true });
  resetOwnerViews();
  setPhoneLayout(true);
  vi.mocked(api).mockReset().mockImplementation(async (path) => {
    if (path.endsWith("/views")) return { views: [] } as never;
    if (path === "/api/tags") return [{ id: ID, schema_fields: book.schema_fields, schema_behaviour: {} }] as never;
    return {} as never;
  });
});
afterEach(() => { cleanup(); clearPhoneLayout(); });

/** The page as the phone shell hosts it: no title strip, the top bar holds the "more" slot (not yet drawn here). */
const SchemaLens = (props: ComponentProps<typeof TagPage>) => (
  <ViewStripProvider value={{ present: false, moreOnly: true, tools: null, more: document.body }}><TagPage {...props} /></ViewStripProvider>
);

describe("phone tag page", () => {
  it("the top row is the shared page head: back, the tag's views and ＋, search, and the page's ⋯ slot; no second bar", async () => {
    const tab = { mode: "notes", setMode: vi.fn(), notesView: "editor", setNotesView: vi.fn(), viewTab: null, setOverviewMobileTab: vi.fn() };
    const goBack = vi.fn();
    const { container } = render(
      <NotesWorkspace sidebar={null} center={<div />} inspector={null} mobileTab="edit" onCloseInfo={vi.fn()} ui={tab as never}
        nav={{ goBack, canGoBack: true, setLens: vi.fn(), selectTab: vi.fn(), openBoardId: null, selectedNode: null, selectedTag: book, pageNode: null, pageTag: book }}
        panes={{ inspectorOpen: true, focusMode: false, showInspector: vi.fn() }}
        noteActions={{ exportNote: async () => true, copyMarkdown: async () => true, exportBusy: false, inspectorToggle: { pressed: false, onToggle: vi.fn() } }}
        nodeVersions={[]} welcomeActions={{ refresh: async () => {}, create: async () => null, openDailyNote: async () => {} }} />,
    );
    const head = container.querySelector(".phone-page-head") as HTMLElement;
    expect(head).not.toBeNull();
    expect(container.querySelector(".overview-mobile-tabs")).toBeNull();
    expect(container.querySelector(".phone-view-tabs")).toBeNull();
    expect(within(head).getAllByRole("tab").map((t) => t.textContent?.trim())).toEqual(["List"]);
    expect(await within(head).findByRole("button", { name: "Add a view" })).toBeInTheDocument();
    expect(within(head).getByRole("button", { name: "Search" })).toBeInTheDocument();
    expect(head.querySelector(".phone-page-head__slot")).not.toBeNull();
    fireEvent.click(within(head).getByRole("button", { name: "Back" }));
    expect(goBack).toHaveBeenCalled();
  });

  it("⋯ holds pin, rename, export, hide, merge and delete; rename edits the title in place", () => {
    render(<SchemaLens tag={book} online canManage allTags={[book]} nodes={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Tag actions" }));
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent?.trim());
    expect(items).toEqual(["Pin tag", "Rename", "Move under another tag…", "Export tag", "Hide tag", "Merge into…", "Delete tag"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByDisplayValue("書籍")).toBeInTheDocument();
  });

  it("the functions row is not on the page until ⋯ 「Functions」 asks for it", () => {
    const withSkill = { ...book, schema_extends: ["skill-tag"], effective_modules: ["skills"], functions: [{ id: "skills", source_tag_id: "skill-tag", ref_id: "ref-skills" }] } as unknown as Tag;
    render(<SchemaLens tag={withSkill} online canManage allTags={[withSkill]} nodes={[]} />);
    expect(screen.queryByRole("group", { name: "Functions" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tag actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Functions" }));
    expect(screen.getByRole("group", { name: "Functions" })).toBeInTheDocument();
  });

  it("with fields: their names, then ＋ alone; without: 「＋ Fields」; without a description: 「Description」", () => {
    const { unmount } = render(<SchemaLens tag={book} online canManage allTags={[book]} nodes={[]} />);
    const row = screen.getByRole("group", { name: "Fields" });
    expect(row).toHaveTextContent("狀態");
    expect(within(row).getByRole("button", { name: "Add field" }).textContent).toBe("");
    unmount();
    render(<SchemaLens tag={bare} online canManage allTags={[bare]} nodes={[]} />);
    expect(screen.getByRole("button", { name: "Add field" }).textContent).toBe("Fields");
  });

  it("a table or board tab keeps the title and ⋯, without the description, fields or list", () => {
    render(<SchemaLens headOnly tag={book} online canManage allTags={[book]} nodes={[note("Dune", {})]} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("書籍");
    expect(screen.getByRole("button", { name: "Tag actions" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Fields" })).toBeNull();
    expect(screen.queryByRole("listitem")).toBeNull();
  });

  it("lists the notes under their count, each with its values", () => {
    render(<SchemaLens tag={book} online canManage allTags={[book]} nodes={[note("Dune", { status: "在讀", year: "2004" })]} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("1 in this tag");
    const row = screen.getByRole("listitem");
    expect(row.querySelector(".tag-member-values")!.textContent).toBe("在讀 · 2004");
    expect(row.querySelector(".tag-member-when")!.textContent).not.toBe("");
  });

  it("with no note: one sentence and 「Add a note」, which takes a title and makes a note carrying the tag", async () => {
    render(<SchemaLens tag={book} online canManage allTags={[book]} nodes={[]} />);
    expect(screen.getByText("No notes use this tag yet.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Add a note" }));
    const input = screen.getByRole("textbox", { name: /Add a new note to/ });
    fireEvent.change(input, { target: { value: "Dune" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(vi.mocked(api).mock.calls.some(([path, init]) => path === "/api/nodes" && init?.method === "POST")).toBe(true));
    const [, init] = vi.mocked(api).mock.calls.find(([path, options]) => path === "/api/nodes" && options?.method === "POST")!;
    expect(JSON.parse(init!.body as string)).toMatchObject({ title: "Dune", tag_ids: [ID] });
  });

  it("someone who may not manage the tag gets no rename or add-field", () => {
    render(<SchemaLens tag={book} online allTags={[book]} nodes={[]} />);
    expect(screen.queryByRole("button", { name: "Add field" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tag actions" }));
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
  });
});
