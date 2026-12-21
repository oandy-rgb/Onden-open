import { describe, expect, it } from "vitest";
import { pdfNoteSummary } from "../services/pdfNoteSummary.js";

describe("getNode's pdf_note", () => {
  it("is absent for a note that is not a PDF", () => {
    expect(pdfNoteSummary([{ key: "status" }], "text")).toBeNull();
  });
  it("counts the extracted characters of a PDF note", () => {
    expect(pdfNoteSummary([{ key: "pdf_url" }], "  hello world ")).toContain("holds 11 characters");
  });
  it("says no text could be extracted when the body is empty", () => {
    expect(pdfNoteSummary([{ key: "pdf_url" }], "  \n")).toContain("no text could be extracted");
    expect(pdfNoteSummary([{ key: "pdf_url" }], null)).toContain("no text could be extracted");
  });
});

describe("getNode's pdf_note for a note whose pages are a PDF", () => {
  const pages = (runs: unknown[]) => [{ key: "note_pages", value: JSON.stringify({ version: 1, runs }) }];
  const pdfRun = { id: "r1", kind: "pdf", file: "/api/media/a.pdf", from: 1, to: null };
  it("says the text is in pdf_text and counts it", () => {
    expect(pdfNoteSummary(pages([pdfRun]), "", " page words ")).toContain("10 characters of text extracted from it are in pdf_text");
  });
  it("says no text could be extracted when there is none", () => {
    expect(pdfNoteSummary(pages([pdfRun]), "my own notes", "")).toContain("no text could be extracted");
  });
  it("is absent for pages that are only blank pages (negative control)", () => {
    expect(pdfNoteSummary(pages([{ id: "b1", kind: "blank" }]), "", "")).toBeNull();
  });
  it("says how many pages were recognised on a scan (OCR) and that their text may be misread; not for a PDF's own text layer", () => {
    const lines = (pagesOf: Record<string, unknown>) => ({ key: "pdf_lines", value: JSON.stringify(pagesOf) });
    const ocr = { source: "ocr", lines: [{ text: "辨識", box: [0, 0, 10, 10] }] };
    const said = pdfNoteSummary([...pages([pdfRun]), lines({ "r1:1": ocr, "r1:2": ocr, "r1:3": { source: "ocr", lines: [] } })], "", "辨識\n辨識")!;
    expect(said).toContain("The text of 2 scanned pages was recognised from the page picture (OCR)");
    expect(said).toContain("misread");
    // Negative control: lines from the file's own text layer are not recognised text.
    expect(pdfNoteSummary([...pages([pdfRun]), lines({ "r1:1": { source: "pdf", lines: [{ text: "x", box: [0, 0, 1, 1] }] } })], "", "x")).not.toContain("OCR");
  });
});
