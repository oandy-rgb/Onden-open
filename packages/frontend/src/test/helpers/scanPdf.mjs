// The three kinds of scanned page pdf.js decodes with WebAssembly, each a PDF made in code: a page filled by one picture.
// CCITT and JBIG2: white with a black stripe down the middle quarter. JPEG 2000: an even mid grey.
/* global Buffer */

const WIDTH = 64;
const HEIGHT = 64;

const fromBits = (bits) => Buffer.from(bits.padEnd(Math.ceil(bits.length / 8) * 8, "0").match(/.{8}/g).map((byte) => parseInt(byte, 2)));
const u16 = (n) => [n >> 8, n & 255];
const u32 = (n) => [...u16(n >>> 16), ...u16(n & 65535)];

/** Group 4 (MMR) rows, 1 = black: the first says "16 white, 16 black, white to the end", each other one "as above". */
function stripeG4() {
  const first = "001" + "101010" + "0000010111" + "1";
  const eofb = "000000000001".repeat(2);
  return fromBits(first + "111".repeat(HEIGHT - 1) + eofb);
}

/** A JBIG2 page of one generic region coded the same way (embedded form, as a PDF holds it). */
function stripeJbig2() {
  const segment = (number, type, data) => Buffer.from([...u32(number), type, 0, 1, ...u32(data.length), ...data]);
  const page = [...u32(WIDTH), ...u32(HEIGHT), ...u32(0), ...u32(0), 0, ...u16(0)];
  const region = [...u32(WIDTH), ...u32(HEIGHT), ...u32(0), ...u32(0), 0, 1, ...stripeG4()];
  return Buffer.concat([segment(0, 48, page), segment(1, 38, region)]);
}

/** A JPEG 2000 codestream of one 8-bit component whose one packet is empty: every coefficient 0, so every sample 128. */
function greyJ2k() {
  const marker = (code, body) => [0xff, code, ...u16(body.length + 2), ...body];
  const siz = marker(0x51, [...u16(0), ...u32(WIDTH), ...u32(HEIGHT), ...u32(0), ...u32(0), ...u32(WIDTH), ...u32(HEIGHT), ...u32(0), ...u32(0), ...u16(1), 7, 1, 1]);
  const cod = marker(0x52, [0, 0, ...u16(1), 0, 0, 4, 4, 0, 1]);
  const qcd = marker(0x5c, [0x40, 8 << 3]);
  const packet = [0x00];
  const tile = [0xff, 0x90, ...u16(10), ...u16(0), ...u32(14 + packet.length), 0, 1, 0xff, 0x93, ...packet];
  return Buffer.from([0xff, 0x4f, ...siz, ...cod, ...qcd, ...tile, 0xff, 0xd9]);
}

const PICTURES = {
  ccitt: () => ({ dict: `/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/CCITTFaxDecode/DecodeParms<</K -1/Columns ${WIDTH}/Rows ${HEIGHT}>>`, data: stripeG4() }),
  "ccitt-mask": () => ({ dict: `/ImageMask true/BitsPerComponent 1/Filter/CCITTFaxDecode/DecodeParms<</K -1/Columns ${WIDTH}/Rows ${HEIGHT}>>`, data: stripeG4() }),
  jbig2: () => ({ dict: "/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/JBIG2Decode", data: stripeJbig2() }),
  jpx: () => ({ dict: "/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/JPXDecode", data: greyJ2k() }),
};

export const SCAN_KINDS = Object.keys(PICTURES);

/** A page of typed lines with one small picture on it that is damaged: only that picture cannot be shown. */
export function partlyBrokenPdf() {
  const lines = [360, 310, 260, 210, 160].map((y, i) => `BT /F 18 Tf 30 ${y} Td (Line ${i + 1}: the words of this page stay readable.) Tj ET`).join(" ");
  const content = `${lines} q 80 0 0 80 160 40 cm /Im Do Q`;
  const damaged = "not a picture";
  return pdfOf([
    "<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Count 1/Kids[3 0 R]>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Resources<</Font<</F 4 0 R>>/XObject<</Im 5 0 R>>>>/Contents 6 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    `<</Type/XObject/Subtype/Image/Width ${WIDTH}/Height ${HEIGHT}/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/JPXDecode/Length ${damaged.length}>>stream\n${damaged}\nendstream`,
    `<</Length ${content.length}>>stream\n${content}\nendstream`,
  ]);
}

/** A PDF file of `objects` (numbered from 1, the first the catalog). */
function pdfOf(objects) {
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

/** The PDF of `kinds`, a page each. */
export function scanPdf(kinds = ["ccitt", "jbig2", "jpx"]) {
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", null];
  const add = (body) => objects.push(body);
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<<${dict}/Length ${data.length}>>stream\n`), data, Buffer.from("\nendstream")]);
  const pages = kinds.map((kind) => {
    const { dict, data } = PICTURES[kind]();
    const image = add(stream(`/Type/XObject/Subtype/Image/Width ${WIDTH}/Height ${HEIGHT}${dict}`, data));
    const contents = add(stream("", Buffer.from("q 400 0 0 400 0 0 cm /Im Do Q")));
    return add(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Resources<</XObject<</Im ${image} 0 R>>>>/Contents ${contents} 0 R>>`);
  });
  objects[1] = `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((p) => `${p} 0 R`).join(" ")}]>>`;
  return pdfOf(objects);
}

/** A page of Chinese in a font the file names but does not carry, coded by a predefined character map (UniCNS-UCS2-H), as
 *  many generators write it: without that map pdf.js cannot read a letter of it. */
export function unembeddedChinesePdf(text = "作業系統") {
  const hex = [...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const content = `BT /F 40 Tf 40 200 Td <${hex}> Tj ET`;
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Count 1/Kids[3 0 R]>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Resources<</Font<</F 4 0 R>>>>/Contents 7 0 R>>",
    "<</Type/Font/Subtype/Type0/BaseFont/MingLiU/Encoding/UniCNS-UCS2-H/DescendantFonts[5 0 R]>>",
    "<</Type/Font/Subtype/CIDFontType0/BaseFont/MingLiU/CIDSystemInfo<</Registry(Adobe)/Ordering(CNS1)/Supplement 0>>/FontDescriptor 6 0 R>>",
    "<</Type/FontDescriptor/FontName/MingLiU/Flags 4/FontBBox[0 0 1000 1000]/ItalicAngle 0/Ascent 880/Descent -120/CapHeight 880/StemV 80>>",
    `<</Length ${content.length}>>stream\n${content}\nendstream`,
  ];
  let body = "%PDF-1.7\n";
  const offsets = objects.map((object, i) => { const at = body.length; body += `${i + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${body.length}\n%%EOF`;
  return new Uint8Array(Buffer.from(body));
}
