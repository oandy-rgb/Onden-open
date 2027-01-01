import { useEffect, useRef, useState } from "react";
import { addToast, startWorking, getNode, getOpenWorkspaceId, getSelectedId, isNoteGone, isMembershipGated, madeBetweenChecks, watchOpenNote, type WorkingNotice } from "../lib/appStore";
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
 * Waiting work is cancelled by selection/workspace/deletion changes. A membership
 * check only delays it: the export is prepared again from what is readable afterwards. */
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
    const workspaceId = getOpenWorkspaceId();
    // A file is made first (the server writes the Markdown, Word is built here, the page to print is rendered): say so, then
    // what it was called. Copy answers with its own toast.
    const notice: WorkingNotice | null = format === "copy" ? null : startWorking(t("Preparing export…"));
    running.current = true;
    setBusy(true);
    let exported = false;
    /** The note as it is now. */
    const prepare = async () => {
      const latest = getNode(node.id) ?? node;
      // The draft is read now, before the fetch below: typing during it is not part of this export.
      const draft = editorVisible ? drafts.read(node.id) : null;
      const lib = await loadNoteExport();
      // Quotes embedded from other notes are written out; with none, nothing waits.
      return { lib, shot: await lib.withExcerptsExpanded(await lib.snapshotNoteForExport(latest, draft)) };
    };
    /** Copy and download write the same file: the zip's, by the server (D52). */
    const markdownFile = async () => {
      const { lib, shot } = await prepare();
      if (!current()) throw new Error("export cancelled");
      return { lib, title: shot.title, text: await lib.markdownNoteExport(shot, options.partLinks) };
    };
    /** Every other format, ready to hand over: all the building happens here, the returned step only delivers. */
    const otherFile = async (): Promise<() => Promise<boolean>> => {
      const { lib, shot } = await prepare();
      if (format === "docx") {
        const { noteExportDocx } = await import("../lib/noteExportDocx"); // Word's writer loads only when asked for
        const file = await noteExportDocx(shot, { font: options.font });
        return async () => {
          const name = lib.noteExportFilename(shot.title, "docx");
          downloadBlob(file, name);
          notice?.done(await savedAs(name));
          return true;
        };
      }
      const html = await lib.renderNoteExport(shot);
      if (format === "pdf") {
        // The printed page gets the print page style; the downloaded HTML does not. Printed from a frame in this page
        // (lib/noteExportPrint says why not a new window).
        const { printInPage, withPrintStyle } = await import("../lib/noteExportPrint");
        // Said even if another note is open by now: the person asked to print and nothing will appear.
        return () => printInPage(withPrintStyle(html)).catch((error: unknown) => { writeErrors.report(error, addToast); return false; });
      }
      return async () => {
        const name = lib.noteExportFilename(shot.title, "html");
        lib.downloadNoteText(html, name, "text/html;charset=utf-8");
        notice?.done(await savedAs(name));
        return true;
      };
    };
    try {
      if (format === "copy" || format === "markdown") {
        const file = madeBetweenChecks(markdownFile, current).then((done) => {
          if (!done) throw new Error("export cancelled");
          return done.made;
        });
        if (format === "copy") {
          // The byte order mark an imported file had belongs to the saved file, not to pasted text.
          await copyExport(file.then(({ text }) => text.replace(/^\uFEFF/, "")));
          if (current()) addToast(t("Copied"), "success");
        } else {
          const { lib, title, text } = await file;
          const name = lib.noteExportFilename(title, "md");
          lib.downloadNoteText(text, name, "text/markdown;charset=utf-8");
          notice?.done(await savedAs(name));
        }
        return (exported = true);
      }
      const done = await madeBetweenChecks(otherFile, current);
      return (exported = done ? await done.made() : false);
    } catch (error) {
      if (current()) writeErrors.report(error, addToast);
      return false;
    } finally {
      unsubscribe();
      // Not merely left: the note itself is gone from this workspace.
      if (!exported && getOpenWorkspaceId() === workspaceId && isNoteGone(node.id)) {
        addToast(t("This note is no longer available, so nothing was exported."), "error");
      }
      notice?.dismiss(); // still "preparing": it failed (reported below) or was cancelled
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return { exportNote: (format: NoteExportFormat, options?: NoteExportOptions) => run(format, options), copyMarkdown: () => run("copy"), busy };
}
