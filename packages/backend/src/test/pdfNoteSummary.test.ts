import { describe, expect, it } from "vitest";
import { pdfNoteSummary } from "../services/agentTools/pdfNoteSummary.js";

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
});
