// Small PDFs written here byte by byte, so no test needs a file kept in the repo. A correct cross-reference table, so a
// strict reader opens them without repairing.

type PdfObject = string | { dict?: string; stream: Buffer | string };

/** The PDF of `objects`, numbered from 1; object 1 is the catalog. `trailer`: entries added to the trailer dictionary. */
function pdfFile(objects: PdfObject[], trailer = ""): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")];
  const offsets: number[] = [];
  let length = parts[0]!.length;
  const push = (bytes: Buffer | string) => { const b = typeof bytes === "string" ? Buffer.from(bytes, "latin1") : bytes; parts.push(b); length += b.length; };
  objects.forEach((object, i) => {
    offsets.push(length);
    push(`${i + 1} 0 obj\n`);
    if (typeof object === "string") push(object);
    else {
      const stream = typeof object.stream === "string" ? Buffer.from(object.stream, "latin1") : object.stream;
      push(`<< ${object.dict ?? ""} /Length ${stream.length} >>\nstream\n`);
      push(stream);
      push("\nendstream");
    }
    push("\nendobj\n");
  });
  const xref = length;
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
  push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

/** A PDF of `pages` pages, 300 × 400 points, each with a black 100 × 100 square whose lower-left corner is at (50, 50) — in a
 *  picture of the page (top-left origin) the square covers x 50…150, y 250…350 of 300 × 400. `pages` = 0 gives bytes that
 *  are not a PDF at all. */
export function smallPdf(pages: number): Buffer {
  if (pages === 0) return Buffer.from("%PDF-1.4\nnot really a pdf\n%%EOF\n", "latin1");
  return pdfFile([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(" ")}] /Count ${pages} >>`,
    ...Array.from({ length: pages }, () => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents ${3 + pages} 0 R >>`),
    { stream: "0 0 0 rg 50 50 100 100 re f" },
  ]);
}

/** A one-page PDF locked with a password (the standard handler; no password opens it, the empty one included). */
export function lockedPdf(): Buffer {
  const key = "5a".repeat(32);
  return pdfFile([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>",
    `<< /Filter /Standard /V 1 /R 2 /P -4 /O <${key}> /U <${key}> >>`,
  ], `/Encrypt 4 0 R /ID [<${"11".repeat(16)}> <${"11".repeat(16)}>] `);
}

/** One line of text on a textPdf page, 48 pt, starting at x = 20 with its baseline at y. */
export type PdfLine = { y: number; font: PdfFont; hex: string };
export type PdfFont =
  /** A simple font the file only names (no font program). */
  | { kind: "named"; base: string }
  /** A font whose program the file carries (an OpenType file). */
  | { kind: "embedded"; program: Buffer }
  /** A composite font the file only names: two bytes a character, each 48 pt wide. `toUnicode[i]` is the text of code i + 1. */
  | { kind: "composite"; base: string; encoding: string; ordering: string; toUnicode?: string };

const utf16 = (text: string) => Buffer.from(text, "utf16le").swap16().toString("hex");
/** The codes of `text` for a composite font: UTF-16 (the Uni… encodings), or 1, 2, 3… (Identity-H with a ToUnicode map). */
export const hexCodes = {
  utf16,
  latin: (text: string) => Buffer.from(text, "latin1").toString("hex"),
  counted: (text: string) => Array.from(text, (_, i) => (i + 1).toString(16).padStart(4, "0")).join(""),
};

/** A page 400 × 200 points with `lines` of text. */
export function textPdf(lines: PdfLine[]): Buffer {
  const objects: PdfObject[] = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "", ""];
  const add = (object: PdfObject) => objects.push(object);
  const fonts = lines.map(({ font }) => {
    if (font.kind === "named") return add(`<< /Type /Font /Subtype /Type1 /BaseFont /${font.base} >>`);
    if (font.kind === "embedded") {
      const file = add({ dict: "/Subtype /OpenType", stream: font.program });
      const descriptor = add(`<< /Type /FontDescriptor /FontName /Embedded /Flags 32 /FontBBox [-1000 -500 3000 1500] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 /FontFile3 ${file} 0 R >>`);
      return add(`<< /Type /Font /Subtype /TrueType /BaseFont /Embedded /Encoding /WinAnsiEncoding /FontDescriptor ${descriptor} 0 R >>`);
    }
    const descriptor = add(`<< /Type /FontDescriptor /FontName /${font.base} /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>`);
    const descendant = add(`<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${font.base} /CIDSystemInfo << /Registry (Adobe) /Ordering (${font.ordering}) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /DW 1000 >>`);
    let map = "";
    if (font.toUnicode) {
      const pairs = Array.from(font.toUnicode, (c, i) => `<${(i + 1).toString(16).padStart(4, "0")}> <${utf16(c)}>`);
      const cmap = add({ stream: `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange ${pairs.length} beginbfchar ${pairs.join(" ")} endbfchar endcmap end end` });
      map = `/ToUnicode ${cmap} 0 R`;
    }
    return add(`<< /Type /Font /Subtype /Type0 /BaseFont /${font.base} /Encoding /${font.encoding} /DescendantFonts [${descendant} 0 R] ${map} >>`);
  });
  const content = add({ stream: lines.map((line, i) => `BT /F${i} 48 Tf 20 ${line.y} Td <${line.hex}> Tj ET`).join("\n") });
  objects[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << ${fonts.map((n, i) => `/F${i} ${n} 0 R`).join(" ")} >> >> /Contents ${content} 0 R >>`;
  objects[3] = "null";
  return pdfFile(objects);
}

/** A page 300 × 400 points with nothing in its content: a black square annotation at (50, 250) and two text fields, both
 *  holding "MMMM" — one with its appearance stored in the file, one the reader has to draw from the value. */
export function annotatedPdf(): Buffer {
  return pdfFile([
    "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R 8 0 R] /NeedAppearances true /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 9 0 R >> >> >> >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [4 0 R 6 0 R 8 0 R] >>",
    "<< /Type /Annot /Subtype /Square /Rect [50 250 150 350] /F 4 /C [0 0 0] /IC [0 0 0] /AP << /N 5 0 R >> >>",
    { dict: "/Type /XObject /Subtype /Form /BBox [0 0 100 100]", stream: "0 g 0 0 100 100 re f" },
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (stored) /V (MMMM) /Rect [50 150 250 190] /F 4 /DA (/Helv 30 Tf 0 g) /AP << /N 7 0 R >> >>",
    { dict: "/Type /XObject /Subtype /Form /BBox [0 0 200 40] /Resources << /Font << /Helv 9 0 R >> >>", stream: "/Tx BMC BT /Helv 30 Tf 0 g 2 10 Td (MMMM) Tj ET EMC" },
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (value) /V (MMMM) /Rect [50 50 250 90] /F 4 /DA (/Helv 30 Tf 0 g) /P 3 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]);
}
