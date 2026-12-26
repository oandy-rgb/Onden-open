// 「存成貼紙」 (components/stickers, lib/ink/stickerClip.ts): what a selection frame holds becomes a sticker's content from its own top-left corner;
// one tap saves it into the set used last under an automatic name, says saved only when the server has it (queued is told apart) and offers 改名.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ save: vi.fn(), toast: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/data")>()), stickerWriter: { save: mocks.save } }));
vi.mock("../lib/appStore", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/appStore")>()), addToast: mocks.toast }));

vi.mock("../lib/stickerRecent", () => ({ lastStickerSet: () => "動物" }));

import SaveStickerButton from "../components/stickers/SaveStickerButton";
import { stickerContentOf } from "../lib/ink";

const stroke = { id: "a", points: [[110, 210], [150, 240]] as Array<[number, number]>, color: "#15130d", size: 4, toolId: "pen" };

describe("a frame's clip as a sticker's content", () => {
  it("moves everything so the content starts at (0, 0), with its size, and renumbers the ink", () => {
    const content = stickerContentOf({
      ink: { strokes: [stroke], shapes: [] },
      layers: { texts: [{ x: 100, y: 250, w: 80, text: "貓", size: 22, color: "#1f1f1f", align: "left" }], images: [{ x: 160, y: 200, w: 40, h: 30, src: "/api/media/x.png", alt: "" }] },
    })!;
    expect(content.box).toEqual({ w: 100, h: 81 });
    expect(content.ink.strokes[0]).toMatchObject({ id: "s1", points: [[10, 10], [50, 40]] });
    expect(content.texts[0]).toMatchObject({ x: 0, y: 50 });
    expect(content.images[0]).toMatchObject({ x: 60, y: 0, src: "/api/media/x.png" });
  });
  it("is nothing for an empty frame", () => {
    expect(stickerContentOf({ ink: { strokes: [], shapes: [] }, layers: { texts: [], images: [] } })).toBeNull();
  });
});

describe("a placed sticker in a frame", () => {
  it("is saved as its own lines, not as a picture without an address", () => {
    const art = { v: 1, box: { w: 100, h: 50 }, ink: { strokes: [stroke], shapes: [] }, texts: [], images: [] };
    const content = stickerContentOf({ ink: null, layers: { texts: [], images: [{ x: 0, y: 0, w: 100, h: 50, src: "", alt: "", art }] } })!;
    expect(content.images).toEqual([]);
    expect(content.ink.strokes).toHaveLength(1);
  });
});

describe("「存成貼紙」", () => {
  const clip = () => ({ ink: { strokes: [stroke], shapes: [] } });
  beforeEach(() => vi.clearAllMocks());
  const press = async () => {
    const user = userEvent.setup();
    render(<SaveStickerButton take={clip} className="x" />);
    await user.click(screen.getByRole("button", { name: "Save as sticker" }));
  };

  it("one tap saves into the set used last, says saved and offers to rename", async () => {
    mocks.save.mockResolvedValue({ status: "accepted", where: "server", value: { sticker: { id: "k" } } });
    await press();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("Saved as a sticker.", "success", expect.objectContaining({ label: "Change name" })));
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ setName: "動物", name: expect.stringMatching(/^Sticker \d\d-\d\d \d\d:\d\d$/) }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offline: says it will be saved once online, never that it is saved", async () => {
    mocks.save.mockResolvedValue({ status: "queued" });
    await press();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("It will be saved as a sticker once you are online.", "info", undefined));
  });

  it("a failed save adds no second message and can be pressed again", async () => {
    mocks.save.mockRejectedValue(new Error("refused"));
    await press();
    await waitFor(() => expect((screen.getByRole("button", { name: "Save as sticker" }) as HTMLButtonElement).disabled).toBe(false));
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});
