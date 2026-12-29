// Public surface of lib/pdf. Older callers still import the files directly
// (grandfathered in eslint-rules/module-entry-allowlist.json); new imports go
// through here.
//
//   pdfjs       — loadPdfCore(): the one pdf.js loader (legacy build + vendored worker)
//   pdfAdapter  — the PDF note's ink_data envelope (InkMultiPageDoc) and its edits/summaries
//   pageUnits   — a PDF note's drawing as pages in page units (what each page's ink engine
//                 loads and saves), converted from / written to the older fields

export { addPdfsToNotePages, createPdfNote, PDF_TEXT_FAILED_MESSAGE, takePdfPageText, type PdfFileChoice } from "./pdfNote";
export { keepDecoders, loadPdfCore, openPdf, PDF_WORKER_SRC, type PdfJsCore } from "./pdfjs";
export { drawPdfPage, releasePdfPage } from "./drawPage";
export type { PageViewportLike } from "./coords";
export { emptyPageDoc, pagesFromLegacy, pdfPageDoc, pdfWithOnly, readPdfInk, recordFrame, setPdfPageDoc, withUnits } from "./pageUnits";
export {
  addDrawingToPage,
  addShapeToPage,
  decodePdfInk,
  describeInkValueChange,
  diffMultiPage,
  drawingStrokeId,
  drawingStrokesToInk,
  emptyMultiPageDoc,
  summarizeInkValue,
  type InkMultiPageDoc,
  type PdfDrawingStroke,
  type PdfShapeData,
} from "./pdfAdapter";
// A passage's marks on a page and the passage a drag names (pure; the PDF tab's 「劃線」), and a quoted area of a page drawn
// as a picture (a `![[筆記|ink=…]]` embed of a PDF page).
export { locateQuote, quoteBetween, textItemsOf, type PageQuote, type PageRect, type PageTextItem } from "./locateQuote";
export { pdfRegionPicture } from "./regionPicture";
// A page's text with where it is (`pdf_lines`, and `pdf_text` made from it): read from the file's text layer, or recognised on a scanned
// page (OCR, in the browser, tesseract.js loaded only when a page needs it); the scanned page's lines as runs and as pdf.js text content.
export { extractPdfTextByPage, pageLinesOf } from "./extractText";
export { itemsOfLines, linesOfItems, textContentOfLines } from "./pageLines";
export { addPdfPageLines, readPdfPageText, type StoredPdfPageText } from "./pdfPageText";
export { OCR_PAGES_PER_RUN, readMissingPageText, type OcrEngine, type OcrOutcome, type OcrProgress, type OcrTarget } from "./ocr";
export { OCR_ASSETS_PATH, tesseractEngine } from "./ocrEngine";
