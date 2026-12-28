// PDFs made in code for the image tests: each page draws one image, described by its two layers.
/* global Buffer */
import { deflateSync } from "node:zlib";

/** Packed 1-bit rows: a white field with black strokes `stroke` px wide, slanted and level, like the lines of a formula. */
export function strokeBits(width, height, stroke = 6) {
  const rowBytes = (width + 7) >> 3;
  const bits = Buffer.alloc(rowBytes * height, 0xff);
  const clear = (x, y) => { if (x >= 0 && x < width) bits[y * rowBytes + (x >> 3)] &= ~(128 >> (x & 7)); };
  const step = Math.max(40, width >> 5);
  for (let y = 0; y < height; y++) {
    for (let x = (y >> 1) % step; x < width; x += step) for (let i = 0; i < stroke; i++) clear(x + i, y);
    if (y % (height >> 2 || 1) < stroke) for (let x = width >> 3; x < width - (width >> 3); x++) clear(x, y);
  }
  return bits;
}

/** Bytes that are different from their neighbours, the same every run. */
export const noise = (length) => Buffer.from({ length }, (_, i) => (i * 2654435761) >>> 24);

/** One layer: { width, height, space: "DeviceRGB"|"DeviceGray", bits: 1|8, data, decode? }. `image.smask` is another one. */
export function imagePdf(images) {
  const objects = [];
  const add = (body) => objects.push(body);
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<<${dict}/Length ${data.length}>>stream\n`), data, Buffer.from("\nendstream")]);
  const layer = (image, smask) => add(stream(
    `/Type/XObject/Subtype/Image/Width ${image.width}/Height ${image.height}/ColorSpace/${image.space}/BitsPerComponent ${image.bits}` +
    `/Filter/FlateDecode${image.decode ? `/Decode[${image.decode}]` : ""}${smask ? `/SMask ${smask} 0 R` : ""}`, deflateSync(image.data, { level: 1 })));
  add("<</Type/Catalog/Pages 2 0 R>>");
  add(null);
  const pages = images.map((image) => {
    const smask = image.smask ? layer(image.smask) : 0;
    const id = layer(image, smask);
    const contents = add(stream("", Buffer.from("q 300 0 0 81 30 100 cm /Im Do Q")));
    return add(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 360 270]/Resources<</XObject<</Im ${id} 0 R>>>>/Contents ${contents} 0 R>>`);
  });
  objects[1] = `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((p) => `${p} 0 R`).join(" ")}]>>`;
  const parts = [Buffer.from("%PDF-1.7\n")];
  const offsets = [];
  let at = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(at);
    const part = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(body), Buffer.from("\nendobj\n")]);
    parts.push(part);
    at += part.length;
  });
  const xref = offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${at}\n%%EOF`));
  return new Uint8Array(Buffer.concat(parts));
}

/** A small formula as PowerPoint writes it: a 2×2 colour under a huge 1-bit soft mask. */
export const formulaImage = (width = 18000, height = 4850) => ({
  width: 2, height: 2, space: "DeviceRGB", bits: 8, data: Buffer.alloc(12, 0x20),
  smask: { width, height, space: "DeviceGray", bits: 1, data: strokeBits(width, height, 24), decode: "1 0" },
});
