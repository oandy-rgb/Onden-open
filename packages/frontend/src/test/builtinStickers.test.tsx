// The stickers that come with the app (lib/builtinStickers, the panel's 內建): the set itself, that it is found by Chinese and English words, that a
// placed one carries its own drawing, that 「最近用過」 keeps them, that 內建 works with no server, and that nothing puts them in the boot JS.
import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { placedStickerMarkup, readStickerArt } from "@onden/markdown/ink";

const mocks = vi.hoisted(() => ({ list: vi.fn(), toast: vi.fn(), remember: vi.fn(), recent: [] as string[] }));
vi.mock("../lib/data", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/data")>()), stickerWriter: { list: mocks.list } }));
vi.mock("../lib/appStore", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/appStore")>()), addToast: mocks.toast }));
vi.mock("../lib/stickerRecent", () => ({ useRecentStickers: () => ({ value: mocks.recent }), rememberPlacedSticker: mocks.remember, rememberStickerSet: vi.fn(), lastStickerSet: () => "", stickerEdgeChosen: () => false }));

import { scanText } from "../../../../scripts/browserReleaseScan.mjs";
import { FORBIDDEN_BOOT_SOURCES, checkBootReport } from "../../scripts/check-boot-bundle.mjs";
import StickerPanel, { type PlaceSticker } from "../components/stickers/StickerPanel";
import { useStickerPlacing } from "../hooks/useStickerPlacing";
import { BUILTIN_STICKERS, searchBuiltinStickers } from "../lib/builtinStickers";
import { EditOrder } from "../lib/editOrder";
import { PageImagesController } from "../lib/pageImages";
import { isBuiltinStickerId, parseRecentStickers } from "../lib/stickerPanelModel";

const src = join(__dirname, "..");
const byFile = (file: string) => BUILTIN_STICKERS.find((s) => s.file === file)!;

describe("the set that comes with the app", () => {
  it("is 60 pictures, each with its own drawing file and a stable id 「最近用過」 can keep", () => {
    expect(BUILTIN_STICKERS).toHaveLength(60);
    const files = readdirSync(join(src, "vendor/fluent-emoji")).filter((f) => f.endsWith(".svg")).map((f) => f.slice(0, -4));
    expect(BUILTIN_STICKERS.map((s) => s.file).sort()).toEqual(files.sort());
    const ids = BUILTIN_STICKERS.map((s) => s.id);
    expect(new Set(ids).size).toBe(60);
    expect(parseRecentStickers(ids.slice(0, 24))).toEqual(ids.slice(0, 24));
    expect(ids.every(isBuiltinStickerId)).toBe(true);
  });

  it("no drawing holds a string the scan before a release refuses (path numbers run together read as an IP address)", () => {
    for (const s of BUILTIN_STICKERS) expect(scanText(readFileSync(join(src, `vendor/fluent-emoji/${s.file}.svg`), "utf8")), s.file).toEqual([]);
  });

  it("every drawing scales (it has a view box) and holds no script or outside reference", () => {
    for (const s of BUILTIN_STICKERS) {
      const art = readStickerArt(s.art);
      expect(art?.svg, s.file).toMatch(/^<svg[^>]* viewBox="0 0 32 32"/);
      expect(art!.svg, s.file).not.toMatch(/<script|<image|\shref=|\son\w+=|url\((?!#)/i);
    }
  });

  it("is found by short Chinese and English words", () => {
    expect(searchBuiltinStickers("貓").map((s) => s.file)).toContain("cat");
    expect(searchBuiltinStickers("Cat").map((s) => s.file)).toContain("cat");
    expect(searchBuiltinStickers("旅行").map((s) => s.file)).toEqual(["airplane"]);
    expect(searchBuiltinStickers("love").map((s) => s.file)).toContain("heart");
  });
});

describe("placing a built-in", () => {
  it("leaves a copy that holds its own drawing: it needs neither the set nor an upload", async () => {
    const pics = new PageImagesController({ initial: null, save: () => {}, newId: () => "p1" });
    const hook = renderHook(() => useStickerPlacing({
      session: { engineOf: () => null as never }, texts: null, pics, readOnly: false, order: new EditOrder(),
      book: () => ({ mainVisiblePage: () => ({ key: "page", view: { top: 0, bottom: 800, left: 0, right: 800 }, page: { top: 0, bottom: 800, left: 0, width: 800 } }), pageAt: () => null }) as never,
      pageSize: () => ({ width: 1000, height: 1400 }),
    }));
    const cat = byFile("cat");
    await act(async () => { expect(await hook.result.current.place({ id: cat.id, name: "貓", made: () => ({ art: cat.art, missing: 0 }) })).toBe(true); });
    const [placed] = pics.images("page");
    expect(placed!.src).toBe("");
    // What the note stores, read back alone: the drawing is in it.
    const stored = JSON.parse(JSON.stringify(placed)) as NonNullable<typeof placed>;
    expect(readStickerArt(stored.art)?.svg).toBe(cat.art.svg);
    expect(placedStickerMarkup(stored)).toContain("data:image/svg+xml");
  });
});

function Panel({ onPlace, surface = "page" }: { onPlace: PlaceSticker; surface?: "page" | "board" }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <div className="ink-note" ref={(el) => { if (el) el.getBoundingClientRect = () => ({ width: 1000 }) as DOMRect; }}>
      <button ref={setAnchor}>anchor</button>
      {anchor && <StickerPanel surface={surface} anchor={anchor} onClose={() => {}} onPlace={onPlace} tabMemory={{ current: null }} />}
    </div>
  );
}

const names = () => screen.getAllByRole("button").filter((b) => b.hasAttribute("data-sticker-tile")).map((b) => b.getAttribute("aria-label"));

describe("the panel's 內建", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.recent = []; mocks.list.mockResolvedValue([]); });

  it("works with no server: it opens there, and a tap places and is remembered", async () => {
    mocks.list.mockRejectedValue(new TypeError("Failed to fetch"));
    const onPlace = vi.fn(() => true);
    const user = userEvent.setup();
    render(<Panel onPlace={onPlace} />);
    await user.click(await screen.findByRole("button", { name: "Cat" }));
    expect(onPlace).toHaveBeenCalledWith(expect.any(Function), undefined, expect.objectContaining({ id: byFile("cat").id, name: "Cat" }), expect.anything());
    expect(mocks.remember).toHaveBeenCalledWith(byFile("cat").id);
  });

  it("is searched with one's own, and 「最近用過」 shows a built-in placed lately", async () => {
    mocks.recent = [byFile("panda").id];
    const user = userEvent.setup();
    render(<Panel onPlace={() => true} />);
    await screen.findByRole("button", { name: "Panda" });
    expect(screen.getByRole("tab", { name: "Recent" }).getAttribute("aria-selected")).toBe("true");
    expect(names()).toEqual(["Panda"]);
    await user.type(screen.getByRole("searchbox", { name: "Search stickers" }), "旅行");
    expect(names()).toEqual(["Airplane"]);
  });

  it("cannot go on a board, which holds no pictures", async () => {
    const onPlace = vi.fn(() => true);
    const user = userEvent.setup();
    render(<Panel onPlace={onPlace} surface="board" />);
    await user.click(await screen.findByRole("button", { name: "Cat" }));
    expect(onPlace).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith("A board cannot hold pictures.", "info", undefined, { inDialog: true });
  });
});

describe("start-up", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "test" || e.name === "vendor" ? [] : files(join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);

  it("only lib/builtinStickers names the drawings, and nothing imports it except on use", () => {
    const bad: string[] = [];
    for (const file of files(src)) {
      const text = readFileSync(file, "utf8");
      if (!file.endsWith("lib/builtinStickers.ts") && text.includes("vendor/fluent-emoji/*")) bad.push(file);
      // A static `import … from` that is not `import type` would put the drawings in the importer's chunk.
      for (const line of text.split("\n")) if (/^\s*(import|export)(?!\s+type\b).*from\s+["'][./]+(lib\/)?builtinStickers["']/.test(line)) bad.push(`${file}: ${line}`);
    }
    expect(bad).toEqual([]);
  });

  it("the build check refuses the drawings in the boot JS", () => {
    expect(FORBIDDEN_BOOT_SOURCES.length).toBeGreaterThan(0);
    const report = { modules: {}, gzipTotal: 1, packages: [], sources: ["src/vendor/fluent-emoji/cat.svg", "src/lib/builtinStickers.ts"] };
    expect(checkBootReport(report).join()).toContain("built-in stickers");
  });
});
