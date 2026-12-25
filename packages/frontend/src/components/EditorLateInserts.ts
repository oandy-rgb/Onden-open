import { useCallback, useRef, useState, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import type { ContentNode, Tag } from "../lib/api";
import { addToast } from "../lib/appStore";
import { useT } from "../lib/i18n";
import { isAppliedByAppTag, isTagShown, tagKind } from "../lib/nodeTags";
import { blockTagText, type CompletionFollowUp, type InsertPageKind } from "../lib/editorCompletion";
import { hasUntickedBoxOnLine } from "../lib/editorCheckboxes";
import { insertBlockTag } from "../lib/editorParagraphActions";
import { dispatchUserEdit } from "../lib/editorFormat";
import { createLateSpots, type LateSpot } from "../lib/editorLateSpot";
import { changedSpan } from "../lib/changedSpan";
import { appendBlock, tickTaskAt, unconvertedTaskAt } from "../lib/editorLateEdits";
import { INSERT_MEDIA_ACCEPT, splitDroppedFiles } from "../lib/mediaInsert";
import { PDF_NOTE_ACCEPT } from "../lib/fileIntake";
import { createElement } from "../lib/documentAccess";
import { blockLinkWriter } from "../lib/data";
import { useAfterRenderRef } from "../hooks/useAfterRenderRef";

/** Ask for one file through the browser's picker (null when cancelled). */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = createElement("input");
    input.type = "file";
    input.accept = accept;
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}

/** What the host can make for the note: each takes a while (it waits on the network or a picker). */
type LateInsertHost = {
  onMediaInsert: (file: File) => Promise<string | null>;
  onUnsupportedDrop?: (files: File[]) => void;
  editLeftNote?: (nodeKey: string, edit: (body: string) => string) => void;
  extractTags: Tag[];
  onExtract?: (title: string, classTagId: string) => Promise<ContentNode | null>;
  onCreateTask?: (title: string) => Promise<boolean>;
  onInsertPage?: (kind: InsertPageKind, file?: File) => Promise<string | null>;
  onImportModuleTag?: (moduleId: string, name: string) => Promise<string | null>;
};

/** Everything a MarkdownEditor inserts after waiting: pasted, dropped or picked media, a new page or note, a task.
 *  The editor is not remounted per note, so the one invariant here is that each lands in the note it was started
 *  in: in the open text if that note is still shown, else through `editLeftNote`, else nowhere. An insert goes where
 *  it was asked for (lib/editorLateSpot), however the text changed meanwhile, and takes no typed text with it.
 *
 *  `extension` takes dropped files and follows where a pending link will go; put it in the view. */
export function useEditorLateInserts({ viewRef, nodeKeyRef, taskWord, host }: {
  viewRef: RefObject<EditorView | null>;
  /** The note the editor shows, as of the last committed render. */
  nodeKeyRef: RefObject<string | undefined>;
  /** The word that makes a checkbox line a task in place (null: a task is made by the host). */
  taskWord: string | null;
  host: LateInsertHost;
}) {
  const t = useT();
  const { onExtract, extractTags } = host;
  const onMediaInsertRef = useAfterRenderRef(host.onMediaInsert);
  const onUnsupportedDropRef = useAfterRenderRef(host.onUnsupportedDrop);
  const onCreateTaskRef = useAfterRenderRef(host.onCreateTask);
  const onInsertPageRef = useAfterRenderRef(host.onInsertPage);
  const editLeftNoteRef = useAfterRenderRef(host.editLeftNote);
  const onImportModuleTagRef = useRef(host.onImportModuleTag);
  onImportModuleTagRef.current = host.onImportModuleTag;
  const taskWordRef = useRef(taskWord);
  taskWordRef.current = taskWord;
  const [spots] = useState(() => createLateSpots(viewRef, nodeKeyRef));
  // Filter to actual class tags (those carrying schema_id / Behaviour / Policy);
  // plain label tags don't make sense as entity types.
  // A picker: a hidden tag (D104) is not offered (lib/nodeTags isTagShown).
  const classTagOptions = extractTags.filter((t) => t.schema_id !== null && isTagShown(t) && !isAppliedByAppTag(t) && tagKind(t) !== "system");

  /** After an await: the live view when the editor still shows the note the
   *  insert started in (`startedOn`) and is still there. Otherwise hand `edit` to that note and
   *  return null — the result belongs there, not in the note now open. */
  const stillOn = useCallback((startedOn: string | undefined, edit: (body: string) => string): EditorView | null => {
    if (startedOn === nodeKeyRef.current && viewRef.current) return viewRef.current;
    if (startedOn) editLeftNoteRef.current?.(startedOn, edit);
    return null;
  }, [viewRef, nodeKeyRef, editLeftNoteRef]);

  /** Put `text` where it was asked for. If that place is lost, it still belongs to that note: at its end.
   *  True when it went into the text now shown. */
  const land = useCallback((spot: LateSpot, text: string): boolean => {
    if (spot.write(text) === "written") return true;
    const view = stillOn(spot.note, (body) => appendBlock(body, text));
    if (!view) return false;
    const doc = view.state.doc.toString();
    dispatchUserEdit(view, { changes: changedSpan(doc, appendBlock(doc, text)) });
    return true;
  }, [stillOn]);

  /** Upload image, audio or video files and insert their markdown, in order, at `at` (the caret when not given).
   *  Paste, drop, the picker and the imperative insertMediaFile handle all take this path.
   *  True when something went into the text and that note is still the one shown: only then may the caller take
   *  the focus, or what is being typed elsewhere would land in this editor. */
  const insertFiles = useCallback(async (files: File[], at?: number): Promise<boolean> => {
    const view = viewRef.current;
    if (!view || view.state.readOnly) return false;
    const spot = spots.hold(at ?? view.state.selection.main.head);
    let landed = false;
    try {
      for (const file of files) {
        const snippet = await onMediaInsertRef.current(file);
        if (snippet && land(spot, snippet)) landed = true;
      }
    } finally { spot.release(); }
    return landed && nodeKeyRef.current === spot.note;
  }, [spots, land, viewRef, nodeKeyRef, onMediaInsertRef]);

  const insertAndFocus = useCallback(async (files: File[]) => {
    if (await insertFiles(files)) viewRef.current?.focus();
  }, [insertFiles, viewRef]);
  const insertMedia = useCallback((file: File) => insertAndFocus([file]), [insertAndFocus]);
  const pasteMedia = useCallback((media: File[]) => { void insertAndFocus(media); }, [insertAndFocus]);

  /** The picker opens from the click (a user gesture iOS accepts). */
  const pickAndInsertMedia = useCallback(() => { void pickFile(INSERT_MEDIA_ACCEPT).then((file) => file && insertMedia(file)); }, [insertMedia]);

  /** Make the checkbox line at `pos` a task. With the #task name known, the line becomes the task (`{task}`), box left
   *  as is. Otherwise the host makes a task linked to this note and the box is ticked. No-op for a line that is not an
   *  unticked item with words, or with no way to make a task. `made` runs once the editor has its focus back. */
  const promoteTask = useCallback(async (pos: number, made: () => void) => {
    const create = onCreateTaskRef.current;
    const view = viewRef.current;
    if (view && taskWordRef.current) {
      if (insertBlockTag(view, pos, taskWordRef.current)) { view.focus(); made(); }
      return;
    }
    if (!create || !view) return;
    const lineIndex = view.state.doc.lineAt(pos).number - 1;
    const label = unconvertedTaskAt(view.state.doc.toString(), lineIndex)?.text;
    if (!label) return;
    const startedOn = nodeKeyRef.current;
    const ok = await create(label);
    if (!ok) return;
    // Tick the box on the line it started on — an autosave-driven value sync
    // may have changed the text while the task minted, so bail if that line
    // is no longer the same unconverted item (e.g. the user edited it).
    const view2 = stillOn(startedOn, (body) => tickTaskAt(body, lineIndex, label));
    if (!view2) return;
    const task = unconvertedTaskAt(view2.state.doc.toString(), lineIndex);
    if (task?.text === label) {
      view2.dispatch({ changes: { from: task.markOffset, to: task.markOffset + 1, insert: "x" } });
    }
    view2.focus();
    made();
  }, [stillOn, viewRef, nodeKeyRef, onCreateTaskRef]);

  /** The task shortcut. False (the key falls through) unless the caret's line is an unticked checkbox and a task
   *  can be made. */
  const promoteTaskAtCaret = useCallback((view: EditorView, made: () => void): boolean => {
    if (!onCreateTaskRef.current && !taskWordRef.current) return false;
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    if (!hasUntickedBoxOnLine(view.state, line.from, line.to)) return false;
    void promoteTask(view.state.selection.main.head, made);
    return true;
  }, [promoteTask, onCreateTaskRef]);

  /** What a chosen suggestion still has to do once its text is written (lib/editorCompletion applyCompletion). */
  const completeItem = useCallback((view: EditorView, next: Exclude<CompletionFollowUp, { kind: "attr" }> | null) => {
    if (next?.kind === "create-note") {
      if (!next.title || !onExtract || classTagOptions.length === 0) return;
      // Reuse the extract/create path: mint the node, then replace the `[[query`
      // trigger with a resolved [[title]] wikilink (the server may disambiguate).
      // The link only goes in while this is still the note it was started in and the typed trigger text
      // is still as it was; otherwise the note is made and the person is told, the text is left.
      const spot = spots.hold(next.triggerStart, Math.max(next.triggerStart, view.state.selection.main.head));
      void (async () => {
        try {
          const created = await onExtract(next.title, classTagOptions[0].id);
          const sameNote = nodeKeyRef.current === spot.note;
          if (created && spot.write(`[[${created.title}]]`) !== "written") {
            addToast(sameNote
              ? t("The new note was created, but its link was not added because the text changed meanwhile.")
              : t("The new note was created, but its link was not added because you opened another note."), "info");
          }
          if (sameNote) viewRef.current?.focus();
        } finally { spot.release(); }
      })();
      return;
    }
    if (next?.kind === "bind-part-link") {
      // The link is written and already reads by its words; the server now anchors the part and binds the link to it.
      const startedOn = nodeKeyRef.current;
      if (startedOn) {
        void blockLinkWriter.bind(startedOn, next.noteId, { at: next.target.start, seenText: next.target.text, suggestedText: next.text }).then((bound) => {
          // Another paragraph of this note already used those words: the server settled on others, so the text follows.
          const written = `${next.embed ? "!" : ""}[[${bound?.link}]]`;
          if (!bound || written === next.link) return;
          const v = stillOn(startedOn, (body) => body.includes(next.link) ? body.replace(next.link, () => written) : body);
          const at = v?.state.doc.toString().indexOf(next.link) ?? -1;
          if (v && at !== -1) v.dispatch({ changes: { from: at, to: at + next.link.length, insert: written } });
        });
      }
      view.focus();
      return;
    }
    if (next?.kind === "import-module") {
      // Write the tag name over the typed query once the function is on. What was typed meanwhile stays; a query
      // that was itself edited is left alone, and a different note opened meanwhile gets nothing.
      const spot = spots.hold(next.triggerStart, view.state.selection.main.head);
      void (async () => {
        try {
          const name = await onImportModuleTagRef.current?.(next.moduleId, next.name) ?? null;
          if (name && spot.write((state, to) => blockTagText(state.doc, to, name)) === "written") viewRef.current?.focus();
        } finally { spot.release(); }
      })();
      return;
    }
    if (next?.kind === "module-insert") {
      // The `/` is gone and the caret is where it was: the module writes there.
      view.focus();
      next.run();
      return;
    }
    if (next?.kind === "insert") {
      // Insert at the trigger once the file is picked or the page exists.
      const spot = spots.hold(next.at);
      void (async () => {
        try {
          if (next.insert === "media") {
            const file = await pickFile(INSERT_MEDIA_ACCEPT);
            const snippet = file ? await onMediaInsertRef.current(file) : null;
            if (snippet) land(spot, snippet);
            return;
          }
          const file = next.insert === "pdf" ? await pickFile(PDF_NOTE_ACCEPT) : undefined;
          if (next.insert === "pdf" && !file) return;
          const title = await onInsertPageRef.current?.(next.insert, file ?? undefined);
          if (title) land(spot, `[[${title}]]`);
        } finally { spot.release(); }
      })();
    }
    view.focus();
  }, [onExtract, classTagOptions, spots, land, stillOn, t, viewRef, nodeKeyRef, onMediaInsertRef, onInsertPageRef]);

  const [extension] = useState<Extension>(() => [
    spots.extension,
    EditorView.domEventHandlers({
      // A file over the editor is ours to take or refuse, never the browser's to open: without a
      // dragover default prevented it would navigate away (a read-only editor is not editable, so it
      // gets no drop at all unless this says it may).
      dragover(e) {
        if (!e.dataTransfer?.types.includes("Files")) return false;
        e.preventDefault();
        return true;
      },
      drop(e, view) {
        const all = Array.from(e.dataTransfer?.files ?? []);
        if (!all.length) return false;
        // Always preventDefault once a file lands on the editor — stops
        // the browser from navigating to a PDF / random file dropped by
        // accident, even if no image survives the filter.
        e.preventDefault();
        if (view.state.readOnly) return true;
        const { media, rest } = splitDroppedFiles(all);
        // Drop position translates from page coords to a doc offset, so
        // the image lands where the cursor dropped — not at the end.
        const dropPos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
        if (media.length > 0) void insertFiles(media, dropPos);
        if (rest.length > 0) onUnsupportedDropRef.current?.(rest);
        return true;
      },
    }),
  ]);

  return {
    /** A checkbox line can be made a task here. */
    canPromoteTask: !!(host.onCreateTask || taskWord),
    extension, insertMedia, pasteMedia, pickAndInsertMedia, promoteTask, promoteTaskAtCaret, completeItem,
    /** A new note can be made from a `[[` query: the host can, and has a tag to make it with. */
    canCreateNote: !!onExtract && classTagOptions.length > 0,
  };
}
