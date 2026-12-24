import { describe, expect, it } from "vitest";
import {
  STICKER_LIMITS, decodeSticker, encodeSticker, stickerReceiveProblem, stickerWriteProblem, type StickerContent,
} from "./sticker.js";

const HASH = "a".repeat(64);
const sample = (): StickerContent => ({
  v: 1,
  box: { w: 120, h: 80 },
  ink: {
    strokes: [{ id: "s1", points: [[0, 0], [10, 10, 0.5]], color: "#15130d", size: 4, toolId: "pen" }],
    shapes: [{ id: "h1", kind: "rectangle", start: [0, 0], end: [40, 30], color: "#15130d", size: 2, fill: "solid" }],
  },
  texts: [{ x: 5, y: 50, w: 100, text: "貓", size: 22, color: "#1f1f1f", align: "left" }],
  images: [{ x: 60, y: 0, w: 40, h: 40, hash: HASH, type: "image/webp", alt: "" }],
});

describe("sticker content", () => {
  it("round-trips a content unchanged", () => {
    const content = sample();
    expect(decodeSticker(encodeSticker(content))).toEqual(content);
  });

  it("keeps fields it does not know at every level", () => {
    const raw = {
      ...sample(), later: { a: 1 },
      box: { w: 1, h: 2, rot: 30 },
      ink: { strokes: [{ ...sample().ink.strokes[0], pressureCurve: "soft", toolId: "brush" }], shapes: [{ id: "q", kind: "cloud", blob: [1, 2] }], layers: 2 },
      texts: [{ ...sample().texts[0], font: "serif" }],
      images: [{ ...sample().images[0], crop: [0, 0, 1, 1] }],
    };
    const decoded = decodeSticker(JSON.stringify(raw));
    expect(JSON.parse(encodeSticker(decoded!))).toEqual(raw);
  });

  it("leaves out what cannot be read and refuses what is not a sticker", () => {
    const decoded = decodeSticker({ ...sample(), ink: { strokes: [{ id: "", points: [] }, sample().ink.strokes[0]], shapes: [] }, images: [{ hash: "XYZ", type: "image/png" }] });
    expect(decoded?.ink.strokes.map((s) => s.id)).toEqual(["s1"]);
    expect(decoded?.images).toEqual([]);
    expect(decodeSticker("not json")).toBeNull();
    expect(decodeSticker({ v: 1, ink: {} })).toBeNull();
  });

  it("refuses, without throwing, a shape kind only a newer version draws", () => {
    for (const geometry of [{ size: 2, color: "#000000" }, { size: 2, color: "#000000", start: [0, 0], end: [1, 1] }]) {
      const content = decodeSticker({ ...sample(), ink: { strokes: [], shapes: [{ id: "h", kind: "heart", ...geometry }] } })!;
      expect(content.ink.shapes).toHaveLength(1); // kept as stored
      expect(stickerWriteProblem(content)).toBe("sticker_needs_newer_version");
    }
  });

  it("cannot be placed when it needs a newer version", () => {
    expect(stickerWriteProblem(sample())).toBeNull();
    expect(stickerWriteProblem({ ...sample(), v: 2 })).toBe("sticker_needs_newer_version");
    expect(stickerWriteProblem({ ...sample(), requires: ["layers-v2"] })).toBe("sticker_needs_newer_version");
  });

  it("refuses a save past its limits, and an empty one", () => {
    const content = sample();
    expect(stickerWriteProblem(content)).toBeNull();
    expect(stickerWriteProblem({ ...content, ink: { strokes: [], shapes: [] }, texts: [], images: [] })).toBe("sticker_empty");
    const stroke = content.ink.strokes[0]!;
    expect(stickerWriteProblem({ ...content, ink: { strokes: Array.from({ length: STICKER_LIMITS.strokes + 1 }, (_, i) => ({ ...stroke, id: `s${i}` })), shapes: [] } })).toBe("sticker_too_many_strokes");
    expect(stickerWriteProblem({ ...content, images: Array.from({ length: STICKER_LIMITS.images + 1 }, () => content.images[0]!) })).toBe("sticker_too_many_images");
    const long = { ...stroke, points: Array.from({ length: 30_000 }, (_, i) => [i, i] as [number, number]) };
    expect(stickerWriteProblem({ ...content, ink: { strokes: [long], shapes: [] } })).toBe("sticker_too_large");
  });

  it("the receive check is wider than the write limits", () => {
    const stroke = sample().ink.strokes[0]!;
    const huge = { ...sample(), ink: { strokes: Array.from({ length: STICKER_LIMITS.strokes * 2 }, (_, i) => ({ ...stroke, id: `s${i}` })), shapes: [] } };
    expect(stickerWriteProblem(huge)).toBe("sticker_too_many_strokes");
    expect(stickerReceiveProblem(huge)).toBeNull();
    expect(stickerReceiveProblem({ ...sample(), v: 7, requires: ["x"] })).toBeNull();
  });

  it.each([
    ["not an object", [] as unknown],
    ["no version", { ...sample(), v: 0 }],
    ["a bad box", { ...sample(), box: { w: -1, h: 2 } }],
    ["ink without shapes", { ...sample(), ink: { strokes: [] } }],
    ["texts not a list", { ...sample(), texts: {} }],
    ["images not a list", { ...sample(), images: null }],
    ["a picture not named by sha-256", { ...sample(), images: [{ ...sample().images[0], hash: "ABC" }] }],
    ["a picture of an unknown type", { ...sample(), images: [{ ...sample().images[0], type: "image/gif" }] }],
  ])("the receive check refuses %s", (_name, value) => {
    expect(stickerReceiveProblem(value)).not.toBeNull();
  });
});
