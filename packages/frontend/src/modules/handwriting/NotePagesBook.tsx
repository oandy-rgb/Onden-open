// The 「手寫」 tab of a note whose pages are listed in `note_pages` (modules/handwriting/notePagesBook.ts): the same notebook surface
// (components/InkNodeView over the page book) with a page's file as its background, one PDF open per file. Loaded only for such a
// note, so pdf.js stays off the path of an ordinary 「手寫」 tab.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { decodeNotePages, insertBlankPage, notePagesFiles, encodeNotePages, mergeNotePages, removeNotePage, type NotePages } from "@onden/markdown/note-pages";
import { noteDoc, type InkPages } from "@onden/markdown/ink";
import InkNodeView, { type NotePagesSurface, type PageBookApi } from "../../components/InkNodeView";
import type { PageImagesSource } from "../../lib/pageImages";
import type { PageTextSource } from "../../lib/pageText";
import { MARK_TOOL, PdfMarkLayer, PdfPageBackground, usePdfDocument, usePdfPageShapes, type LoadedPdf } from "../../components/pdf";
import { confirmDialog } from "../../components/ConfirmDialog";
import { saveNotePages, writeErrors, type InkSaveOptions } from "../../lib/data";
import { addToast } from "../../lib/appStore";
import { t as translate, useT } from "../../lib/i18n";
import { buildNoteBook, pagesToStore, type FileState } from "./notePagesBook";
import { removePageFromLayers } from "./pageLayers";
import { usePdfMarks } from "./usePdfMarks";
import { useScanReading } from "./useScanReading";
import { ScanReadingBar } from "./ScanReadingBar";
import { takePendingPdfSpot } from "../../lib/findInNote";

type Props = {
  nodeId: string;
  list: NotePages;
  /** note_pages as stored (the base of a write that changes the list). */
  listValue: string;
  stored: InkPages;
  readOnly: boolean;
  readOnlyNotice?: string;
  save: (doc: NonNullable<ReturnType<typeof noteDoc>>, options?: InkSaveOptions) => void;
  /** At pen-up: the note's drawing holding only the strokes just drawn, stored the way `save` stores (lib/ink/surfaceSaver keepAdded). */
  keepAdded?: (doc: NonNullable<ReturnType<typeof noteDoc>>) => void;
  /** Online: a page can be deleted (its layers are read from the server first). */
  online: boolean;
  /** 「＋ 新增一頁」: the host opens its sheet. `after`: the page the new ones go after ("end": the last), `number` that page's
   *  number as the person sees it; `blank` adds a blank page there; `list`/`listValue` the list as this book has it now. */
  onAddPages: (place: { after: string | "end"; number: number | null; blank: () => void; list: NotePages; listValue: string }) => void;
  /** The note's text boxes and pictures, as the host read them (hooks/usePageLayerSources): drawn over the PDF page, under the strokes,
   *  as on every page surface. */
  pageText?: PageTextSource;
  pageImages?: PageImagesSource;
  /** The surface, for the host too (a picture dropped or pasted on the tab). */
  onSurfaceReady?: (surface: NotePagesSurface) => void;
};

type Opened = { state: FileState; pdf: LoadedPdf | null };

/** Opened at a search hit's line: this many page units above it are shown too. */
const SPOT_MARGIN_UNITS = 60;

/** Opens one file and says what it found; draws nothing. */
function PdfFile({ file, onOpened }: { file: string; onOpened: (file: string, opened: Opened) => void }) {
  const { pdf, error } = usePdfDocument(file);
  const shapes = usePdfPageShapes(pdf?.doc ?? null);
  useEffect(() => {
    if (error) onOpened(file, { state: { status: "missing" }, pdf: null });
    else if (pdf && shapes) onOpened(file, { state: { status: "ready", shape: { count: shapes.count, ratio: shapes.ratio } }, pdf });
  }, [file, pdf, shapes, error, onOpened]);
  return null;
}

export default function NotePagesBook({ nodeId, list: initialList, listValue, stored, readOnly, readOnlyNotice, save, keepAdded, online, onAddPages, pageText, pageImages, onSurfaceReady: hostSurfaceReady }: Props) {
  const t = useT();
  const [list, setList] = useState(initialList);
  const listValueRef = useRef(listValue);
  const [opened, setOpened] = useState<Record<string, Opened>>({});
  const onOpened = useCallback((file: string, next: Opened) => setOpened((cur) => (cur[file]?.state.status === next.state.status && cur[file]?.pdf === next.pdf && cur[file]?.state === next.state ? cur : { ...cur, [file]: next })), []);
  const files = useMemo(() => notePagesFiles(list), [list]);
  const states = useMemo(() => Object.fromEntries(Object.entries(opened).map(([file, o]) => [file, o.state])), [opened]);
  const book = useMemo(() => buildNoteBook(list, stored, states), [list, stored, states]);
  // The surface lays its pages out once, when the files are open (or known to be missing); a page's shape that is read later only changes its size.
  const laidOut = useRef<{ pages: InkPages } | null>(null);
  if (book.settled && !laidOut.current) laidOut.current = { pages: book.pages };
  const bookApi = useRef<PageBookApi | null>(null);
  const bookRef = useRef(book);
  bookRef.current = book;

  const persist = (edited: InkPages, options?: InkSaveOptions) => {
    const doc = noteDoc(pagesToStore(edited, bookRef.current));
    if (doc && !readOnly) save(doc, options);
  };
  const keep = (added: InkPages) => {
    const doc = noteDoc(pagesToStore(added, bookRef.current));
    if (doc && !readOnly) keepAdded?.(doc);
  };
  const surface = useRef<NotePagesSurface | null>(null);
  const onSurfaceReady = useCallback((ready: NotePagesSurface) => { surface.current = ready; hostSurfaceReady?.(ready); }, [hostSurfaceReady]);
  const listRef = useRef(list);
  listRef.current = list;
  /** Every change of the list: written first (from the base this book has, so the server merges another device's change in), then
   *  shown; the pages on screen change after, through the surface. */
  const writeList = (next: NotePages) => {
    const value = encodeNotePages(next);
    void saveNotePages(nodeId, value, listValueRef.current);
    listValueRef.current = value;
    listRef.current = next;
    setList(next);
  };
  /** The number of a listed page as the person sees it; null for a page the list does not name. */
  const numberOf = (key: string): number | null => {
    const index = [...bookRef.current.entries.keys()].indexOf(key);
    return index < 0 ? null : index + 1;
  };

  // "+ Add page" (and the ⋯ menu's 「在這頁後面加一頁」): after the page on screen, cutting a PDF run there (insertBlankPage).
  const addPages = (page: string | null) => {
    const number = page === null ? null : numberOf(page);
    const after = page !== null && number !== null ? page : "end";
    onAddPages({
      after, number: after === "end" ? null : number, list: listRef.current, listValue: listValueRef.current,
      blank: () => {
        const added = insertBlankPage(listRef.current, after, Object.keys(stored.pages));
        if (!added) return;
        writeList(added.pages);
        surface.current?.insertBlankPage(added.key, after === "end" ? null : after);
      },
    });
  };

  // 「刪除這一頁」: asked first; the list loses the page (cut, removeNotePage), the strokes leave with it (the surface saves the
  // drawing without it), and so do its text boxes, pictures and PDF text. One undo right after puts all of it back; History keeps
  // the versions before (the drawing's and the list's).
  const removePage = (key: string) => {
    if (!online) { addToast(translate("Can't delete a page while offline. Connect to the internet and try again."), "info"); return; }
    const number = numberOf(key);
    const listed = !bookRef.current.unlisted.has(key);
    void (async () => {
      const ok = await confirmDialog(
        number === null ? translate("Delete this page? Its handwriting goes with it.") : translate("Delete page {n}? Its handwriting goes with it.", { n: number }),
        { title: translate("Delete page"), confirmLabel: translate("Delete page"), danger: true },
      );
      if (!ok || !surface.current) return;
      const pdf = bookRef.current.entries.get(key)?.pdf;
      const shape = pdf ? opened[pdf.file]?.state : undefined;
      const before = listRef.current;
      const next = listed ? removeNotePage(before, key, Object.keys(stored.pages), shape?.status === "ready" ? shape.shape.count : null) : before;
      if (!next) return;
      // The page before it, where an undo puts it back.
      const order = [...bookRef.current.entries.keys()];
      const previous = order[order.indexOf(key) - 1] ?? null;
      let restoreLayers: (() => void) | null;
      try {
        restoreLayers = await removePageFromLayers(nodeId, key);
      } catch (error) {
        addToast(writeErrors.message(error), "error");
        return;
      }
      if (listed) writeList(next);
      const deleted = listValueRef.current;
      const record = surface.current.removePage(key);
      addToast(translate("Page deleted."), "success", {
        label: translate("Undo"),
        onClick: () => {
          if (listed) {
            // The list as it was before, merged into the list as it is now (as the server merges it too): the page comes back,
            // pages added since stay.
            const back = decodeNotePages(mergeNotePages(deleted, encodeNotePages(before), listValueRef.current).merged);
            if (back.ok) writeList(back.pages);
          }
          if (record) surface.current?.restorePage(record, previous);
          restoreLayers?.();
        },
      });
    })();
  };
  const pageActions = readOnly ? undefined : { add: addPages, remove: removePage };

  // The pages without text (scans) read while the tab is open; their lines make their text layer and what 「劃線」 picks from.
  const openedPdfs = useMemo(() => Object.fromEntries(Object.entries(opened).map(([file, o]) => [file, o.pdf])), [opened]);
  const scans = useScanReading(nodeId, book.entries, openedPdfs, { enabled: !readOnly && online, settled: book.settled });

  // 「劃線」 on the PDF pages and 「引用」 of an area: both written into this note's own text (usePdfMarks).
  const marks = usePdfMarks(nodeId, readOnly);
  const pageTool = {
    entry: MARK_TOOL,
    layer: (record: InkPages["pages"][string], context: { near: boolean }, input: { active: boolean; stylusOnly: boolean; onPenSeen: () => void }) => {
      const pdf = bookRef.current.entries.get(record.key)?.pdf;
      const open = pdf && opened[pdf.file]?.pdf;
      if (!pdf || !open) return null;
      return <PdfMarkLayer pdf={open} pageNumber={pdf.page} pageSize={record.size} near={context.near} active={input.active}
        stylusOnly={input.stylusOnly} onPenSeen={input.onPenSeen} marks={marks.marksOf(pdf.file, pdf.page)} scanLines={scans.scanLines[record.key]}
        onHighlight={readOnly ? undefined : (quote) => marks.highlight(pdf.file, pdf.page, quote)} />;
    },
  };

  return (
    <>
      {files.map((file) => <PdfFile key={file} file={file} onOpened={onOpened} />)}
      <ScanReadingBar reading={scans.reading} onStop={scans.stop} onMore={() => void scans.more()} onDismiss={scans.dismiss} />
      {book.missing.length > 0 && <p className="handwriting-pane-notice" role="status">{t("A PDF of this note is not on this device yet. It appears when you are online.")}</p>}
      {laidOut.current && (
        <InkNodeView
          key={nodeId}
          initialPages={laidOut.current.pages}
          onPagesChange={persist}
          onAdded={keep}
          readOnly={readOnly}
          readOnlyNotice={readOnlyNotice}
          nodeId={nodeId}
          pageText={pageText}
          pageImages={pageImages}
          pageSizes={book.sizes}
          pageActions={pageActions}
          onSurfaceReady={onSurfaceReady}
          onBookReady={(api) => {
            bookApi.current = api;
            // Opened from a search hit in the PDF's text: to that page and line (a page the list does not show: nowhere).
            const spot = takePendingPdfSpot(nodeId);
            // A little above the line, so the line itself (and the one before it) is in view.
            if (spot && bookRef.current.entries.has(spot.page)) requestAnimationFrame(() => api.scrollToUnit(spot.page, Math.max(0, spot.y - SPOT_MARGIN_UNITS)));
          }}
          pageTool={pageTool}
          quoteAs={{ title: marks.title, nodes: marks.nodes }}
          quoteInto={readOnly ? undefined : marks.addRegion}
          background={(record, { box, near, tier }) => {
            const pdf = bookRef.current.entries.get(record.key)?.pdf;
            if (bookRef.current.unlisted.has(record.key)) return <p className="handwriting-unlisted-note">{t("This page is not in the note's page list.")}</p>;
            const open = pdf && opened[pdf.file]?.pdf;
            if (!pdf || !open) return null;
            return <PdfPageBackground pdf={open} pageNumber={pdf.page} box={box} near={near} tier={tier} scanLines={scans.scanLines[record.key]} onGoToPage={(n) => {
              const target = [...bookRef.current.entries.values()].find((e) => e.pdf?.file === pdf.file && e.pdf.page === n);
              if (target) bookApi.current?.scrollToPage(target.key);
            }} />;
          }}
        />
      )}
      {!laidOut.current && <div className="handwriting-pane" aria-busy="true" />}
    </>
  );
}
