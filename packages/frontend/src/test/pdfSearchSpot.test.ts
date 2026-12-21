import { describe, expect, it } from "vitest";
import { setPendingPdfSpot, takePendingPdfSpot } from "../lib/findInNote";

// A search hit in a note's PDF text (server search `pdf_hit`) is handed to the note's 「手寫」 tab once: the tab that opens takes it
// and scrolls there (modules/handwriting/NotePagesBook); the e2e regionQuoteText.mjs drives the scroll in a real engine.

describe("where a search hit in a PDF's text is waits for that note's 「手寫」 tab", () => {
  it("is taken once, by that note only", () => {
    setPendingPdfSpot("n1", { page: "r1:2", y: 404 });
    expect(takePendingPdfSpot("n2")).toBeNull();
    expect(takePendingPdfSpot("n1")).toEqual({ page: "r1:2", y: 404 });
    expect(takePendingPdfSpot("n1")).toBeNull();
  });
  it("a result without a place clears an older one (the note opens as usual)", () => {
    setPendingPdfSpot("n1", { page: "r1:1", y: 10 });
    setPendingPdfSpot("n1", undefined);
    expect(takePendingPdfSpot("n1")).toBeNull();
  });
});
