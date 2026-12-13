// 「存成貼紙」 (components/stickers, lib/ink/stickerClip.ts): what a selection frame holds becomes a sticker's content from its own top-left corner;
// the dialog closes only on a confirmed save (the server's, or the write queue's — told apart), and keeps what was typed when the save fails.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ save: vi.fn(), toast: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/data")>()), stickerWriter: { save: mocks.save } }));
vi.mock("../lib/appStore", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/appStore")>()), addToast: mocks.toast }));

import SaveStickerDialog from "../components/stickers/SaveStickerDialog";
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

describe("the 「存成貼紙」 dialog", () => {
  const content = { box: { w: 10, h: 10 }, ink: { strokes: [stroke], shapes: [] }, texts: [], images: [] };
  beforeEach(() => vi.clearAllMocks());

  it("saves the name and set, says saved, and closes", async () => {
    mocks.save.mockResolvedValue({ status: "accepted", where: "server", value: { sticker: {} } });
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SaveStickerDialog content={content} onClose={onClose} />);
    await user.type(screen.getByRole("textbox", { name: "Name" }), "貓");
    await user.type(screen.getByRole("textbox", { name: "Sticker set" }), "動物");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.save).toHaveBeenCalledWith({ name: "貓", setName: "動物", content });
    expect(mocks.toast).toHaveBeenCalledWith("Saved as a sticker.", "success");
  });

  it("offline: says it will be saved once online, never that it is saved", async () => {
    mocks.save.mockResolvedValue({ status: "queued" });
    const user = userEvent.setup();
    render(<SaveStickerDialog content={content} onClose={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("It will be saved as a sticker once you are online.", "info"));
    expect(mocks.toast).not.toHaveBeenCalledWith("Saved as a sticker.", expect.anything());
  });

  it("a failed save keeps the dialog open with what was typed, and adds no second message", async () => {
    mocks.save.mockRejectedValue(new Error("refused"));
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SaveStickerDialog content={content} onClose={onClose} />);
    await user.type(screen.getByRole("textbox", { name: "Name" }), "貓");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).not.toHaveProperty("disabled", true));
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("貓");
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("a name past 80 characters cannot be sent", async () => {
    const user = userEvent.setup();
    render(<SaveStickerDialog content={content} onClose={vi.fn()} />);
    await user.click(screen.getByRole("textbox", { name: "Name" }));
    await user.paste("貓".repeat(81));
    expect(screen.getByRole("alert").textContent).toMatch(/80/);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
