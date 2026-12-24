// The two ways into importing a sticker library that the screen script does not walk: Settings › 資料 › 匯入 (choose or drop), and the plain
// sentences for files that must change nothing.
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StickerLibrarySetting from "../modules/importers/StickerLibrarySetting";

const importSet = vi.fn();
const importStates = vi.fn(async (_library: string, keys: string[]) => keys.map(() => "new" as const));
vi.mock("../lib/data", async (original) => ({
  ...await original<typeof import("../lib/data")>(),
  reads: { stickers: { importStates: (library: string, keys: string[]) => importStates(library, keys) } },
  stickerWriter: { importSet: (draft: unknown) => importSet(draft) },
}));

const library = JSON.stringify({ type: "excalidrawlib", version: 2, libraryItems: [{ id: "a", name: "盒子", elements: [{ id: "r", type: "rectangle", x: 0, y: 0, width: 50, height: 30 }] }] });
const fileOf = (text: string, name = "圖.excalidrawlib") => new File([text], name);
const choose = (file: File) => fireEvent.change(screen.getByLabelText("Sticker library file"), { target: { files: [file] } });

describe("importing a sticker library from Settings", () => {
  beforeEach(() => { importSet.mockReset(); importSet.mockResolvedValue({ status: "accepted", value: { added: 1, already: 0, in_deleted: 0, put_back: 0, event_id: "1" }, where: "server" }); });

  it("previews a dropped file, and confirms it as one set with no author or licence it was not told", async () => {
    render(<StickerLibrarySetting />);
    fireEvent.drop(screen.getByText("Import a sticker library").closest("[data-sticker-library-drop]")!, { dataTransfer: { types: ["Files"], files: [fileOf(library)] } });
    expect(await screen.findByRole("button", { name: "盒子" }, { timeout: 10_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Import 1 stickers" }));
    await vi.waitFor(() => expect(importSet).toHaveBeenCalledWith(expect.objectContaining({ setName: "圖", licence: "unknown", author: "", items: [expect.objectContaining({ key: "a" })] })));
  });

  it.each([
    [fileOf("{ no"), "This file is damaged and could not be read. Nothing was imported."],
    [fileOf("{}"), "This is not an Excalidraw sticker library. Nothing was imported."],
    [Object.defineProperty(fileOf(library), "size", { value: 9 * 1024 * 1024 }), "This file is too large (over 8 MB). Nothing was imported."],
  ])("says a plain sentence and writes nothing", async (file, sentence) => {
    render(<StickerLibrarySetting />);
    choose(file);
    // the dialog is a lazy chunk: its first load can take longer than the default second
    expect(await screen.findByText(sentence, {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Import \d/ })).not.toBeInTheDocument();
    expect(importSet).not.toHaveBeenCalled();
  });
});
