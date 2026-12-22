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
import { Suspense, useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { INK_DATA_ATTR, NOTE_INK_ATTR, inkHasContent, isInkReadOnly, noteDoc, notePages, type InkPages, decodeInk } from "@onden/markdown/ink";
import { NOTE_PAGES_ATTR } from "@onden/markdown/contract";
import { decodeNotePages, mintPageId, type NotePages } from "@onden/markdown/note-pages";
import type { NotePagesSurface } from "../../components/InkNodeView";
import type { PdfFileChoice } from "../../lib/pdf";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { useDrawingRestoreSerial } from "../../hooks/useDrawingRestoreSerial";
import { loadInkAttributes, notifyInkReadOnly, useInkSurfaceSaver } from "../../lib/ink";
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
const AddPageSheet = lazyWithReload(() => import("./AddPageSheet"));

type Loaded = {
  nodeId: string; pages: InkPages; readOnly: boolean; list: NotePages | null; listValue: string; pageText: string | null; pageImages: string | null;
  /** The note's 「內容」 tab is a handwriting page (`ink_data`, the old shape): its text boxes and pictures are under the key `page`,
   *  the key of this tab's first page when it has no page list. Such a tab shows no text boxes or pictures, so the two never share
   *  them (a page list names its pages otherwise, and an old PDF note keys its pages `pdf:<n>`). */
  layersOfContent: boolean;
};
/** Where 「＋ 新增一頁」 puts pages, while its sheet is open. */
type AddPlace = { after: string | "end"; number: number | null; blank: () => void; list: NotePages | null; listValue: string };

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
  const { rebase, save, keepAdded } = useInkSurfaceSaver(NOTE_INK_ATTR);
  // A version put back from History: this pane loads it again.
  const drawingRestored = useDrawingRestoreSerial(nodeId);
  const online = useOnline();
  // A dropped PDF is being added: the surface is closed meanwhile, and the pages load again after (`added`).
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(0);
  const [place, setPlace] = useState<AddPlace | null>(null);
  // The surface on screen: a notebook without a page list adds its blank pages there (no list to write); both paths take dropped
  // and pasted pictures there.
  const surface = useRef<NotePagesSurface | null>(null);
  const onSurfaceReady = useCallback((ready: NotePagesSurface) => { surface.current = ready; }, []);
  // The list as the book last had it (it adds blank pages itself), for a drop.
  const listNow = useRef<{ list: NotePages; listValue: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoaded(null); // a note opened again reloads; never re-show an older copy
    void (async () => {
      // The server, or the local mirror while this note's attribute writes are still queued or the network is down.
      const { note_ink: stored, note_pages: listValue, page_text: pageText, page_images: pageImages, ink_data: contentInk } =
        await loadInkAttributes(nodeId, [NOTE_INK_ATTR, NOTE_PAGES_ATTR, INK_DATA_ATTR, ...PAGE_LAYER_ATTRS] as const);
      if (cancelled) return;
      const ink = decodeInk(stored);
      const pages = notePages(ink.kind === "page" ? ink.doc : null);
      const doc = stored == null ? null : noteDoc(pages);
      rebase(nodeId, doc);
      // A list made with a newer version is not read here: the strokes show as stored and nothing is saved over it.
      const decoded = decodeNotePages(listValue);
      const readOnly = isInkReadOnly(doc) || (!decoded.ok && decoded.reason === "newer");
      if (readOnly) notifyInkReadOnly();
      listNow.current = null;
      setLoaded({ nodeId, pages, readOnly, list: decoded.ok ? decoded.pages : null, listValue: listValue ?? "", pageText, pageImages,
        layersOfContent: !decoded.ok && contentInk != null && decodeInk(contentInk).kind !== "pdf" });
    })();
    return () => { cancelled = true; };
  }, [nodeId, rebase, drawingRestored, added]);

  const layers = usePageLayerSources(loaded && loaded.nodeId === nodeId && !loaded.layersOfContent ? loaded : null);
  const takesDrop = !!loaded && loaded.nodeId === nodeId && canEdit && !loaded.readOnly && !adding;
  const onDragOver = (event: DragEvent) => {
    if (takesDrop && [...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file")) event.preventDefault();
  };
  /** PDF pages into the list (as `list`/`listValue` have it now) after the page `after`: the surface closes meanwhile. */
  const addPdfs = (choices: PdfFileChoice[], at: { after: string | "end"; list: NotePages | null; listValue: string | null }) => {
    if (!loaded || choices.length === 0) return;
    if (!online) { addToast(translate("Can't upload files while offline. Connect to the internet and try again."), "info"); return; }
    const inUse = Object.keys(loaded.pages.pages);
    setAdding(true);
    void (async () => {
      const { addPdfsToNotePages } = await import("../../lib/pdf");
      try {
        const value = await addPdfsToNotePages(choices, {
          nodeId, list: at.list, listValue: at.listValue || null, after: at.after, inUse,
          upload: (file) => uploadMedia(file), notify: (message) => addToast(message, "info"),
        });
        if (value === null) addToast(translate("That page is no longer in this note, so nothing was added. Try again."), "info");
      } catch (error) {
        addToast(writeErrors.message(error), "error");
      } finally {
        setAdding(false);
        setAdded((n) => n + 1);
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
    if (!loaded.list && hasOwnPages(loaded.pages)) { addToast(translate("This tab already has handwritten pages of its own, so a PDF cannot be added to it yet. An empty handwriting tab or a PDF tab can take one."), "info"); return; }
    // One file after another, after the last page.
    addPdfs(pdfs.map((file) => ({ file, pages: "all" })), { after: "end", list: listNow.current?.list ?? loaded.list, listValue: listNow.current?.listValue ?? loaded.listValue });
  };

  if (!loaded || loaded.nodeId !== nodeId || adding) {
    return <div className="handwriting-pane" aria-busy="true">{adding && <p className="handwriting-pane-notice" role="status">{t("Adding the PDF's pages…")}</p>}</div>;
  }
  // The surface hands over a settled document (debounced inside the pages' session, flushed when the view goes away).
  const persist = (next: InkPages, options?: InkSaveOptions) => {
    const doc = noteDoc(next);
    if (doc && !loaded.readOnly) save(nodeId, doc, options);
  };
  // At pen-up: only the strokes just drawn, kept on the device at once (lib/ink/surfaceSaver keepAdded).
  const keep = (added: InkPages) => {
    const doc = noteDoc(added);
    if (doc && !loaded.readOnly) keepAdded(nodeId, doc);
  };
  const editable = canEdit && !loaded.readOnly;
  // A notebook with pages of its own and no list takes blank pages the way it always did ("+ Add page" at the end); one that is
  // still empty opens the sheet too, so a PDF can start its list.
  const takesPdfs = !!loaded.list || !hasOwnPages(loaded.pages);
  const plainActions = editable && !loaded.list && takesPdfs ? {
    add: (page: string | null) => setPlace({
      after: "end", number: null, list: null, listValue: "",
      blank: () => surface.current?.insertBlankPage(mintPageId(Object.keys(loaded.pages.pages)), page),
    }),
  } : undefined;
  const readOnlyNotice = loaded.readOnly ? undefined : t("You can read this note but not change it, so this opens read-only.");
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
      <Suspense fallback={null}>
        {loaded.list ? (
          <NotePagesBook key={nodeId} nodeId={nodeId} list={loaded.list} listValue={loaded.listValue} stored={loaded.pages} readOnly={!editable}
            readOnlyNotice={readOnlyNotice} online={online}
            onAddPages={(at) => { listNow.current = { list: at.list, listValue: at.listValue }; setPlace(at); }}
            save={(doc, options) => save(nodeId, doc, options)} keepAdded={(doc) => keepAdded(nodeId, doc)} pageText={layers.pageText} pageImages={layers.pageImages} onSurfaceReady={onSurfaceReady} />
        ) : <InkNodeView key={nodeId} initialPages={loaded.pages} onPagesChange={persist} onAdded={keep} readOnly={!editable} readOnlyNotice={readOnlyNotice} nodeId={nodeId}
          pageActions={plainActions} onSurfaceReady={onSurfaceReady} pageText={layers.pageText} pageImages={layers.pageImages} />}
        {place && (
          <AddPageSheet
            after={place.number}
            online={online}
            pdfs={takesPdfs}
            onBlank={place.blank}
            onPdfs={(choices) => addPdfs(choices, place)}
            onClose={() => setPlace(null)}
          />
        )}
      </Suspense>
    </div>
  );
}
