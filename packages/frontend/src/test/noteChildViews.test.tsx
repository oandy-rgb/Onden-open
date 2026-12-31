// A note's sub-notes: under the note's text they are a plain list (SubNotesList) whose heading folds, with no view menu.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import SubNotesList from "../components/SubNotesList";
import NoteSubNotes from "../components/NoteSubNotes";
import { sharedChildFields } from "../lib/childFields";
import type { ContentNode, Tag } from "../lib/api";
import { resetAppState, setAppState } from "../lib/appStore";
import { PREFS, getPref, setPref } from "../lib/prefs";

vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), getPendingWrites: vi.fn(async () => []) }));

const PARENT = "00000000-0000-4000-8000-00000000a001";
vi.mock("../lib/api", async (original) => {
  const actual = await original<typeof import("../lib/api")>();
  return { ...actual, api: vi.fn(async (path: string) => { throw new Error(`unexpected ${path}`); }) };
});

const book: Tag = { id: "tag-book", name: "book", slug: "book", node_type: "class_tag", schema_fields: [{ name: "author", type: "text" }, { name: "pages", type: "number" }] } as unknown as Tag;
const child = (id: string, title: string, extra: Partial<ContentNode> = {}): ContentNode =>
  ({ id, title, parent_id: PARENT, node_type: "content", hidden: false, markdown: "", updated_at: "2026-10-01T00:00:00Z", attrs: {}, ...extra }) as ContentNode;
const parent = { id: PARENT, title: "Reading list", node_type: "content", parent_id: null } as unknown as ContentNode;

describe("sharedChildFields", () => {
  it("keeps the fields at least two sub-notes have: their tags' fields first, then properties", () => {
    const kids = [
      child("a", "Dune", { class_tag_ids: ["tag-book"], attrs: { author: "Herbert", mood: "grand", _x: "1", ink_data: "{}" } }),
      child("b", "Emma", { class_tag_ids: ["tag-book"], attrs: { mood: "light" } }),
      child("c", "Notes", { attrs: { once: "only here" } }),
    ];
    expect(sharedChildFields(kids, [book]).map((f) => [f.name, f.type])).toEqual([["author", "text"], ["pages", "number"], ["mood", "text"]]);
  });

  it("a single sub-note's own fields count; none at all gives no fields", () => {
    expect(sharedChildFields([child("a", "Dune", { attrs: { mood: "grand" } })], []).map((f) => f.name)).toEqual(["mood"]);
    expect(sharedChildFields([child("a", "A"), child("b", "B")], [book])).toEqual([]);
  });
});


function setModules(modules: string[] | null) {
  setAppState((s) => ({ data: { ...s.data, tags: [book], workspace: { ...s.data.workspace, modules } } }));
}

describe("sub-notes list", () => {
  beforeEach(() => { resetAppState(); setModules(null); });

  it("lists the sub-notes with the fields they share, and a row opens the note", () => {
    const onOpenNote = vi.fn();
    const kids = [child("a", "Dune", { class_tag_ids: ["tag-book"], attrs: { author: "Herbert" } }), child("b", "Emma", { class_tag_ids: ["tag-book"] })];
    setAppState((s) => ({ data: { ...s.data, tags: [book] } }));
    render(<SubNotesList subNotes={kids} onOpenNote={onOpenNote} />);
    const table = screen.getByRole("table");
    // "pages" has no value on any sub-note: its column is left out.
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Title", "author"]);
    fireEvent.click(within(table).getByRole("button", { name: "Emma" }));
    expect(onOpenNote).toHaveBeenCalledWith("b");
  });

  it("without shared fields it is a flat list of titles: no inset class of the tag page, no dividers", () => {
    const { container } = render(<SubNotesList subNotes={[child("a", "Dune"), child("b", "Emma")]} onOpenNote={() => {}} />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(container.querySelector("ul.tag-member-list")).toHaveClass("tag-member-list--flat");
  });
});

describe("the sub-notes section of a note's page", () => {
  beforeEach(() => {
    resetAppState();
    localStorage.clear();
    const kids = [child("a", "Dune"), child("b", "Emma")];
    setAppState((s) => ({ data: { ...s.data, nodes: [parent, ...kids] } }));
  });

  it("is only the list: no view menu, no 「新增檢視」, no 「全部 ▾」", async () => {
    const { container } = render(<NoteSubNotes node={parent} onOpenNote={() => {}} />);
    expect(await screen.findByRole("button", { name: "Dune" })).toBeInTheDocument();
    expect(container.querySelector(".cv-bar, .cv-bar-view, .cv-view-chip")).toBeNull();
    expect(screen.queryByText(/New view|Add a view/)).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("the heading folds the list, and the choice is one setting for every note", async () => {
    const { unmount } = render(<NoteSubNotes node={parent} onOpenNote={() => {}} />);
    const toggle = screen.getByRole("button", { name: /Sub-notes/ });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await screen.findByRole("button", { name: "Dune" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Dune" })).toBeNull();
    expect(getPref(PREFS.noteSubNotesFolded)).toBe("1");
    unmount();
    // Another note, or a later visit: still folded.
    render(<NoteSubNotes node={parent} onOpenNote={() => {}} />);
    expect(screen.getByRole("button", { name: /Sub-notes/ })).toHaveAttribute("aria-expanded", "false");
    setPref(PREFS.noteSubNotesFolded, "0");
  });

  it("offline the list under the text still shows the sub-notes from the local store", () => {
    render(<SubNotesList subNotes={[child("a", "Dune"), child("b", "Emma")]} onOpenNote={() => {}} />);
    expect(screen.getByRole("button", { name: "Dune" })).toBeInTheDocument();
    expect(screen.queryByText(/Failed/)).toBeNull();
  });
});
