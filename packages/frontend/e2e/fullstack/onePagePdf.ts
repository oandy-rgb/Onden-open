/** A one-page A4 PDF with one line of Helvetica text. */
export function onePagePdf(line: string): string {
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>",
    null as string | null,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  const c = `BT /F1 28 Tf 72 720 Td (${line}) Tj ET`;
  objs[3] = `<</Length ${c.length}>>stream\n${c}\nendstream`;
  let pdf = "%PDF-1.4\n"; const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj${o}endobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
}
