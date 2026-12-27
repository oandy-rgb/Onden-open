// A built-in sticker is one SVG inside the placed sticker's own drawing, so an export, the published page and the AI's view of a page draw an image
// inside an image. This checks the server's rasterizer really paints it, with a picture that ships with the app.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { placedStickerMarkup } from "@onden/markdown/ink";

const svg = readFileSync(fileURLToPath(new URL("../../../frontend/src/vendor/fluent-emoji/heart.svg", import.meta.url)), "utf8");

describe("a placed built-in sticker, rasterized by the server", () => {
  it("is painted where it was put", async () => {
    const art = { v: 1, box: { w: 128, h: 128 }, ink: { strokes: [], shapes: [] }, texts: [], images: [], svg };
    const markup = placedStickerMarkup({ id: "p", x: 20, y: 20, w: 160, h: 160, src: "", alt: "", updated_at: "", art });
    const page = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">${markup}</svg>`;
    const { data, info } = await sharp(Buffer.from(page)).flatten({ background: "#ffffff" }).raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    const [r, g, b] = pixel(100, 110);
    expect([r! > 200, g! < 100, b! < 100]).toEqual([true, true, true]); // the heart's red
    expect(pixel(5, 5)).toEqual([255, 255, 255]);
  });
});
