import { useCallback, useRef, useState, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import type { ContentNode, Tag } from "../lib/api";
import { addToast } from "../lib/appStore";
import { useT } from "../lib/i18n";
import { isAppliedByAppTag, isTagShown, tagKind } from "../lib/nodeTags";
import { writeBlockTagName, type CompletionFollowUp, type InsertPageKind } from "../lib/editorCompletion";
import { hasUntickedBoxOnLine } from "../lib/editorCheckboxes";
import { insertBlockTag } from "../lib/editorParagraphActions";
import { dispatchUserEdit } from "../lib/editorFormat";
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
 *  in: in the open text if that note is still shown, else through `editLeftNote`, else nowhere.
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
  // Where the typed `[[…` of a note being created sits, kept current as the text around it is edited.
  const pendingLinkSpots = useRef(new Set<{ from: number; to: number }>());
  // Filter to actual class tags (those carrying schema_id / Behaviour / Policy);
  // plain label tags don't make sense as entity types.
  // A picker: a hidden tag (D104) is not offered (lib/nodeTags isTagShown).
  const classTagOptions = extractTags.filter((t) => t.schema_id !== null && isTagShown(t) && !isAppliedByAppTag(t) && tagKind(t) !== "system");

  /** After an await: the live view when the editor still shows the note the
   *  insert started in (`startedOn`). Otherwise hand `edit` to that note and
   *  return null — the result belongs there, not in the note now open. */
  const stillOn = useCallback((startedOn: string | undefined, edit: (body: string) => string): EditorView | null => {
    if (startedOn === nodeKeyRef.current) return viewRef.current;
    if (startedOn) editLeftNoteRef.current?.(startedOn, edit);
    return null;
  }, [viewRef, nodeKeyRef, editLeftNoteRef]);

  // Upload one image, audio or video file and splice the returned markdown at the live caret. Shared
  // by the paste handler and the imperative insertMediaFile handle so all file
  // entry points (paste / drop / file-picker button) take the identical path.
  const insertMedia = useCallback(async (file: File) => {
    if (!viewRef.current || viewRef.current.state.readOnly) return;
    const startedOn = nodeKeyRef.current;
    const snippet = await onMediaInsertRef.current(file);
    if (!snippet) return;
    const view = stillOn(startedOn, (body) => appendBlock(body, snippet));
    if (!view) return;
    const pos = view.state.selection.main.head;
    dispatchUserEdit(view, {
      changes: { from: pos, insert: snippet },
      selection: { anchor: pos + snippet.length },
    });
    view.focus();
  }, [stillOn, viewRef, nodeKeyRef, onMediaInsertRef]);

  /** Pasted files. Each lands where the caret is, in order, so the person can keep typing after the last. */
  const pasteMedia = useCallback((media: File[]) => { void (async () => { for (const f of media) await insertMedia(f); })(); }, [insertMedia]);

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
      // is still exactly where it was; otherwise the note is made and the person is told, the text is left.
      const startedOn = nodeKeyRef.current;
      const spot = { from: next.triggerStart, to: Math.max(next.triggerStart, view.state.selection.main.head) };
      const typed = view.state.sliceDoc(spot.from, spot.to);
      pendingLinkSpots.current.add(spot);
      void (async () => {
        let created: Awaited<ReturnType<typeof onExtract>> = null;
        try { created = await onExtract(next.title, classTagOptions[0].id); } finally { pendingLinkSpots.current.delete(spot); }
        const v = viewRef.current;
        const sameNote = nodeKeyRef.current === startedOn;
        if (created) {
          const link = `[[${created.title}]]`;
          const { from, to } = spot;
          if (v && sameNote && to <= v.state.doc.length && v.state.sliceDoc(from, to) === typed) {
            const caretAtEnd = v.state.selection.main.head === to;
            v.dispatch({
              changes: { from, to, insert: link },
              ...(caretAtEnd ? { selection: { anchor: from + link.length } } : {}),
            });
          } else {
            addToast(sameNote
              ? t("The new note was created, but its link was not added because the text changed meanwhile.")
              : t("The new note was created, but its link was not added because you opened another note."), "info");
          }
        }
        if (v && sameNote) v.focus();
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
      // Write the tag name over the trigger once the function is on (the caret
      // may have moved; a different note opened meanwhile gets nothing).
      const startedOn = nodeKeyRef.current;
      void (async () => {
        const name = await onImportModuleTagRef.current?.(next.moduleId, next.name) ?? null;
        const v = viewRef.current;
        if (!v || !name || nodeKeyRef.current !== startedOn) return;
        writeBlockTagName(v, next.triggerStart, name);
        v.focus();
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
      // Insert at the trigger once the file is picked or the page exists (the
      // caret may have moved meanwhile, or the note may have changed).
      const startedOn = nodeKeyRef.current;
      const insertAt = (text: string) => {
        const v = stillOn(startedOn, (body) => appendBlock(body, text));
        if (!v) return;
        const from = Math.min(next.at, v.state.doc.length);
        dispatchUserEdit(v, { changes: { from, insert: text }, selection: { anchor: from + text.length } });
      };
      void (async () => {
        if (next.insert === "media") {
          const file = await pickFile(INSERT_MEDIA_ACCEPT);
          const snippet = file ? await onMediaInsertRef.current(file) : null;
          if (snippet) insertAt(snippet);
          return;
        }
        const file = next.insert === "pdf" ? await pickFile(PDF_NOTE_ACCEPT) : undefined;
        if (next.insert === "pdf" && !file) return;
        const title = await onInsertPageRef.current?.(next.insert, file ?? undefined);
        if (title) insertAt(`[[${title}]]`);
      })();
    }
    view.focus();
  }, [onExtract, classTagOptions, stillOn, t, viewRef, nodeKeyRef, onMediaInsertRef, onInsertPageRef]);

  const [extension] = useState<Extension>(() => [
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      for (const spot of pendingLinkSpots.current) {
        spot.from = update.changes.mapPos(spot.from, 1);
        spot.to = Math.max(spot.from, update.changes.mapPos(spot.to, -1));
      }
    }),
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
        if (media.length > 0) {
          const startedOn = nodeKeyRef.current;
          void (async () => {
            let cursor = dropPos;
            for (const f of media) {
              const snippet = await onMediaInsertRef.current(f);
              if (!snippet) continue;
              const view = stillOn(startedOn, (body) => appendBlock(body, snippet));
              if (!view) continue;
              // The upload await can let an autosave value-sync shrink the
              // doc, so the captured absolute `cursor` may now exceed doc
              // length → RangeError (the rest of the images silently dropped).
              // Clamp to the live doc before each insert.
              const from = Math.min(cursor, view.state.doc.length);
              dispatchUserEdit(view, {
                changes: { from, insert: snippet },
                selection: { anchor: from + snippet.length },
              });
              cursor = from + snippet.length;
            }
          })();
        }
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
