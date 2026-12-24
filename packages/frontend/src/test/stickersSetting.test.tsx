// Settings › 書寫 › 「我的貼紙」: the person's stickers as a grid of pictures. Pressing one, or Enter on it, opens the sticker's menu (rename, move to
// a set, delete); recently deleted ones are at the bottom, with put back and delete for good. Made-up data.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Sticker } from "@onden/contract";

const writer = vi.hoisted(() => ({
  list: vi.fn(), rename: vi.fn(), moveToSet: vi.fn(), setFavourite: vi.fn(), remove: vi.fn(), putBack: vi.fn(), purge: vi.fn(), save: vi.fn(),
}));
vi.mock("../lib/data", async (original) => ({ ...await original<typeof import("../lib/data")>(), stickerWriter: writer }));

const toast = vi.hoisted(() => vi.fn());
vi.mock("../lib/appStore", async (original) => ({ ...await original<typeof import("../lib/appStore")>(), addToast: toast }));

import StickersSetting from "../modules/handwriting/StickersSetting";

const sticker = (id: string, name: string, set_name: string, deleted_at: string | null = null): Sticker => ({
  id, name, set_name, favourite: false, deleted_at, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
  content: { v: 1, box: { w: 100, h: 100 }, ink: { strokes: [{ id: "a", points: [[1, 1, 0.5], [90, 90, 0.5]], color: "#15130d", size: 6, toolId: "pen" }], shapes: [] }, texts: [], images: [] },
}) as unknown as Sticker;

let live: Sticker[] = [];
let deleted: Sticker[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  live = [sticker("s1", "Star", "Marks"), sticker("s2", "Tick", "")];
  deleted = [sticker("s3", "Old", "", "2026-12-02T00:00:00Z")];
  writer.list.mockImplementation(async (gone: boolean) => (gone ? deleted : live));
  for (const write of [writer.rename, writer.remove, writer.putBack]) write.mockResolvedValue({ status: "accepted" });
});

describe("My stickers", () => {
  it("shows each sticker's picture under its set, and the deleted ones last", async () => {
    render(<StickersSetting />);
    const marks = await screen.findByRole("list", { name: "Marks" });
    expect(within(marks).getByRole("button", { name: "Star" }).querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/svg/);
    expect(screen.getAllByRole("list").map((l) => l.getAttribute("aria-label"))).toEqual(["Marks", "Unsorted", "Recently deleted stickers"]);
  });

  it("opens a sticker's menu from the keyboard, and each choice writes", async () => {
    const user = userEvent.setup();
    render(<StickersSetting />);
    const star = await screen.findByRole("button", { name: "Star" });
    expect(star).toHaveAttribute("aria-haspopup", "menu");
    star.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu", { name: "Star" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(expect.arrayContaining(["Rename", "Move to another set", "Delete"]));
    await user.click(within(menu).getByRole("menuitem", { name: "Delete" }));
    expect(writer.remove).toHaveBeenCalledWith("s1");

    await user.click(screen.getByRole("button", { name: "Tick" }));
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Rename" }));
    const field = screen.getByRole("textbox", { name: "Name" });
    await user.clear(field);
    await user.type(field, "Check{Enter}");
    expect(writer.rename).toHaveBeenCalledWith("s2", "Check");

    await user.click(screen.getByRole("button", { name: "Old" }));
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Put back" }));
    expect(writer.putBack).toHaveBeenCalledWith("s3");
  });

  it("lists the sets in the panel's order, numbers by size and Unsorted last", async () => {
    live = [sticker("a", "A", ""), sticker("b", "B", "Set 10"), sticker("c", "C", "Set 2")];
    deleted = [];
    render(<StickersSetting />);
    await screen.findByRole("list", { name: "Set 2" });
    expect(screen.getAllByRole("list").map((l) => l.getAttribute("aria-label"))).toEqual(["Set 2", "Set 10", "Unsorted"]);
  });

  it("says a write that waits for the network inside the dialog that is open", async () => {
    writer.remove.mockResolvedValue({ status: "queued" });
    const user = userEvent.setup();
    render(<StickersSetting />);
    await user.click(await screen.findByRole("button", { name: "Star" }));
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Delete" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("It will be saved once you are online.", "info", undefined, { inDialog: true }));
  });

  it("says how to make one when there are none", async () => {
    live = [];
    deleted = [];
    render(<StickersSetting />);
    expect(await screen.findByText(/No stickers yet/)).toBeInTheDocument();
  });
});
