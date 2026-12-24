import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlacePicker } from "../components/PlacePicker";
import { bindAccountStorage } from "../lib/accountStorage";
import { setLocalePref } from "../lib/i18n";
import type { PlaceChoice, PlaceGroup } from "../lib/placeGroups";

// The place picker itself: closed branches, the arrows and ←/→, the places used lately.
// What is offered is each caller's test.

const entry = (parentId: string, depth: number, parentTitle?: string) => ({ parentId, title: parentId, depth, parentTitle });
const GROUPS: PlaceGroup[] = [{ space: null, entries: [
  entry("Area", 0), entry("Courses", 1, "Area"), entry("OS", 2, "Courses"), entry("Projects", 0), entry("Robot", 1, "Projects"),
] }];

function open(current: PlaceChoice | null = null, groups = GROUPS) {
  const onPick = vi.fn();
  render(<PlacePicker groups={groups} current={current} currentMark="chosen" searchLabel="Search places…" onPick={onPick} onClose={() => {}} />);
  return onPick;
}
const rows = () => [...document.querySelectorAll(".place-picker-row .place-picker-label")].map((o) => o.textContent);
const item = (name: string) => screen.getByRole("treeitem", { name });

beforeEach(() => { setLocalePref("en"); bindAccountStorage("picker-test", ""); });
afterEach(cleanup);

describe("the tree", () => {
  it("starts with every branch closed, and an arrow opens one without picking it", async () => {
    const onPick = open();
    expect(rows()).toEqual(["Top level", "Area", "Projects"]);
    expect(item("Area")).toHaveAttribute("aria-expanded", "false");
    expect(item("Area")).toHaveAttribute("aria-level", "1");
    await userEvent.click(within(item("Area")).getByRole("button", { name: "Show what is under “Area”" }));
    expect(rows()).toEqual(["Top level", "Area", "Courses", "Projects"]);
    expect(item("Courses")).toHaveAttribute("aria-level", "2");
    expect(onPick).not.toHaveBeenCalled();
    await userEvent.click(within(item("Area")).getByRole("button", { name: "Hide what is under “Area”" }));
    expect(rows()).toEqual(["Top level", "Area", "Projects"]);
  });

  it("opens the branch that holds the current place", () => {
    open({ spaceId: null, parentId: "Courses" });
    expect(rows()).toEqual(["Top level", "Area", "Courses", "OS", "Projects"]);
    expect(item("Courses")).toHaveAttribute("aria-current", "location");
  });

  it("← and → close, open and walk the branches from the search field", async () => {
    open();
    const active = () => screen.getByRole("treeitem", { selected: true }).textContent;
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    expect(rows()).toContain("Courses");
    await userEvent.keyboard("{ArrowRight}");
    expect(active()).toBe("Courses");
    await userEvent.keyboard("{ArrowLeft}");
    expect(active()).toBe("Area");
    await userEvent.keyboard("{ArrowLeft}");
    expect(rows()).not.toContain("Courses");
  });

  it("searches flat, through closed branches, with the parent's title", async () => {
    open();
    await userEvent.type(screen.getByRole("combobox"), "os");
    const found = screen.getByRole("option", { name: /^OS/ });
    expect(found).toHaveTextContent("Courses");
    expect(screen.queryByRole("tree")).toBeNull();
  });
});

describe("places used lately", () => {
  const recent = () => [...(screen.queryByRole("group", { name: "Recently used" })?.querySelectorAll(".place-picker-label") ?? [])].map((o) => o.textContent);
  const pick = async (name: string) => {
    open();
    await userEvent.type(screen.getByRole("combobox"), name);
    await userEvent.click(screen.getByRole("option", { name: new RegExp(`^${name}`) }));
    cleanup();
  };

  it("lists the last five picked, newest first, and not while searching", async () => {
    for (const name of ["Area", "Courses", "OS", "Projects", "Robot", "OS"]) await pick(name);
    open();
    expect(recent()).toEqual(["OS", "Robot", "Projects", "Courses", "Area"]);
    await userEvent.type(screen.getByRole("combobox"), "a");
    expect(screen.queryByRole("group", { name: "Recently used" })).toBeNull();
  });

  it("Enter on opening still takes the tree's first row, not the place used last", async () => {
    await pick("Robot");
    const onPick = open();
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledWith({ spaceId: null, parentId: null });
  });

  it("leaves out what is not offered here", async () => {
    await pick("Robot");
    await pick("Area");
    open(null, [{ space: null, entries: [entry("Area", 0)] }]);
    expect(recent()).toEqual(["Area"]);
  });
});
