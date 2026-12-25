import { useEffect, useRef, useState } from "react";
import { addToast, startWorking, getNode, getSelectedId, isMembershipGated, watchOpenNote, type WorkingNotice } from "../lib/appStore";
import { WriteActionError, drafts, writeErrors } from "../lib/data";
import type { NoteExportFormat, NoteExportOptions } from "../lib/noteExport";
import { t } from "../lib/i18n";
import { downloadBlob } from "../lib/download";
import { ClipboardRefused, writeClipboardLater } from "../lib/clipboard";

// The export library (HTML/Markdown writers, excerpt expansion) is fetched on the first export,
// not at boot. The fetch starts inside the click, before the first await, so the clipboard write
// still happens in the user's gesture.
const loadNoteExport = () => import("../lib/noteExport");
// The words of the "saved" answer load with the export, not at boot.
const savedAs = async (name: string) => (await import("../lib/pressFeedback")).savedMessage(name);

/** Export failures surface as themselves; only the clipboard's own refusal
 * reads as "could not copy". */
async function copyExport(text: Promise<string>): Promise<void> {
  try {
    await writeClipboardLater(text);
  } catch (cause) {
    if (!(cause instanceof ClipboardRefused)) throw cause;
    throw new WriteActionError(t("Could not copy. Download Markdown from the note menu instead."), { cause });
  }
}

/** Shared by note menu and palette. False keeps their input/menu available.
 * Waiting work is cancelled by selection/workspace/readability changes. */
export function useNoteExport(editorVisible: boolean, paneId?: string | null) {
  const currentPane = useRef(paneId);
  currentPane.current = paneId;
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function run(format: NoteExportFormat | "copy", options: NoteExportOptions = {}): Promise<boolean> {
    if (running.current) return false;
    const node = getNode(paneId === undefined ? getSelectedId() : paneId);
    if (!node || isMembershipGated()) return false;
    let cancelled = false;
    const unsubscribe = watchOpenNote(() => { cancelled = true; }, paneId);
    const current = () => mounted.current && !cancelled && currentPane.current === paneId;
    // A file is made first (the server writes the Markdown, Word is built here, the page to print is rendered): say so, then
    // what it was called. Copy answers with its own toast.
    const notice: WorkingNotice | null = format === "copy" ? null : startWorking(t("Preparing export…"));
    running.current = true;
    setBusy(true);
    try {
      // The draft is read now, at the click: typing during the fetch below is not part of this export.
      const draft = editorVisible ? drafts.read(node.id) : null;
      const exportLib = loadNoteExport();
      // Quotes embedded from other notes are written out; with none, nothing waits.
      const prepared = exportLib.then(async (lib) => lib.withExcerptsExpanded(await lib.snapshotNoteForExport(node, draft)));
      if (format === "copy" || format === "markdown") {
        // Copy and download write the same file: the zip's, by the server (D52).
        const live = <T>(value: T): T => { if (!current()) throw new Error("export cancelled"); return value; };
        const snapshot = Promise.resolve(prepared);
        const file = Promise.all([exportLib, snapshot]).then(live).then(([lib, shot]) => lib.markdownNoteExport(shot, options.partLinks)).then(live);
        if (format === "copy") {
          // The byte order mark an imported file had belongs to the saved file, not to pasted text.
          await copyExport(file.then((text) => text.replace(/^\uFEFF/, "")));
          if (current()) addToast(t("Copied"), "success");
        } else {
          const text = await file;
          const lib = await exportLib;
          const name = lib.noteExportFilename((await snapshot).title, "md");
          lib.downloadNoteText(text, name, "text/markdown;charset=utf-8");
          notice?.done(await savedAs(name));
        }
        return true;
      }
      const lib = await exportLib;
      const snapshot = await prepared;
      if (!current()) return false;
      if (format === "docx") {
        const { noteExportDocx } = await import("../lib/noteExportDocx"); // Word's writer loads only when asked for
        const file = await noteExportDocx(snapshot, { font: options.font });
        if (!current()) return false;
        const name = lib.noteExportFilename(snapshot.title, "docx");
        downloadBlob(file, name);
        notice?.done(await savedAs(name));
        return true;
      }
      const html = await lib.renderNoteExport(snapshot);
      if (!current()) return false;
      if (format === "pdf") {
        // The printed page gets the print page style; the downloaded HTML does not. Printed from a frame in this page
        // (lib/noteExportPrint says why not a new window).
        const { printInPage, withPrintStyle } = await import("../lib/noteExportPrint");
        if (!current()) return false;
        // Said even if another note is open by now: the person asked to print and nothing will appear.
        return await printInPage(withPrintStyle(html)).catch((error: unknown) => { writeErrors.report(error, addToast); return false; });
      } else {
        const name = lib.noteExportFilename(snapshot.title, "html");
        lib.downloadNoteText(html, name, "text/html;charset=utf-8");
        notice?.done(await savedAs(name));
      }
      return true;
    } catch (error) {
      if (current()) writeErrors.report(error, addToast);
      return false;
    } finally {
      unsubscribe();
      notice?.dismiss(); // still "preparing": it failed (reported below) or was cancelled
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return { exportNote: (format: NoteExportFormat, options?: NoteExportOptions) => run(format, options), copyMarkdown: () => run("copy"), busy };
}
