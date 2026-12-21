// What a model reads of a note (services/noteTextForAi.ts), without a database: the PDF reading getNode and the harness share,
// and the block text with its cut.
import { describe, expect, it } from "vitest";
import { NOTE_BLOCK_UNITS, notePdfForAi, noteTextForAi } from "../services/noteTextForAi.js";

// The heading noteTextForAi puts before a PDF's text (kept private there; the words are what a model reads).
const PDF_TEXT_HEADING = "--- Text extracted from this note's PDF pages (the file, not the person's own writing) ---";

const pages = JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: "/api/media/a.pdf", from: 1, to: null }] });
const pdfNote = (pdfText?: Record<string, string>) => [
  { key: "note_pages", value: pages },
  ...(pdfText ? [{ key: "pdf_text", value: JSON.stringify(pdfText) }] : []),
];

describe("notePdfForAi", () => {
  it("reads a note whose pages are a PDF: the summary and the page texts", () => {
    const pdf = notePdfForAi(pdfNote({ "r1:1": "第一題", "r1:2": "第二題" }), "");
    expect(pdf).toEqual({ summary: expect.stringContaining("in pdf_text"), text: "第一題\n第二題", textInBody: false, recognised: "" });
  });
  it("is nothing for a note that is not a PDF (negative control)", () => {
    expect(notePdfForAi([{ key: "status", value: "x" }], "body")).toEqual({ summary: null, text: "", textInBody: false, recognised: "" });
  });
});

describe("noteTextForAi", () => {
  it("puts the body first, then the PDF's text under its heading", () => {
    const text = noteTextForAi("我的想法", notePdfForAi(pdfNote({ "r1:1": "題目一" }), "我的想法"), NOTE_BLOCK_UNITS);
    expect(text).toBe(`我的想法\n\n${PDF_TEXT_HEADING}\n題目一`);
  });
  it("text recognised on a scanned page is said to be so, right under the heading; a PDF's own text layer is not (negative control)", () => {
    const lines = (source: string) => ({ key: "pdf_lines", value: JSON.stringify({ "r1:1": { source, lines: [{ text: "題目一", box: [0, 0, 10, 10] }] } }) });
    const scanned = noteTextForAi("", notePdfForAi([...pdfNote({ "r1:1": "題目一" }), lines("ocr")], ""), NOTE_BLOCK_UNITS);
    expect(scanned).toBe(`${PDF_TEXT_HEADING}\nThe text of 1 scanned page was recognised from the page picture (OCR) and may contain misread words: say so when quoting it.\n題目一`);
    const printed = noteTextForAi("", notePdfForAi([...pdfNote({ "r1:1": "題目一" }), lines("pdf")], ""), NOTE_BLOCK_UNITS);
    expect(printed).toBe(`${PDF_TEXT_HEADING}\n題目一`);
  });
  it("a PDF with no text says none could be extracted, never an empty note", () => {
    const text = noteTextForAi("", notePdfForAi(pdfNote(), ""), NOTE_BLOCK_UNITS);
    expect(text).toContain("no text could be extracted");
  });
  it("an older PDF note (text in the body) is the body alone", () => {
    const pdf = notePdfForAi([{ key: "pdf_url", value: "/api/media/a.pdf" }, { key: "pdf_text", value: JSON.stringify({ "1": "舊文字" }) }], "舊文字");
    expect(noteTextForAi("舊文字", pdf, NOTE_BLOCK_UNITS)).toBe("舊文字");
  });
  it("a cut says how much is left and points at getNode's pdf_text", () => {
    const pdf = notePdfForAi(pdfNote({ "r1:1": "字".repeat(500) }), "");
    const text = noteTextForAi("", pdf, 100);
    const shown = PDF_TEXT_HEADING.length + 1;
    expect(text.startsWith(`${PDF_TEXT_HEADING}\n字`)).toBe(true);
    expect(text).toContain(`[${shown + 500 - 100} more characters`);
    expect(text).toContain("getNode");
    expect(text).toContain("pdf_text");
  });
  it("a text within the limit is not cut (negative control)", () => {
    expect(noteTextForAi("短", null, 100)).toBe("短");
  });
});
