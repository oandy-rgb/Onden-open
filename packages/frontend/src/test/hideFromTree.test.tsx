// @vitest-environment jsdom
// 「從樹上隱藏」: a note a person takes off their own tree (lib/hiddenFromTree), and the ways back.
import "./helpers/offlineNetwork";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContextMenu from "../components/ContextMenu";
import OverviewSidebar from "../components/OverviewSidebar";
import { sidebarGroups } from "./fixtures/sidebarGroups";
import { putBackOnTree } from "../components/putBackOnTree";
import type { ContentNode } from "../lib/api";
import { getAppState, resetAppState, setData } from "../lib/appStore";
import { accountPrefWriter, noteActionsFor, reads } from "../lib/data";
import { listedInTreeOf } from "../lib/featureNotes";
import { hiddenNoteIds, setHiddenFromTree, useHiddenNoteIds } from "../lib/hiddenFromTree";
import { setLocalePref } from "../lib/i18n";
import { refreshSpaces, resetSpacesForTest } from "../lib/spaces";
import { useHiddenNotes } from "../modules/spacepage/HiddenNotes";
import { ownerData } from "./ownerData";

const FOLDER = "aaaaaaaa-0000-4000-8000-000000000001";
const CHILD = "aaaaaaaa-0000-4000-8000-000000000002";
const GRAND = "aaaaaaaa-0000-4000-8000-000000000003";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000004";
const SPACE = "bbbbbbbb-0000-4000-8000-000000000001";
const note = (id: string, title: string, extra: Partial<ContentNode> = {}) =>
  ({ id, title, slug: title, node_type: "content", source_type: "manual", space_id: SPACE, ...extra }) as ContentNode;
const NOTES = [note(FOLDER, "Club"), note(CHILD, "Minutes", { parent_id: FOLDER }), note(GRAND, "May", { parent_id: CHILD }), note(OTHER, "Other")];
const listed = (nodes: ContentNode[], hidden: string[]) =>
  nodes.filter(listedInTreeOf({ nodes, tags: [], spaces: [], hidden: new Set(hidden) })).map((n) => n.title);

beforeEach(() => {
  setLocalePref("en");
  resetAppState({ data: { ...ownerData, nodes: NOTES } });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup(); resetSpacesForTest(); resetAppState();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear();
});

describe("what the tree lists", () => {
  it("leaves out a hidden note with everything under it, and nothing else", () => {
    expect(listed(NOTES, [])).toEqual(["Club", "Minutes", "May", "Other"]);
    expect(listed(NOTES, [FOLDER])).toEqual(["Other"]);
    expect(listed(NOTES, [CHILD])).toEqual(["Club", "Other"]);
  });
  it("follows a note that moves: in under a hidden one it goes, out again it comes back", () => {
    const moved = NOTES.map((n) => n.id === CHILD ? { ...n, parent_id: null } : n.id === OTHER ? { ...n, parent_id: FOLDER } : n);
    expect(listed(moved, [FOLDER])).toEqual(["Minutes", "May"]);
  });
  it("lists everything again once the mark names a note that is not here", () => {
    expect(listed(NOTES, ["cccccccc-0000-4000-8000-000000000009"])).toHaveLength(4);
  });
});

describe("the note's menu", () => {
  const menu = { kind: "sidebar-node" as const, nodeId: FOLDER, x: 1, y: 1 };
  it("hides the note, says so, and Undo puts it back", () => {
    render(<ContextMenu menu={menu} onClose={() => {}} onSelectNode={() => {}} onStartRename={() => {}} onCreateAt={() => {}} />);
    act(() => { fireEvent.click(screen.getByRole("menuitem", { name: "Hide from the tree" })); });
    expect([...hiddenNoteIds()]).toEqual([FOLDER]);
    const toast = getAppState().toasts.at(-1)!;
    expect(toast.action?.label).toBe("Undo");
    act(() => toast.action!.onClick());
    expect([...hiddenNoteIds()]).toEqual([]);
  });

  it("offers to put back only the note that was hidden, to a viewer too", () => {
    const offers = (node: ContentNode, hiddenFromTree: boolean) => {
      const actions = noteActionsFor(node, { canEdit: false, online: false, hiddenFromTree });
      return [actions.has("hide-from-tree"), actions.has("put-back-on-tree")];
    };
    expect(offers(NOTES[0]!, false)).toEqual([true, false]);
    expect(offers(NOTES[0]!, true)).toEqual([false, true]);
    expect(offers(note(OTHER, "Tag", { node_type: "class_tag" }), false)).toEqual([false, false]);
  });

  it("says when a note put back is still under a hidden one", () => {
    setHiddenFromTree(FOLDER, true); setHiddenFromTree(CHILD, true);
    act(() => putBackOnTree(CHILD));
    expect(getAppState().toasts.at(-1)?.message).toContain("Club");
  });
});

describe("kept for the account", () => {
  it("merges with what another device hid, and a note put back stays put back", async () => {
    let held: unknown = { [OTHER]: { hidden: true, at: 10 }, [FOLDER]: { hidden: true, at: 10 } };
    vi.spyOn(reads.people, "myPref").mockImplementation(async () => ({ value: held }) as never);
    vi.spyOn(accountPrefWriter, "save").mockImplementation(async (_key, body) => { held = body.value; return undefined; });
    setHiddenFromTree(CHILD, true);
    setHiddenFromTree(FOLDER, false);
    // Showing the list asks the account again.
    renderHook(() => useHiddenNoteIds());
    await act(async () => {});
    expect([...hiddenNoteIds()].sort()).toEqual([CHILD, OTHER].sort());
  });

  it("lists on the space page only the chosen notes of that space that are here", () => {
    setData({ ...ownerData, nodes: [...NOTES, note("aaaaaaaa-0000-4000-8000-000000000005", "Gone", { deleted_at: "2026-01-01" })] });
    for (const id of [FOLDER, "aaaaaaaa-0000-4000-8000-000000000005", "cccccccc-0000-4000-8000-000000000009"]) setHiddenFromTree(id, true);
    const { result } = renderHook(() => useHiddenNotes([{ id: SPACE, kind: "shared" } as never], { id: SPACE, kind: "shared" } as never));
    expect(result.current.map((n) => n.title)).toEqual(["Club"]);
  });
});

describe("the sidebar with hidden notes", () => {
  const space = (id: string, kind: "personal" | "shared", role: string) => ({ id, name: kind, kind, my_role: role });
  async function sidebar(spaces: unknown[], data: Partial<typeof ownerData>) {
    vi.spyOn(reads.people, "spaces").mockResolvedValue({ spaces } as never);
    resetAppState({ data: { ...ownerData, ...data }, online: true });
    await refreshSpaces();
    const view = render(<OverviewSidebar {...sidebarGroups({ tree: { expandedGroups: new Set([FOLDER]) } })} />);
    await act(async () => {});
    return view;
  }

  it("keeps the heading that opens a read-only space whose every note is hidden, with no way to write there", async () => {
    setHiddenFromTree(OTHER, true);
    const { container } = await sidebar([space(SPACE, "shared", "viewer")], { nodes: [note(OTHER, "Other")] });
    expect(container.querySelector(".sb-space-heading__open")).not.toBeNull();
    expect(container.querySelector(".sb-space-none")).toBeNull();
  });

  it("draws no shortcut row to a hidden note", async () => {
    setHiddenFromTree(OTHER, true);
    await sidebar([], {
      nodes: [note(FOLDER, "Club"), note(OTHER, "Other"), note(CHILD, "Seen")],
      pointers: [OTHER, CHILD].map((target_id) => ({ id: `p-${target_id}`, target_id, parent_id: FOLDER, node_type: "pointer" })) as never,
    });
    expect(screen.queryByTitle("Shortcut to “Other”")).toBeNull();
    expect(screen.getByTitle("Shortcut to “Seen”")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Club/ })).toBeInTheDocument();
  });

  it("still lists the notes while the spaces are not known", async () => {
    setHiddenFromTree(OTHER, true);
    vi.spyOn(reads.people, "spaces").mockRejectedValue(new Error("offline"));
    resetAppState({ data: { ...ownerData, nodes: NOTES } });
    render(<OverviewSidebar {...sidebarGroups()} />);
    await act(async () => {});
    expect(screen.getByRole("button", { name: /Club/ })).toBeInTheDocument();
  });
});
