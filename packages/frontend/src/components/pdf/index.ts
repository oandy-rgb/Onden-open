// Public surface of components/pdf: the PDF note's own pieces for the page book.
//
//   PdfPageBackground — a PDF page as a book page's background (canvas, selectable text, links)
//   PdfPageHighlights — a page's saved text and area highlights (the older whole-PDF note)
//   PdfMarkLayer      — a page's highlights that are excerpts in the note, and the 「劃線」 tool
//   usePdfDocument, usePdfPageShapes — a PDF opened for the book, and its pages' shapes

export { PdfPageBackground, type PdfPageBackgroundProps } from "./PdfPageBackground";
export { PdfPageHighlights } from "./PdfHighlights";
export { usePdfDocument, usePdfPageShapes, type LoadedPdf, type PdfPageShapes } from "./usePdfDocument";
export { default as PdfMarkLayer, type PdfPageMark } from "./PdfMarkLayer";
export { MARK_TOOL } from "./markTool";
