// 「＋ 新增一頁」 of a note's 「手寫」 tab: a blank page, or pages of PDF files, put after the page on screen
// (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md §3, step 3). A bottom sheet on a phone, a card elsewhere (ui/Sheet).
//
//   <AddPageSheet after={3} online={online} pdfs onBlank={…} onPdfs={(choices) => …} onClose={…} />
//
// 「PDF…」 opens the file picker (several files at once); the panel then shows each file's pages as small pictures, every page
// chosen, to take some out (one by one, all or none, or a range typed as "1-3, 5"). 「加入」 hands the choices over in the order
// the files were picked; nothing is uploaded before that, so 「取消」 leaves nothing behind. The host does the writing.
// Loaded only when the sheet opens; a picked file is opened by components/pdf usePdfDocument (pdf.js loads with it).

import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, FileInput, Sheet, SheetHeader, TextField } from "../../components/ui";
import type { PdfFileChoice } from "../../lib/pdf";
import { usePdfDocument } from "../../components/pdf";
import { goesIntoPages } from "../../lib/fileIntake";
import { useT } from "../../lib/i18n";
import { onEnter } from "../../lib/keys";
import { choiceOf, parsePageRange } from "./pagePick";
import "./addPageSheet.css";

type Props = {
  /** The number of the page the new ones go after, as the person sees it (null: at the end). */
  after: number | null;
  online: boolean;
  /** Whether this tab can take PDF pages (a notebook with pages of its own and no page list cannot yet). */
  pdfs: boolean;
  onBlank: () => void;
  onPdfs: (choices: PdfFileChoice[]) => void;
  onClose: () => void;
};

/** A picked file as the panel shows it: its page count once read (null while reading; 0: it could not be read). */
type Picked = { file: File; count: number | null; chosen: Set<number> };

const THUMB_WIDTH = 96;
/** Pictures are drawn for the first pages only; a longer file lists the rest by number. */
const MAX_THUMBS = 200;

/** One file's pages: reads the count, draws the first pages small, one after another. */
function FilePages({ picked, onCount, onToggle }: { picked: Picked; onCount: (count: number) => void; onToggle: (n: number) => void }) {
  const t = useT();
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  const { pdf, error } = usePdfDocument(picked.file);
  const doc = pdf?.doc ?? null;
  useEffect(() => {
    if (error) onCount(0);
    else if (doc) onCount(doc.numPages);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened file
  }, [doc, error]);
  // Drawn once the pages' canvases are on screen: they appear only after the count is known (the effect above sets it in the
  // same commit this one runs in, so waiting for `doc` alone finds no canvas and draws nothing).
  useEffect(() => {
    if (!doc || !picked.count) return;
    let stopped = false;
    let task: { cancel(): void } | null = null;
    void (async () => {
      for (let n = 1; n <= Math.min(doc.numPages, MAX_THUMBS) && !stopped; n++) {
        const canvas = canvases.current.get(n);
        if (!canvas) continue;
        try {
          const page = await doc.getPage(n);
          const viewport = page.getViewport({ scale: THUMB_WIDTH / page.getViewport({ scale: 1 }).width });
          canvas.width = Math.round(viewport.width);
          canvas.height = Math.round(viewport.height);
          const context = canvas.getContext("2d");
          if (!context || stopped) continue;
          const rendering = page.render({ canvasContext: context, canvas, viewport });
          task = rendering;
          await rendering.promise;
        } catch { /* a page pdf.js cannot draw keeps its number only */ }
      }
    })();
    return () => { stopped = true; task?.cancel(); };
  }, [doc, picked.count]);

  if (picked.count === null) return <p className="add-page-note" role="status">{t("Reading the PDF…")}</p>;
  if (picked.count === 0) return <p className="add-page-note" role="alert">{t("This file could not be read as a PDF.")}</p>;
  return (
    <ol className="add-page-thumbs">
      {Array.from({ length: picked.count }, (_, i) => i + 1).map((n) => (
        <li key={n} className="add-page-thumb" data-chosen={picked.chosen.has(n) ? "true" : "false"}>
          <label>
            {n <= MAX_THUMBS && <canvas ref={(el) => { if (el) canvases.current.set(n, el); else canvases.current.delete(n); }} className="add-page-canvas" aria-hidden="true" />}
            <span className="add-page-thumb-label">
              <Checkbox checked={picked.chosen.has(n)} onChange={() => onToggle(n)} data-add-page-page={n} />
              {t("Page {n}", { n })}
            </span>
          </label>
        </li>
      ))}
    </ol>
  );
}

function FileChooser({ picked, onChange }: { picked: Picked; onChange: (next: Picked) => void }) {
  const t = useT();
  const [range, setRange] = useState("");
  const [rangeError, setRangeError] = useState(false);
  const count = picked.count ?? 0;
  const applyRange = () => {
    const chosen = parsePageRange(range, count);
    setRangeError(!chosen);
    if (chosen) onChange({ ...picked, chosen });
  };
  return (
    <section className="add-page-file" data-add-page-file={picked.file.name}>
      <h3 className="add-page-file-name">{picked.file.name}</h3>
      {count > 0 && (
        <div className="add-page-file-tools">
          <span className="add-page-count" role="status">{t("{chosen} of {count} pages chosen", { chosen: picked.chosen.size, count })}</span>
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...picked, chosen: new Set(Array.from({ length: count }, (_, i) => i + 1)) })}>{t("All")}</Button>
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...picked, chosen: new Set() })}>{t("None")}</Button>
          <span className="add-page-range">
            <TextField
              value={range}
              inputMode="numeric"
              placeholder={t("Pages, e.g. 1-3, 5")}
              aria-label={t("Pages, e.g. 1-3, 5")}
              aria-invalid={rangeError || undefined}
              onChange={(e) => { setRange(e.target.value); setRangeError(false); }}
              onKeyDown={onEnter((e) => { e.preventDefault(); applyRange(); })}
            />
            <Button size="sm" variant="ghost" onClick={applyRange}>{t("Choose these")}</Button>
          </span>
          {rangeError && <span className="add-page-note" role="alert">{t("Write page numbers between 1 and {count}, like 1-3, 5.", { count })}</span>}
        </div>
      )}
      <FilePages
        picked={picked}
        onCount={(n) => onChange({ ...picked, count: n, chosen: new Set(Array.from({ length: n }, (_, i) => i + 1)) })}
        onToggle={(n) => {
          const chosen = new Set(picked.chosen);
          if (chosen.has(n)) chosen.delete(n); else chosen.add(n);
          onChange({ ...picked, chosen });
        }}
      />
    </section>
  );
}

export default function AddPageSheet({ after, online, pdfs, onBlank, onPdfs, onClose }: Props) {
  const t = useT();
  const input = useRef<HTMLInputElement | null>(null);
  const [picked, setPicked] = useState<Picked[] | null>(null);
  const where = after === null ? t("They go after the last page.") : t("They go after page {n}.", { n: after });
  const choices = (picked ?? []).map(choiceOf).filter((c): c is PdfFileChoice => c !== null);
  const pageCount = (picked ?? []).reduce((sum, p) => sum + p.chosen.size, 0);
  const reading = (picked ?? []).some((p) => p.count === null);

  return (
    <Sheet label={t("Add pages")} cardClassName="add-page-sheet" onClose={onClose}>
      <SheetHeader title={picked ? t("Choose pages") : t("Add pages")} onClose={onClose} />
      <div className="add-page-body">
        <p className="add-page-note">{where}</p>
        {!picked && (
          <div className="add-page-kinds">
            <Button variant="primary" data-add-page-kind="blank" onClick={() => { onBlank(); onClose(); }}>{t("Blank page")}</Button>
            {pdfs && (
              <Button data-add-page-kind="pdf" disabled={!online} onClick={() => input.current?.click()}>{t("PDF…")}</Button>
            )}
            {pdfs && !online && <p className="add-page-note" role="status">{t("Can't add a PDF while offline. Connect to the internet and try again.")}</p>}
            {!pdfs && <p className="add-page-note">{t("This tab already has handwritten pages of its own, so a PDF cannot be added to it yet. An empty handwriting tab or a PDF tab can take one.")}</p>}
            <FileInput
              ref={input}
              accept="application/pdf,.pdf"
              multiple
              hidden
              data-add-page-input
              onChange={(e) => {
                const files = [...(e.target.files ?? [])].filter(goesIntoPages);
                e.target.value = "";
                if (files.length > 0) setPicked(files.map((file) => ({ file, count: null, chosen: new Set() })));
              }}
            />
          </div>
        )}
        {picked && (
          <div className="add-page-files">
            {picked.map((p, i) => (
              <FileChooser key={`${i}:${p.file.name}`} picked={p} onChange={(next) => setPicked((cur) => cur && cur.map((q, j) => (j === i ? next : q)))} />
            ))}
          </div>
        )}
      </div>
      {picked && (
        <footer className="add-page-footer">
          <Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" data-add-page-confirm disabled={reading || choices.length === 0 || !online} onClick={() => { onPdfs(choices); onClose(); }}>
            {t("Add {n} pages", { n: pageCount })}
          </Button>
        </footer>
      )}
    </Sheet>
  );
}
