// The 「手寫」 tab of a note: a stack of fixed pages to write on, drawn by the same notebook surface a handwriting
// note's content tab is (components/InkNodeView over the page book). The strokes are the note's own attribute
// `note_ink` (not `ink_data`, so the note's text stays its content tab), loaded and saved through the same path the
// handwriting note uses (lib/ink/store, lib/ink/surfaceSaver → lib/data saveInk).
// 「＋ 新增一頁」 opens AddPageSheet: a blank page, or pages of PDF files, after the page on screen. A PDF dropped on the tab becomes
// pages after its last one (lib/fileIntake "into-pages"). Adding PDF pages closes the surface first, so its strokes are saved, and
// reads the pages again once the list is written (lib/pdf addPdfsToNotePages). A picture dropped or pasted on the tab is put on the
// page on screen, as the toolbar's 「插入」 puts one (NotePagesSurface insertImages).
// The text boxes and pictures on the pages (`page_text`, `page_images`) are read with the strokes and handed to the surface the way
// the 「內容」 tab hands them (hooks/usePageLayerSources); reading again after a version is put back from History reads them too.
import { Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent } from "react";
import { INK_DATA_ATTR, NOTE_INK_ATTR, contentInkPageKeys, inkHasContent, isInkReadOnly, noteDoc, notePages, type InkPages, decodeInk } from "@onden/markdown/ink";
import { NOTE_PAGES_ATTR } from "@onden/markdown/contract";
import { decodeNotePages, mintPageId } from "@onden/markdown/note-pages";
import type { NotePagesSurface } from "../../components/InkNodeView";
import type { PdfFileChoice } from "../../lib/pdf";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { useDrawingRestoreSerial } from "../../hooks/useDrawingRestoreSerial";
import { loadInkAttributes, notifyInkReadOnly } from "../../lib/ink";
import { OpenBook, watchBook } from "./openBook";
import { uploadMedia, writeErrors, type InkSaveOptions } from "../../lib/data";
import { addToast, useOnline } from "../../lib/appStore";
import { goesIntoPages, goesOntoPage } from "../../lib/fileIntake";
import { PAGE_LAYER_ATTRS, usePageLayerSources } from "../../hooks/usePageLayerSources";
import { t as translate, useT } from "../../lib/i18n";
import type { NoteViewPaneProps } from "../types";
import "./handwritingPane.css";

// A tab without a page list on a note whose 「內容」 is a handwriting page has no picture layer (both would be the page `page`):
// a picture dropped or pasted there is not uploaded, and this says where it can go instead.
const NO_PICTURES_HERE = "Pictures can't be added to this tab, because this note's Content tab is already a handwriting page. Add them on the Content tab instead.";

const InkNodeView = lazyWithReload(() => import("../../components/InkNodeView"));
const NotePagesBook = lazyWithReload(() => import("./NotePagesBook"));
const AddPageSheet = lazyWithReload(() => import("./AddPageSheet"), { floats: true });

type Loaded = {
  book: OpenBook;
  beginImport: ReturnType<typeof watchBook>["beginImport"];
  nodeId: string; readOnly: boolean; pageText: string | null; pageImages: string | null; pageStickers: string | null;
  /** The note's 「內容」 tab is a handwriting page (`ink_data`, the old shape): its text boxes and pictures are under the key `page`,
   *  the key of this tab's first page when it has no page list. Such a tab shows no text boxes or pictures, so the two never share
   *  them (a page list names its pages otherwise, and an old PDF note keys its pages `pdf:<n>`). */
  layersOfContent: boolean;
};
/** Where 「＋ 新增一頁」 puts pages, while its sheet is open. */
type AddPlace = { after: string | "end"; number: number | null; blank: () => void };

/** The PDFs among dropped files. */
const droppedPdfs = (event: DragEvent): File[] => [...(event.dataTransfer?.files ?? [])].filter(goesIntoPages);
/** The pictures among dropped or pasted files. */
const pictures = (files: FileList | null | undefined): File[] => [...(files ?? [])].filter(goesOntoPage);
/** A paste aimed at something typed into (a text box on the page): its own paste, not a picture for the page. */
const pastesIntoText = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "INPUT");

/** A notebook that has pages of its own but no page list cannot take a PDF yet: its first page has no place in a list. */
const hasOwnPages = (pages: InkPages): boolean =>
  Object.entries(pages.pages).some(([key, page]) => key !== "page" || inkHasContent(page.doc));

export default function HandwritingPane({ node, canEdit }: NoteViewPaneProps) {
  const t = useT();
  const nodeId = node.id;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // A version put back from History: this pane loads it again.
  const drawingRestored = useDrawingRestoreSerial(nodeId);
  const online = useOnline();
  // A dropped PDF is being added: the surface is closed meanwhile, and the pages load again after.
  const [adding, setAdding] = useState(false);
  const [place, setPlace] = useState<AddPlace | null>(null);
  // The surface on screen: a notebook without a page list adds its blank pages there (no list to write); both paths take dropped
  // and pasted pictures there.
  const surface = useRef<NotePagesSurface | null>(null);
  const onSurfaceReady = useCallback((ready: NotePagesSurface) => { surface.current = ready; }, []);

  useEffect(() => {
    let serial = 0;
    const watcher = watchBook(nodeId, drawingRestored, (busy) => {
      const request = ++serial;
      setLoaded(null);
      setPlace(null);
      setAdding(busy);
      if (!busy) void load(request);
    });
    async function load(request: number) {
      // The server, or the local mirror while this note's attribute writes are still queued or the network is down.
      const { note_ink: stored, note_pages: listValue, page_text: pageText, page_images: pageImages, page_stickers: pageStickers, ink_data: contentInk } =
        await loadInkAttributes(nodeId, [NOTE_INK_ATTR, NOTE_PAGES_ATTR, INK_DATA_ATTR, ...PAGE_LAYER_ATTRS] as const);
      if (request !== serial) return;
      const ink = decodeInk(stored);
      const pages = notePages(ink.kind === "page" ? ink.doc : null);
      const doc = stored == null ? null : noteDoc(pages);

      // A list made with a newer version is not read here: the strokes show as stored and nothing is saved over it.
      const decoded = decodeNotePages(listValue);
      const readOnly = isInkReadOnly(doc) || (!decoded.ok && decoded.reason === "newer");
      if (readOnly) notifyInkReadOnly();
      const create = () => new OpenBook(nodeId, pages, doc, decoded.ok ? decoded.pages : null, listValue ?? "");
      const book = readOnly ? create() : watcher.join(create);
      setLoaded({ nodeId, book, beginImport: watcher.beginImport, readOnly, pageText, pageImages, pageStickers,
        layersOfContent: !book.list && contentInkPageKeys(contentInk) !== null });
    }
    return () => {
      serial++;
      watcher.release();
    };
  }, [nodeId, drawingRestored]);

  const layers = usePageLayerSources(loaded && loaded.nodeId === nodeId && !loaded.layersOfContent ? loaded : null);
  // The PDF of this note was replaced on another device: both panes stop taking strokes until the note is opened again (PageList.lock).
  const list = loaded?.book.list;
  const replaced = useSyncExternalStore((read) => list?.subscribe(read) ?? (() => {}), () => list?.locked() ?? false);
  const behind = useSyncExternalStore((read) => loaded?.book.watchBehind(read) ?? (() => {}), () => loaded?.book.isBehind() ?? false);
  const takesDrop = !!loaded && loaded.nodeId === nodeId && canEdit && !loaded.readOnly && !replaced && !adding;
  const onDragOver = (event: DragEvent) => {
    if (takesDrop && [...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file")) event.preventDefault();
  };
  const addPdfs = (choices: PdfFileChoice[], after: string) => {
    if (!loaded || choices.length === 0) return;
    if (!online) { addToast(translate("Can't upload files while offline. Connect to the internet and try again."), "info"); return; }
    const { book } = loaded;
    if (!book.list && hasOwnPages(book.currentPages())) { addToast(translate("This tab already has handwritten pages of its own, so a PDF cannot be added to it yet. An empty handwriting tab or a PDF tab can take one."), "info"); return; }
    const finish = loaded.beginImport();
    if (!finish) return;
    void (async () => {
      try {
        const { addPdfsToNotePages } = await import("../../lib/pdf");
        const value = await addPdfsToNotePages(choices, {
          nodeId, list: book.list?.snapshot().list ?? null, listValue: (book.list?.value ?? book.listValue) || null, after, inUse: Object.keys(book.currentPages().pages),
          upload: (file) => uploadMedia(file), notify: (message) => addToast(message, "info"),
        });
        if (value === null) addToast(translate("That page is no longer in this note, so nothing was added. Try again."), "info");
      } catch (error) {
        addToast(writeErrors.message(error), "error");
      } finally {
        finish();
      }
    })();
  };
  const onDrop = (event: DragEvent) => {
    const pdfs = droppedPdfs(event);
    if (!takesDrop || !loaded) return;
    if (pdfs.length === 0) {
      const dropped = pictures(event.dataTransfer?.files);
      if (dropped.length === 0) return;
      event.preventDefault();
      if (!layers.pageImages) { addToast(translate(NO_PICTURES_HERE), "info"); return; }
      surface.current?.insertImages(dropped);
      return;
    }
    event.preventDefault();
    addPdfs(pdfs.map((file) => ({ file, pages: "all" })), "end");
  };

  if (!loaded || loaded.nodeId !== nodeId || adding) {
    return <div className="handwriting-pane" aria-busy="true">{adding && <p className="handwriting-pane-notice" role="status">{t("Adding the PDF's pages…")}</p>}</div>;
  }
  const { book } = loaded;
  // The surface hands over a settled document (debounced inside the pages' session, flushed when the view goes away).
  const persist = (next: InkPages, options?: InkSaveOptions) => {
    const doc = noteDoc(next);
    if (doc && !loaded.readOnly) book.save(doc, options);
  };
  // At pen-up: only the strokes just drawn, kept on the device at once (lib/ink/surfaceSaver keepAdded).
  const keep = (added: InkPages) => {
    const doc = noteDoc(added);
    if (doc && !loaded.readOnly) book.saver.keepAdded(nodeId, doc);
  };
  const editable = canEdit && !loaded.readOnly && !replaced;
  // A notebook with pages of its own and no list takes blank pages the way it always did ("+ Add page" at the end); one that is
  // still empty opens the sheet too, so a PDF can start its list.
  const takesPdfs = !!book.list || !hasOwnPages(book.currentPages());
  const plainActions = editable && !book.list && takesPdfs ? {
    add: (page: string | null) => setPlace({
      after: "end", number: null,
      blank: () => surface.current?.insertBlankPage(mintPageId(Object.keys(book.currentPages().pages)), page),
    }),
  } : undefined;
  const readOnlyNotice = replaced ? t("A PDF was replaced on another device. Reopen this note to write on the new PDF.")
    : loaded.readOnly ? undefined : t("You can read this note but not change it, so this opens read-only.");
  const onPaste = (event: ClipboardEvent) => {
    if (!takesDrop || pastesIntoText(event.target)) return;
    const pasted = pictures(event.clipboardData?.files);
    if (pasted.length === 0) return;
    event.preventDefault();
    if (!layers.pageImages) { addToast(translate(NO_PICTURES_HERE), "info"); return; }
    surface.current?.insertImages(pasted);
  };
  return (
    <div className="handwriting-pane" onDragOver={onDragOver} onDrop={onDrop} onPaste={onPaste}>
      {behind && !replaced && <p className="handwriting-pane-notice" role="status">{t("This note changed on another device. Reopen it to see the change.")}</p>}
      <Suspense fallback={null}>
        {book.list ? (
          <NotePagesBook key={nodeId} nodeId={nodeId} book={book} pageList={book.list} readOnly={!editable}
            readOnlyNotice={readOnlyNotice} online={online} onAddPages={setPlace}
            pageText={layers.pageText} pageImages={layers.pageImages} onSurfaceReady={onSurfaceReady} />
        ) : <InkNodeView key={nodeId} initialPages={book.pages} notebook={book.layOut(book.pages)} onPagesChange={persist} onAdded={keep} readOnly={!editable} readOnlyNotice={readOnlyNotice} nodeId={nodeId}
          pageActions={plainActions} onSurfaceReady={onSurfaceReady} pageText={layers.pageText} pageImages={layers.pageImages} />}
        {editable && place && (
          <AddPageSheet
            after={place.number}
            online={online}
            pdfs={takesPdfs}
            onBlank={place.blank}
            onPdfs={(choices) => addPdfs(choices, place.after)}
            onClose={() => setPlace(null)}
          />
        )}
      </Suspense>
    </div>
  );
}
