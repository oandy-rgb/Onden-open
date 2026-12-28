// The sticker panel (components/stickers/StickerPanel.tsx): tabs, search, a tap places and the panel stays open, the menu (rename, move, favourite, delete),
// recently deleted (put back, delete for good), the keyboard, and that a refused write keeps what was typed. The server is the mocked stickerWriter.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Sticker } from "@onden/contract";

const mocks = vi.hoisted(() => ({
  list: vi.fn(), rename: vi.fn(), moveToSet: vi.fn(), setFavourite: vi.fn(), remove: vi.fn(), putBack: vi.fn(), purge: vi.fn(),
  toast: vi.fn(), remember: vi.fn(), confirm: vi.fn(),
}));
vi.mock("../lib/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/data")>()),
  stickerWriter: { list: mocks.list, rename: mocks.rename, moveToSet: mocks.moveToSet, setFavourite: mocks.setFavourite, remove: mocks.remove, putBack: mocks.putBack, purge: mocks.purge },
}));
vi.mock("../lib/appStore", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/appStore")>()), addToast: mocks.toast }));
vi.mock("../lib/stickerRecent", () => ({ useRecentStickers: () => ({ value: [] }), rememberPlacedSticker: mocks.remember, rememberStickerSet: vi.fn(), lastStickerSet: () => "" }));
vi.mock("../components/ConfirmDialog", () => ({ confirmDialog: mocks.confirm }));

import StickerPanel from "../components/stickers/StickerPanel";
import { readStickerLibrary } from "../modules/importers/excalidrawLibrary";
import { useState } from "react";

const stroke = { id: "s1", points: [[0, 0], [50, 50]], color: "#15130d", size: 4, toolId: "pen" };
const inkContent = { v: 1, box: { w: 50, h: 50 }, ink: { strokes: [stroke], shapes: [] }, texts: [], images: [] };
const picturesOnly = { ...inkContent, ink: { strokes: [], shapes: [] }, images: [{ x: 0, y: 0, w: 10, h: 10, hash: "a".repeat(64), type: "image/png", alt: "" }] };
const sticker = (id: string, over: Partial<Sticker> = {}): Sticker => ({
  id, name: id, set_name: "", content: inkContent as Sticker["content"], source: "drawn", author: "", licence: "", favourite: false, deleted_at: null, created_at: "2026-12-06T00:00:00Z", ...over,
});

let live: Sticker[] = [];
let deleted: Sticker[] = [];

const tabMemory = { current: null as string | null };

function Harness({ onPlace, phone = false, surface = "page" as const, onClose = () => {} }: { onPlace: (c: unknown, at?: { x: number; y: number }) => boolean; phone?: boolean; surface?: "page" | "board" | "ink-only"; onClose?: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // A phone is a page as narrow as a phone's screen: the harness's page says how wide it is.
  return (
    <div className="ink-note" ref={(el) => { if (el) el.getBoundingClientRect = () => ({ width: phone ? 390 : 1000 }) as DOMRect; }}>
      <button ref={setAnchor}>anchor</button>
      {anchor && <StickerPanel surface={surface} anchor={anchor} onClose={onClose} onPlace={onPlace as never} tabMemory={tabMemory} />}
    </div>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  tabMemory.current = null;
  live = [sticker("cat", { name: "貓", set_name: "動物", favourite: true }), sticker("dog", { name: "狗", set_name: "動物" }), sticker("star", { name: "星星" })];
  deleted = [];
  mocks.list.mockImplementation(async (isDeleted = false) => (isDeleted ? deleted : live));
  const ok = { status: "accepted" };
  for (const fn of [mocks.rename, mocks.moveToSet, mocks.setFavourite, mocks.remove, mocks.putBack, mocks.purge]) fn.mockResolvedValue(ok);
  mocks.confirm.mockResolvedValue(true);
  // a drag swallows the next click for half a second (lib/touchHold swallowNextClick), in the test after it too; a new press ends that
  fireEvent.pointerDown(window);
});

const tiles = () => screen.getAllByRole("button").filter((b) => b.hasAttribute("data-sticker-tile"));

describe("the sticker panel", () => {
  it("a sticker shows only its picture; its name is what it is called by", async () => {
    render(<Harness onPlace={() => true} />);
    expect((await screen.findByRole("button", { name: "貓" })).textContent).toBe("");
  });

  it("opens on the favourites, lists each set, and 「未分類」 comes last before recently deleted", async () => {
    render(<Harness onPlace={() => true} />);
    await screen.findByRole("tab", { name: "Favourites" });
    expect(screen.getAllByRole("tab").map((x) => x.textContent)).toEqual(["Favourites", "動物", "Unsorted", "Built-in", "Recently deleted stickers"]);
    expect(tiles().map((x) => x.getAttribute("aria-label"))).toEqual(["貓"]);
  });

  it("a tap places the sticker and the panel stays open for the next; three taps place three, each remembered", async () => {
    const onPlace = vi.fn(() => true);
    const user = userEvent.setup();
    render(<Harness onPlace={onPlace} />);
    await user.click(await screen.findByRole("button", { name: "貓" }));
    await user.click(screen.getByRole("button", { name: "貓" }));
    await user.click(screen.getByRole("button", { name: "貓" }));
    expect(onPlace).toHaveBeenCalledTimes(3);
    expect(onPlace).toHaveBeenCalledWith(expect.any(Function), undefined, expect.objectContaining({ id: "cat" }), expect.anything());
    const clip = (onPlace.mock.calls[0] as unknown as [(w: number) => { ink: { strokes: unknown[] } } | null])[0](1000);
    expect(clip?.ink.strokes).toHaveLength(1);
    expect(mocks.remember).toHaveBeenCalledTimes(3);
    expect(mocks.remember).toHaveBeenCalledWith("cat");
    expect(screen.getByRole("dialog", { name: "Stickers" })).toBeTruthy();
  });

  it.each([["panel", false], ["phone sheet", true]])("Esc while a sticker is carried puts it back and leaves the %s open", async (_name, phone) => {
    const onClose = vi.fn(), onPlace = vi.fn(() => true);
    render(<Harness onPlace={onPlace} phone={phone} onClose={onClose} />);
    document.elementFromPoint = () => document.body;
    const mouse = { pointerId: 1, isPrimary: true, button: 0, pointerType: "mouse" };
    fireEvent.pointerDown(await screen.findByRole("button", { name: "貓" }), { ...mouse, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { ...mouse, clientX: 90, clientY: 90 });
    expect(screen.getByText("Bring it back here to cancel")).toBeTruthy();
    const dialog = screen.getByRole("dialog", { name: "Stickers" });
    if (phone) fireEvent(dialog, new Event("cancel", { cancelable: true })); else fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByText("Bring it back here to cancel")).toBeNull();
    fireEvent.pointerUp(window, { ...mouse, clientX: 90, clientY: 90 });
    expect(onPlace).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    Reflect.deleteProperty(document, "elementFromPoint");
  });

  it("Esc while the pictures of a dropped sticker are still going up does not close the panel", async () => {
    const onClose = vi.fn();
    let done = (_ok: boolean) => {};
    render(<Harness onPlace={(() => new Promise<boolean>((resolve) => { done = resolve; })) as never} onClose={onClose} />);
    document.elementFromPoint = () => document.body;
    const mouse = { pointerId: 1, isPrimary: true, button: 0, pointerType: "mouse" };
    fireEvent.pointerDown(await screen.findByRole("button", { name: "貓" }), { ...mouse, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { ...mouse, clientX: 90, clientY: 90 });
    fireEvent.pointerUp(window, { ...mouse, clientX: 90, clientY: 90 });
    expect(await screen.findByText("Placing…")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Stickers" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    done(true);
    await waitFor(() => expect(screen.queryByText("Placing…")).toBeNull());
    Reflect.deleteProperty(document, "elementFromPoint");
  });

  it("on a phone the sheet closes after a tap, and opening again shows the tab it was on", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    const first = render(<Harness onPlace={() => true} phone onClose={onClose} />);
    await user.click(await screen.findByRole("tab", { name: "動物" }));
    await user.click(screen.getByRole("button", { name: "狗" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    first.unmount();
    render(<Harness onPlace={() => true} phone />);
    expect((await screen.findByRole("tab", { name: "動物" })).getAttribute("aria-selected")).toBe("true");
  });

  it("a picture that has not reached this device is a grey box that cannot be placed on a page; one that is here can", async () => {
    live = [sticker("pics", { name: "照片", content: picturesOnly as Sticker["content"] })];
    const onPlace = vi.fn(() => true);
    const user = userEvent.setup();
    const first = render(<Harness onPlace={onPlace} />);
    await user.click(await screen.findByRole("button", { name: "照片" }));
    expect(onPlace).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith("The picture of this sticker is not on this device yet.", "info", undefined, { inDialog: true });
    first.unmount();
    live = [sticker("pics", { name: "照片", content: { ...picturesOnly, images: [{ ...picturesOnly.images[0]!, src: "/api/media/a.png" }] } as unknown as Sticker["content"] })];
    render(<Harness onPlace={onPlace} />);
    await user.click(await screen.findByRole("button", { name: "照片" }));
    expect(onPlace).toHaveBeenCalledTimes(1);
  });

  it("is placed from the keyboard: Tab to a sticker, Enter", async () => {
    const onPlace = vi.fn(() => true);
    const user = userEvent.setup();
    render(<Harness onPlace={onPlace} />);
    const tile = await screen.findByRole("button", { name: "貓" });
    tile.focus();
    await user.keyboard("{Enter}");
    expect(onPlace).toHaveBeenCalledTimes(1);
  });

  it("a sticker that was not placed is not remembered", async () => {
    const user = userEvent.setup();
    render(<Harness onPlace={() => false} />);
    await user.click(await screen.findByRole("button", { name: "貓" }));
    expect(mocks.remember).not.toHaveBeenCalled();
  });

  it("a sticker that cannot be placed here says why and is not placed; on a board, one without handwriting is grey", async () => {
    live = [sticker("pics", { name: "照片", content: picturesOnly as Sticker["content"] })];
    const onPlace = vi.fn(() => true);
    const user = userEvent.setup();
    render(<Harness onPlace={onPlace} surface="board" />);
    const tile = await screen.findByRole("button", { name: "照片" });
    expect(tile.getAttribute("aria-disabled")).toBe("true");
    await user.click(tile);
    expect(onPlace).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith("A board cannot hold pictures.", "info", undefined, { inDialog: true });
  });

  it("search looks in names and set names across every tab", async () => {
    const user = userEvent.setup();
    render(<Harness onPlace={() => true} />);
    await screen.findByRole("tab", { name: "Favourites" });
    await user.type(screen.getByRole("searchbox", { name: "Search stickers" }), "動物");
    expect(tiles().map((x) => x.getAttribute("aria-label"))).toEqual(["貓", "狗"]);
    await user.clear(screen.getByRole("searchbox", { name: "Search stickers" }));
    await user.type(screen.getByRole("searchbox", { name: "Search stickers" }), "沒有這個");
    expect(await screen.findByText("No sticker matches.")).toBeTruthy(); // said once the built-ins have been searched too
  });

  it("someone with no stickers opens on 內建, which still says how to make their own", async () => {
    live = [];
    render(<Harness onPlace={() => true} />);
    expect((await screen.findByRole("tab", { name: "Built-in" })).getAttribute("aria-selected")).toBe("true");
    await screen.findByRole("button", { name: "Cat" });
    expect(tiles()).toHaveLength(60);
    expect((await screen.findByText(/No stickers yet/)).textContent).toContain("Save as sticker");
  });

  it("right click → rename writes the new name; a refused write keeps the dialog and the typed name", async () => {
    mocks.rename.mockRejectedValueOnce(new Error("refused"));
    const user = userEvent.setup();
    render(<Harness onPlace={() => true} />);
    await user.pointer({ keys: "[MouseRight]", target: await screen.findByRole("button", { name: "貓" }) });
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(field);
    await user.type(field, "小貓");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.rename).toHaveBeenCalledWith("cat", "小貓"));
    await waitFor(() => expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("小貓");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.rename).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull());
  });

  it("the menu moves a sticker to another set and toggles its favourite", async () => {
    const user = userEvent.setup();
    render(<Harness onPlace={() => true} />);
    await user.pointer({ keys: "[MouseRight]", target: await screen.findByRole("button", { name: "貓" }) });
    await user.click(await screen.findByRole("menuitem", { name: "Remove from favourites" }));
    expect(mocks.setFavourite).toHaveBeenCalledWith("cat", false);
    await user.click(await screen.findByRole("tab", { name: "動物" }));
    await user.pointer({ keys: "[MouseRight]", target: await screen.findByRole("button", { name: "狗" }) });
    await user.click(await screen.findByRole("menuitem", { name: "Move to another set" }));
    const field = await screen.findByRole("textbox", { name: "Sticker set" });
    await user.clear(field);
    await user.type(field, "寵物");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.moveToSet).toHaveBeenCalledWith("dog", "寵物"));
  });

  it("delete moves it to recently deleted without asking; put back brings it back", async () => {
    const user = userEvent.setup();
    render(<Harness onPlace={() => true} />);
    await user.pointer({ keys: "[MouseRight]", target: await screen.findByRole("button", { name: "貓" }) });
    mocks.remove.mockImplementationOnce(async () => { deleted = [{ ...live[0]!, deleted_at: "2026-12-06T01:00:00Z" }]; live = live.slice(1); return { status: "accepted" }; });
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(mocks.remove).toHaveBeenCalledWith("cat");
    expect(mocks.confirm).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("tab", { name: "Recently deleted stickers" }));
    await user.click(await screen.findByRole("button", { name: "貓" })); // a tap there opens its menu
    mocks.putBack.mockImplementationOnce(async () => { live = [{ ...deleted[0]!, deleted_at: null }, ...live]; deleted = []; return { status: "accepted" }; });
    await user.click(await screen.findByRole("menuitem", { name: "Put back" }));
    expect(mocks.putBack).toHaveBeenCalledWith("cat");
    await waitFor(() => expect(screen.getAllByRole("tab").map((x) => x.textContent)).toContain("動物"));
  });

  it("deleting for good asks first; saying no deletes nothing", async () => {
    deleted = [sticker("old", { name: "舊的", deleted_at: "2026-12-05T00:00:00Z" })];
    mocks.confirm.mockResolvedValueOnce(false);
    const user = userEvent.setup();
    render(<Harness onPlace={() => true} />);
    await user.click(await screen.findByRole("tab", { name: "Recently deleted stickers" }));
    await user.click(await screen.findByRole("button", { name: "舊的" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete for good" }));
    expect(mocks.confirm).toHaveBeenCalled();
    expect(mocks.purge).not.toHaveBeenCalled();
  });

  it("「選取」: several stickers moved or deleted together", async () => {
    const user = userEvent.setup();
    render(<Harness onPlace={() => true} />);
    await user.click(await screen.findByRole("tab", { name: "動物" }));
    await user.click(await screen.findByRole("button", { name: "Select" }));
    await user.click(screen.getByRole("button", { name: "貓" }));
    await user.click(screen.getByRole("button", { name: "狗" }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(2));
    expect(mocks.remove).toHaveBeenCalledWith("cat");
    expect(mocks.remove).toHaveBeenCalledWith("dog");
  });

  it("an offline write says it will be saved later, never that it is saved", async () => {
    mocks.setFavourite.mockResolvedValueOnce({ status: "queued" });
    const user = userEvent.setup();
    render(<Harness onPlace={() => true} />);
    await user.pointer({ keys: "[MouseRight]", target: await screen.findByRole("button", { name: "貓" }) });
    await user.click(await screen.findByRole("menuitem", { name: "Remove from favourites" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("It will be saved once you are online.", "info", undefined, { inDialog: true }));
  });

  it("on a phone it is a bottom sheet with the same tabs and tiles", async () => {
    const onPlace = vi.fn(() => true);
    const user = userEvent.setup();
    render(<Harness onPlace={onPlace} phone />);
    const dialog = await screen.findByRole("dialog", { name: "Stickers" });
    await user.click(await within(dialog).findByRole("button", { name: "貓" }));
    expect(onPlace).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole("button", { name: "Fill screen" })).toBeTruthy();
  });

  it("a page without layers for pictures or text says what it cannot take, and places the handwriting it can", async () => {
    live = [sticker("photo", { name: "照片", content: picturesOnly as Sticker["content"] }), sticker("mixed", { name: "圖文", content: { ...inkContent, images: picturesOnly.images } as Sticker["content"] })];
    const user = userEvent.setup();
    const onPlace = vi.fn((_build: unknown) => true);
    render(<Harness onPlace={onPlace as never} surface="ink-only" />);
    await user.click(await screen.findByRole("button", { name: "照片" }));
    expect(onPlace).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenLastCalledWith("This page only takes handwriting, and this sticker has none.", "info", undefined, { inDialog: true });
    await user.click(screen.getByRole("button", { name: "圖文" }));
    expect(onPlace).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenLastCalledWith("Only the handwriting was placed: this page cannot hold pictures or text boxes.", "info");
  });

  it("a board says a sticker's picture was left out", async () => {
    live = [sticker("mixed", { name: "圖文", content: { ...inkContent, images: picturesOnly.images } as Sticker["content"] })];
    const user = userEvent.setup();
    render(<Harness onPlace={() => true} surface="board" />);
    await user.click(await screen.findByRole("button", { name: "圖文" }));
    expect(mocks.toast).toHaveBeenLastCalledWith("Only the handwriting was placed: a board cannot hold pictures.", "info");
  });

  it("a sticker converted from a library file and a picture sticker sit in one panel: both go on a page, only the handwriting one on a board", async () => {
    const read = readStickerLibrary(JSON.stringify({ type: "excalidrawlib", version: 2, libraryItems: [{ id: "box", name: "方框", elements: [
      { id: "r", type: "rectangle", x: 0, y: 0, width: 80, height: 40, strokeColor: "#1e1e1e", backgroundColor: "transparent", strokeWidth: 2 },
    ] }] }), "圖示.excalidrawlib");
    if (!read.ok) throw new Error(read.problem);
    const picture = { ...picturesOnly, images: [{ ...picturesOnly.images[0]!, src: "/api/media/pic.png" }] };
    live = [sticker("lib", { name: "方框", source: "excalidraw-lib", content: read.items[0]!.content as Sticker["content"] }), sticker("pic", { name: "照片", content: picture as Sticker["content"] })];
    const user = userEvent.setup();

    const onPage = vi.fn(() => true);
    const page = render(<Harness onPlace={onPage} />);
    await user.click(await screen.findByRole("button", { name: "方框" }));
    await user.click(screen.getByRole("button", { name: "照片" }));
    expect(onPage).toHaveBeenCalledTimes(2);
    page.unmount();

    const onBoard = vi.fn((_build: (width: number) => { ink: { shapes: unknown[]; strokes: unknown[] } | null } | null) => true);
    render(<Harness onPlace={onBoard as never} surface="board" />);
    await user.click(await screen.findByRole("button", { name: "方框" }));
    const clip = onBoard.mock.calls[0]![0](1000)!;
    expect(clip.ink!.shapes.length + clip.ink!.strokes.length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "照片" }).getAttribute("aria-disabled")).toBe("true");
  });
});
