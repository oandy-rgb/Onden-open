// @vitest-environment jsdom
// Shortcuts made visible: one reading of a note's places (lib/notePlaces) behind
// the sidebar's 「在 N 處」 mark and the info panel's 位置 list (NoteLocations),
// whose 「改成主要」 is off — with the reason written — where the placement
// rule (lib/data placementRefusal) would refuse the move; and the drop choice
// (SidebarDropChoice) with its two large buttons.
import "./helpers/offlineNetwork";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { noWorkspaceData } from "../lib/api";
import type { ContentNode, NotePointer } from "@onden/contract";
import { resetAppState } from "../lib/appStore";
import { notePlaces, shortcutCounts } from "../lib/notePlaces";
import { pins } from "../lib/data";
import NoteLocations from "../components/NoteLocations";
import OverviewSidebar from "../components/OverviewSidebar";
import SidebarDropChoice from "../components/SidebarDropChoice";
import { sidebarGroups } from "./fixtures/sidebarGroups";
import { resetSpacesForTest } from "../lib/spaces";

vi.mock("../lib/localDb", () => ({ searchNodes: vi.fn(async () => []) }));

const note = (id: string, over: Partial<ContentNode> = {}): ContentNode => ({
  id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual", parent_id: null, ...over,
});
const pointer = (id: string, parent_id: string, target_id: string): NotePointer => ({ id, parent_id, target_id, order_key: "a0", display_prefix: null });

function seed(nodes: ContentNode[], pointers: NotePointer[], online = true) {
  resetAppState({ data: { ...noWorkspaceData, nodes, pointers, actor_is_owner: true }, online });
}

beforeEach(() => resetSpacesForTest());
afterEach(() => { resetAppState(); vi.restoreAllMocks(); });

describe("notePlaces", () => {
  const nodes = [note("n", { parent_id: "home" }), note("home"), note("Beta"), note("Alpha")];
  it("lists the home and the shortcuts whose parent is held, by the parent's title", () => {
    const places = notePlaces("n", nodes, [pointer("p1", "Beta", "n"), pointer("p2", "Alpha", "n"), pointer("p3", "gone", "n"), pointer("p4", "Beta", "other")]);
    expect(places.home?.id).toBe("home");
    expect(places.shortcuts.map((s) => s.parent.id)).toEqual(["Alpha", "Beta"]);
  });
  it("counts the same shortcuts per note", () => {
    const counts = shortcutCounts([pointer("p1", "Beta", "n"), pointer("p2", "Alpha", "n"), pointer("p3", "gone", "n")], nodes);
    expect(counts.get("n")).toBe(2);
    expect(counts.has("home")).toBe(false);
  });
});

describe("the sidebar's 「在 N 處」 mark", () => {
  it("shows on the note's own row when it has a shortcut, and not without one", () => {
    seed([note("n"), note("folder"), note("plain")], [pointer("p1", "folder", "n")]);
    render(<OverviewSidebar {...sidebarGroups()} />);
    expect(screen.getByLabelText("In 2 places")).toBeInTheDocument();
    expect(screen.getAllByLabelText(/In \d+ places?/)).toHaveLength(1);
  });
});

describe("NoteLocations (資訊欄 › 關係 › 位置)", () => {
  it("is absent without a shortcut", () => {
    seed([note("n", { parent_id: "home" }), note("home")], []);
    const { container } = render(<NoteLocations node={note("n", { parent_id: "home" })} onOpen={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists the home as main and each shortcut; each opens its place, and 改成主要 runs the move", async () => {
    const n = note("n", { parent_id: "home" });
    seed([n, note("home"), note("there")], [pointer("p1", "there", "n")]);
    const onOpen = vi.fn();
    const makePrimary = vi.spyOn(pins, "makePrimary").mockResolvedValue("done");
    render(<NoteLocations node={n} onOpen={onOpen} />);
    const list = screen.getByRole("region", { name: "Where this note is" });
    expect(within(list).getByRole("button", { name: /home.*Main/ })).toBeInTheDocument();
    await userEvent.click(within(list).getByRole("button", { name: /^there$/ }));
    expect(onOpen).toHaveBeenCalledWith("there");
    await userEvent.click(within(list).getByRole("button", { name: "Make main" }));
    expect(makePrimary).toHaveBeenCalledExactlyOnceWith("p1");
  });

  it("「改成主要」 is off where the move would be refused (another space), with the reason written; 「從這裡拿掉」 still works", async () => {
    const n = note("n", { parent_id: "home", space_id: "s1" });
    seed([n, note("home", { space_id: "s1" }), note("there", { space_id: "s2" })], [pointer("p1", "there", "n")]);
    const unpin = vi.spyOn(pins, "unpin").mockResolvedValue();
    render(<NoteLocations node={n} onOpen={() => {}} />);
    expect(screen.getByRole("button", { name: "Make main" })).toBeDisabled();
    expect(screen.getByText("That note is in another space. Move this note to that space first, or pick a parent in this space.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove from here" }));
    expect(unpin).toHaveBeenCalledExactlyOnceWith("p1");
  });

  it("「改成主要」 is off offline (a shortcut needs the server)", () => {
    const n = note("n", { parent_id: "home" });
    seed([n, note("home"), note("there")], [pointer("p1", "there", "n")], false);
    render(<NoteLocations node={n} onOpen={() => {}} />);
    expect(screen.getByRole("button", { name: "Make main" })).toBeDisabled();
    expect(screen.getByText("Needs a connection")).toBeInTheDocument();
  });
});

describe("SidebarDropChoice", () => {
  const choice = { node: note("child"), target: note("host"), isGroup: false, x: 10, y: 10, moveRefusal: null, alsoRefusal: null };
  it("offers 移到這裡 and 也放在這裡; each runs its own write", async () => {
    seed([note("child"), note("host")], []);
    const onMove = vi.fn(), onAlso = vi.fn(), onClose = vi.fn();
    render(<SidebarDropChoice choice={choice} onMove={onMove} onAlso={onAlso} onClose={onClose} />);
    await userEvent.click(screen.getByRole("menuitem", { name: /Also place here/ }));
    // Handed the shortcut writer, so the boot bundle never holds it.
    expect(onAlso).toHaveBeenCalledExactlyOnceWith(pins.pin);
    expect(onMove).not.toHaveBeenCalled();
  });
  it("a choice that cannot work is disabled with its reason in words", () => {
    seed([note("child"), note("host")], []);
    render(<SidebarDropChoice choice={{ ...choice, moveRefusal: "parent_cycle", alsoRefusal: "already_here" }} onMove={() => {}} onAlso={() => {}} onClose={() => {}} />);
    const move = screen.getByRole("menuitem", { name: /Move here/ });
    expect(move).toBeDisabled();
    expect(move).toHaveTextContent("A note can't go under one of its own sub-notes.");
    const also = screen.getByRole("menuitem", { name: /Also place here/ });
    expect(also).toBeDisabled();
    expect(also).toHaveTextContent("It is already here");
  });
});
