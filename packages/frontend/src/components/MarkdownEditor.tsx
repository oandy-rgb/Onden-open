import { Suspense, useEffect, useRef, useState, useCallback, useMemo, useSyncExternalStore, forwardRef, useImperativeHandle, type ReactNode, type RefObject } from "react";
import { addToast } from "../lib/appStore";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { ExternalSync } from "../lib/editorChangeOrigin";
import { afterText } from "../lib/typingHold";
import { useEditorNoteText } from "./EditorNoteText";
import { useEditorLateInserts } from "./EditorLateInserts";
import { useEditorCompletion } from "./EditorCompletionMenu";
import { useEditorTypingHints } from "./EditorTypingHints";
import { useEditorToolbars } from "./EditorToolbars";
import { useEditorPaneControls } from "./EditorPaneControls";
import { useAfterRenderRef } from "../hooks/useAfterRenderRef";
import type { ContentNode, NodeAttribute, SchemaField, Tag } from "../lib/api";
import { taskNotice } from "../lib/editorBlocks";
import { lineTasks } from "../lib/editorCheckboxes";
import { lineTasksOf } from "../lib/taskLineBoxes";
import { editorAnchors, setEditorAnchors } from "../lib/editorAnchors";
import { anchorSpansOf, anchorsVersion, watchAnchors } from "../lib/blockAnchorStore";
import { editorCitations, setCitations } from "../lib/blockSafety";
import { editorPartLinks } from "../lib/editorPartLinks";
import { refreshEmbeds, type EmbedContext, type EmbedEditRequest } from "../lib/editorEmbeds";
import { mentionCardsExtension, setMentionCards } from "../lib/editorMentions";
import { setSuggestionPlaces, suggestionPlacesExtension, type SuggestionHost } from "../lib/editorSuggestions";
import type { Place } from "../lib/aiSuggestions";
import type { MentionsHost } from "../lib/agentMentions";
import { useTaskRefs } from "../lib/taskRefs";
import EmbedEditSheet from "./EmbedEditSheet";
import { useEditorLinkFollow } from "./useEditorLinkFollow";
import { emptyDocHint } from "../lib/editorEmptyHint";
import { useT } from "../lib/i18n";
import { NO_WORDS } from "../lib/lineWords";
import { functionWord } from "@onden/markdown/block-functions";
import { isImeComposing, isEscapeKey } from "../lib/keys";
import { type InsertPageKind, type SlashItem, type TagItem } from "../lib/editorCompletion";
export type { InsertPageKind } from "../lib/editorCompletion";
import { storageType } from "@onden/markdown";
import { type CaretPoint } from "../lib/popoverPoint";
import { Popover, useInlinePopover, TextField } from "./ui";
import type { HandToAi } from "../hooks/useHandToAi";
import type { BlockFunction } from "../lib/tagFunctions";
import { lazyWithReload } from "../lib/lazyWithReload";

const HandToAiPreview = lazyWithReload(() => import("./HandToAiPreview"), { floats: true });
import { editorFind, openFind, revealFirstMatch } from "../lib/editorFind";
import "../lib/editorFind.css";
import "../lib/editorTools.css";
import { foldAllHeadings, revealFolded, headingFolding, unfoldAllHeadings } from "../lib/editorFold";
import { saveFoldMarks } from "../lib/editorFoldStore";
import { typewriterScroll } from "../lib/editorKeyboard";
import { useFocusOnceEditable } from "../hooks/useFocusOnceEditable";
import { noteEditorCore, setNoteEditorReadOnly, setNoteEditorCardsOff, setNoteEditorTaskWords } from "../lib/noteEditorCore";
import { editorSelectionTools } from "../lib/editorSelectionTools";
import { bindEditorNote } from "../lib/editorParagraphActions";
import { blockHistoryPreview } from "../lib/blockHistoryPreview";
import { paragraphFrame } from "../lib/editorParagraphFrame";
import { useMoveMarks } from "./moveNotes";
import { blockMove } from "../lib/editorBlockMove";
import { dispatchUserEdit } from "../lib/editorFormat";
import type { BlockCitationRow } from "@onden/contract";

const NO_FUNCTIONS: BlockFunction[] = [];

type Props = {
  value: string;
  onChange: (v: string) => void;
  /** An IME composition opened (true) or closed (false). The host keeps outside text away meanwhile
   *  (draftActions.setEditorComposing); a `value` that changes anyway waits here for the end (see the sync below). */
  onComposingChange?: (composing: boolean, owner: symbol) => void;
  nodes: ContentNode[];
  // G5 cursor state preservation. When set, the editor writes the live caret
  // position to sessionStorage("onden.cursor.<nodeKey>") on every selection
  // change, and reads sessionStorage("onden.pendingCursor.<nodeKey>") on
  // mount — if found, applies the cursor + deletes the pending entry. This
  // is the handoff for the restore-cursor flow: RestorePreviewModal stages
  // a pending cursor after a successful restore; the editor picks it up
  // when the node is next opened.
  // Reference: Logseq worker/undo_redo.cljs:291 record-editor-info!.
  nodeKey?: string;
  /** The note's title: what "Copy block link" puts before the paragraph's words (`[[title/words]]`). */
  noteTitle?: string;
  // The `{` menu's tags (lib/moduleLibrary hashtagSuggestionTags): the
  // person's own, those of imported modules and those of modules not
  // imported yet. Choosing one of the last calls onImportModuleTag, which
  // asks first, imports, and resolves the tag's name to write (null: nothing
  // is written).
  workspaceTags?: TagItem[];
  onImportModuleTag?: (moduleId: string, name: string) => Promise<string | null>;
  // Upload a dropped/pasted image and return the markdown snippet to insert at
  // the caret (e.g. "![alt](https://…/foo.png)"). Returning null suppresses
  // the insert — caller is expected to surface its own error UI.
  onMediaInsert: (file: File) => Promise<string | null>;
  // Called when one or more dropped files were not images, so the caller can
  // surface "only images can be dropped" feedback. The editor still calls
  // preventDefault so the browser doesn't navigate to the dropped file.
  onUnsupportedDrop?: (files: File[]) => void;
  placeholder?: string;
  /** Make a note titled `title` for `[[` to link to (no tag is applied). Without it the menu offers no new note. */
  onCreateNote?: (title: string) => Promise<ContentNode | null>;
  // Slash → set attribute. When `attrClassTags` carries any class tag with
  // schema_fields and `onAttrSet` is provided, the slash menu surfaces a
  // row per schema field labelled "Set <field>". Selecting one removes the
  // slash text from the markdown and calls onAttrSet — the host prompts
  // for the value (v1 uses window.prompt to skip a second popup state).
  attrClassTags?: Tag[];
  onAttrSet?: (key: string, value: string, valueType: NodeAttribute["value_type"]) => Promise<void> | void;
  // Checkbox → agenda task. When provided, a `- [ ]` line in the body can be
  // promoted to a real task node (linked to the active note via the existing
  // addTask mutation) — so a typed checkbox stops being inert markdown and
  // joins the agenda. The source line's box is ticked to `- [x]` afterwards so
  // the note records that it was promoted; the task node owns live state from
  // then on. Returns true on success so the editor only ticks the box when the
  // task actually minted.
  onCreateTask?: (title: string) => Promise<boolean>;
  /** Slash → PDF / handwriting page: create the page under this note
   *  (a PDF from `file`) and resolve its title, or null when it failed. */
  onInsertPage?: (kind: InsertPageKind, file?: File) => Promise<string | null>;
  /** Items imported modules add to the `/` menu (OverviewEditor builds them
   *  from modules/types SlashInsert, for the open note). */
  moduleInserts?: ReadonlyArray<Extract<SlashItem, { kind: "module" }>>;
  /** An insert that waits on the network (an image upload, a created page or
   *  task, an extracted note) finished after the editor moved to another note
   *  (`nodeKey` changed). Apply `edit` to the note it was started in instead
   *  of this document. Without it, such a late insert is dropped. */
  editLeftNote?: (nodeKey: string, edit: (body: string) => string) => void;
  // Distraction-free writing. When true the editor keeps the active line
  // vertically centred as you type (typewriter-scroll) — the caret stays put
  // while text flows up around it, the way iA Writer / Typora zen modes do.
  // The host (OverviewEditor) also hides the surrounding chrome via a
  // body-level class; this prop only governs the in-editor scroll behaviour.
  zen?: boolean;
  /** The note can be read but not changed by this person (a viewer, or only a
   *  viewer of the note's space). Toggled in place, like zen. */
  readOnly?: boolean;
  /** 「看整篇當時的樣子」 in 「這段的歷史」: open the note's own history at a save. */
  onOpenNoteHistory?: (versionId: string | null) => void;
  /** The catalog's functions a paragraph can take (lib/tagFunctions blockFunctions): the tag
   *  panel's 「試試功能」, each writing the function's tag into the block's `{…}` (block nodes). */
  blockFunctions?: BlockFunction[];
  /** The words that make a checkbox line a task (lib/lineWords; empty while the tasks module is off). */
  taskWords?: readonly string[];
  /** The review module is off: `{{review}}` reads as written. */
  cardsOff?: boolean;
  /** Open a note an embed shows (the 「開啟手寫頁」 button under a `![[drawing]]`,
   *  lib/editorEmbeds): its title and id, as a clicked [[link]] opens it. */
  onOpenWikilink?: (label: string, targetId: string | null) => void;
  /** May this person change the note an embed shows? The embed's editor opens
   *  read-only when not. */
  canEditEmbedSource?: (node: { space_id?: string | null }) => boolean;
  /** Who cites the paragraphs of this note (hooks/useBlockCitations): a small number at the right
   *  edge of each cited paragraph, and the undo notice when one is deleted. */
  blockCitations?: readonly BlockCitationRow[];
  /** A tap on one of those numbers: the paragraph's `^id` and the number's element. */
  onOpenBlockCitations?: (blockId: string, anchor: HTMLElement) => void;
  /** `@ai` mentions: the `@` menu, and the card under each mention saying whether
   *  it was sent and how it went. Absent: `@` is only text. */
  mentions?: MentionsHost;
  /** An AI's pending places, drawn in the text with Accept / Reject each
   *  (lib/editorSuggestions). Absent: nothing is drawn. */
  suggestions?: { places: readonly Place[]; onDecide: SuggestionHost["onDecide"] };
  /** 「交給 AI」 (hooks/useHandToAi): the selection bar and the paragraph menu get an 「AI」 entry. Absent: none. */
  handToAi?: HandToAi;
};

// Imperative handle so a host toolbar (OverviewEditor's "Insert image" button)
// can push a picked file through the SAME upload→insert path the paste/drop
// handlers use, inserting the returned markdown at the live caret. This is the
// mobile-reachable entry point: a hidden <input type=file> has no paste/drag
// equivalent on iOS, so the camera roll was previously unreachable.
export type MarkdownEditorHandle = {
  insertMediaFile: (file: File) => Promise<void>;
  /** Insert text at the caret (kept while a dialog had focus) and refocus. */
  insertText: (text: string, options?: { endIfNoCaret?: boolean }) => void;
  /** Open 「在本篇找字」, pre-filled with the last searched words. */
  openFind: () => void;
  /** Scroll to the first place `words` stand in the text and mark them for a moment; caret and focus stay. */
  revealWords: (words: string) => void;
  /** 「全部收起」／「全部展開」 for the headings of this note. */
  foldAll: () => void;
  unfoldAll: () => void;
  /** Scroll the 0-based line to the top of the page (the info panel's 「段落」). */
  scrollToLine: (line: number) => void;
  /** Each 0-based line's top edge in viewport pixels. */
  lineTops: (lines: readonly number[]) => number[];
  /** Focus the editor with the caret at a character offset (clamped to the text). */
  focusAt: (offset: number) => void;
  /** Focus at the end of the text; false when the editor cannot take focus (yet). */
  focusEnd: () => boolean;
  /** Type `words` as a new paragraph at the end of the text, with the caret after them. */
  appendWords: (words: string) => void;
  /** Live editing (modules/collab, experiment): the editor view (null before it exists), for the session to read the text it
   *  joins with and to install what follows the room. `inRoom` says whether a room holds the text now: while one does, the `value`
   *  prop is not pushed into the editor (it could land between two remote updates and undo one). */
  roomView: (inRoom?: boolean) => EditorView | null;
};

// ── CodeMirror theme ──────────────────────────────────────────────────────────

const editorTheme = EditorView.theme({
  "&": { fontSize: "0.9rem", fontFamily: "ui-monospace, 'Cascadia Code', Menlo, monospace" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { overflow: "visible", lineHeight: "1.7", minHeight: "160px" },
  ".cm-content": { padding: "12px 16px", caretColor: "var(--ac-accent)" },
  ".cm-line": { padding: "0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ac-accent)", borderLeftWidth: "2px" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground":
    { background: "color-mix(in srgb, var(--ac-accent) 22%, transparent)" },
  ".cm-activeLine": { background: "transparent" },
  ".cm-gutters": { display: "none" },
});

/** The box a `/` 「Set …」 item opens where the list was, for the value: Enter hands it to `onAttrSet`, Esc or
 *  leaving the box drops it, and focus goes back to the editor either way. */
function useAttributeValueInput(viewRef: RefObject<EditorView | null>, onAttrSet: Props["onAttrSet"]): { open: (field: SchemaField, at: CaretPoint) => void; element: ReactNode } {
  const t = useT();
  const onAttrSetRef = useAfterRenderRef(onAttrSet);
  // Inline "set attribute value" input, replacing the old window.prompt() leak.
  // When non-null, a small theme-tokened text box is rendered at the slash
  // trigger's coordinates (x/y captured from the popup before it closes).
  // Enter commits via onAttrSet; Escape cancels. The slash text is already
  // removed from the doc before this opens.
  const [attrInput, setAttrInput] = useState<null | ({
    field: SchemaField;
    value: string;
  } & CaretPoint)>(null);
  const attrInputRef = useRef<HTMLInputElement>(null);

  // ── Inline attribute-value input ─────────────────────────────────────────────
  // Commit the typed value through onAttrSet, then close the input and return
  // focus to the editor. Empty value is a no-op commit (treated as cancel) so
  // an accidental Enter doesn't write a blank attribute.
  const commitAttrInput = useCallback(() => {
    const ai = attrInput;
    if (!ai) return;
    const raw = ai.value.trim();
    if (raw && onAttrSetRef.current) {
      void onAttrSetRef.current(ai.field.name, raw, storageType(ai.field.type));
    }
    setAttrInput(null);
    viewRef.current?.focus();
  }, [attrInput, onAttrSetRef, viewRef]);

  const cancelAttrInput = useCallback(() => {
    setAttrInput(null);
    viewRef.current?.focus();
  }, [viewRef]);

  // Focus the inline attr input when it opens (after the doc-edit that removed
  // the slash trigger has settled the editor's own focus).
  useEffect(() => { if (attrInput) attrInputRef.current?.focus(); }, [attrInput]);

  const attrPop = useInlinePopover({ open: !!attrInput, onClose: () => setAttrInput(null), at: attrInput ? { x: attrInput.x + 12, y: attrInput.y + 4, lineTop: attrInput.lineTop - 4 } : undefined });

  const open = useCallback((field: SchemaField, at: CaretPoint) => setAttrInput({ field, value: "", ...at }), []);

  const element = attrInput && (
    <Popover popover={attrPop} label={t("Set {field}", { field: attrInput.field.label ?? attrInput.field.name })} role="group" className="slash-menu-popup">
      {/* Inline attribute-value input — replaces the old window.prompt().
          Reuses the slash-menu surface + settings-input control (both
          theme-tokened, globally loaded) so it reads as part of the editor,
          not a browser chrome dialog. Enter commits, Escape cancels. */}
      <div className="slash-menu ui-surface--float">
        <label className="slash-menu-empty">
          {t("Set {field}", { field: attrInput.field.label ?? attrInput.field.name })}
          {attrInput.field.type === "select" && attrInput.field.options
            ? ` (${attrInput.field.options.join(" / ")})`
            : attrInput.field.type !== "text"
              ? ` (${attrInput.field.type})`
              : ""}
        </label>
        <TextField
          ref={attrInputRef}
          className="settings-input"
          value={attrInput.value}
          placeholder={t("Value…")}
          autoFocus
          onChange={e => setAttrInput(prev => prev ? { ...prev, value: e.target.value } : prev)}
          onKeyDown={e => {
            // IME guard: don't commit while a CJK candidate is being picked.
            if (isImeComposing(e)) return;
            if (e.key === "Enter") { e.preventDefault(); commitAttrInput(); }
            if (isEscapeKey(e)) { e.preventDefault(); cancelAttrInput(); }
          }}
          onBlur={cancelAttrInput}
        />
      </div>
    </Popover>
  );

  return { open, element };
}

// ── Component ─────────────────────────────────────────────────────────────────

function MarkdownEditor({
  value, onChange, onComposingChange, nodes, nodeKey, noteTitle, workspaceTags = [], onMediaInsert, onUnsupportedDrop, placeholder,
  onCreateNote, attrClassTags = [], onAttrSet, onCreateTask, onInsertPage, moduleInserts, editLeftNote, zen = false, readOnly = false, blockFunctions = NO_FUNCTIONS, taskWords = NO_WORDS, cardsOff = false,
  onOpenWikilink, onImportModuleTag, canEditEmbedSource, blockCitations, onOpenBlockCitations, onOpenNoteHistory, mentions, suggestions, handToAi,
}: Props, ref: React.Ref<MarkdownEditorHandle>) {
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  const openCitationsRef = useRef(onOpenBlockCitations);
  openCitationsRef.current = onOpenBlockCitations;
  // The editor is not remounted per note: code that outlives a render asks this which note it shows.
  const nodeKeyRef = useAfterRenderRef(nodeKey);
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef      = useRef<EditorView | null>(null);
  // Typewriter-scroll lives in a compartment so toggling zen reconfigures the
  // running editor in place (no remount, no lost caret).
  const typewriterRef = useRef(new Compartment());
  // the function is what gets written; the words only say the tasks module is on
  const taskWord = taskWords.length > 0 ? functionWord("task") : null;
  // What waits on the network (media, a new page, note or task) and lands in the note it was started in.
  const inserts = useEditorLateInserts({
    viewRef, nodeKeyRef, taskWord,
    host: { onMediaInsert, onUnsupportedDrop, editLeftNote, onCreateNote, onCreateTask, onInsertPage, onImportModuleTag },
  });
  const { insertMedia: insertMediaAtCaret, completeItem } = inserts;
  // The tasks of this note's task lines, by their line's anchor: a task line's box shows (and writes) its task (lib/editorCheckboxes.ts);
  // the preview and a board card read the same rows the same way (lib/taskLineBoxes.ts).
  const lineTasksRef = useRef(new Compartment());
  const taskRefs = useTaskRefs();
  const noteLineTasks = useMemo(() => lineTasksOf(taskRefs, nodeKey), [taskRefs, nodeKey]);
  const noteLineTasksRef = useRef(noteLineTasks);
  noteLineTasksRef.current = noteLineTasks;
  // Keep latest prop values accessible from CM closures
  const nodesRef = useRef(nodes);
  // A task embed (`![[onden://node/…]]`) is drawn from the tasks the reader holds (`taskRefs`, above).
  useEffect(() => {
    nodesRef.current = nodes;
    viewRef.current?.dispatch({ effects: refreshEmbeds.of(null) });
  }, [nodes, taskRefs]);
  const canEditEmbedSourceRef = useRef(canEditEmbedSource);
  canEditEmbedSourceRef.current = canEditEmbedSource;
  const readOnlyRef2 = useRef(readOnly);
  readOnlyRef2.current = readOnly;
  const onOpenWikilinkRef = useRef(onOpenWikilink);
  useEffect(() => { onOpenWikilinkRef.current = onOpenWikilink; }, [onOpenWikilink]);
  // Tap / Ctrl+click on a link follows it; the touch "Open" chip (lib/editorLinkFollow).
  const linkFollow = useEditorLinkFollow({ viewRef, nodes, nodeKey, onOpenWikilink });
  // A tap on a block / section / note embed edits its source here.
  const [embedEdit, setEmbedEdit] = useState<EmbedEditRequest | null>(null);
  // `![[…]]` lines show their embed (lib/editorEmbeds), resolved against the
  // latest notes from the note being edited.

  // The `@` menu and the cards under mentions; read through a ref so the
  // editor keeps one extension for its whole life.
  const mentionsRef = useRef(mentions);
  useEffect(() => { mentionsRef.current = mentions; }, [mentions]);
  const [mentionCards] = useState(() => mentionCardsExtension({ onAction: (key, action) => mentionsRef.current?.onAction(key, action) }));
  // An AI's pending places: one extension for the editor's life, the host read through a ref.
  const suggestionsRef = useRef(suggestions);
  useEffect(() => { suggestionsRef.current = suggestions; }, [suggestions]);
  const [suggestionPlaces] = useState(() => suggestionPlacesExtension({ onDecide: (place, decision) => suggestionsRef.current?.onDecide(place, decision) }));
  // `[[筆記/段落]]` shows the paragraph's words as they are now (lib/editorPartLinks).
  const [partLinksExtension] = useState(() => editorPartLinks(() => {
    const notes = nodesRef.current;
    const self = notes.find((n) => n.id === nodeKeyRef.current);
    return { nodes: notes, from: self ? { id: self.id, space_id: self.space_id } : null };
  }));
  // Deleting a paragraph that part links in other notes point to says so (lib/blockSafety).
  const [embedContext] = useState(() => (): EmbedContext => {
    const notes = nodesRef.current;
    const self = notes.find((n) => n.id === nodeKeyRef.current);
    return {
      nodes: notes,
      from: self ? { id: self.id, space_id: self.space_id } : null,
      onEdit: setEmbedEdit,
      // 「救回」 on a deleted paragraph's embed: only where this person may edit the note it was in.
      canRestoreBlock: (source) => !readOnlyRef2.current && (canEditEmbedSourceRef.current?.(source as { space_id?: string | null }) ?? false),
      onOpen: (nodeId) => {
        const open = onOpenWikilinkRef.current;
        if (open) open(notes.find((n) => n.id === nodeId)?.title ?? "", nodeId);
      },
    };
  });

  // Other panes (lib/editorCaretStore) follow this editor's caret and ask it to scroll or change its text.
  const paneControls = useEditorPaneControls(viewRef, nodeKeyRef, nodeKey);

  const insertTextAtCaret = useCallback((text: string, options?: { endIfNoCaret?: boolean }) => {
    const view = viewRef.current;
    if (!view || view.state.readOnly) return;
    const { head, empty } = view.state.selection.main;
    // A caret still at the very start of a text that has some, in an editor nobody is typing in, was never placed.
    const pos = options?.endIfNoCaret && head === 0 && empty && !view.hasFocus && view.state.doc.length > 0 ? view.state.doc.length : head;
    dispatchUserEdit(view, { changes: { from: pos, insert: text }, selection: { anchor: pos + text.length } });
    view.focus();
  }, []);

  // Notes about what was just typed (a `#word`, several `{…}`).
  const hints = useEditorTypingHints(viewRef, readOnly);
  const attribute = useAttributeValueInput(viewRef, onAttrSet);

  // What a chosen suggestion still asks for once its text is written.
  const completion = useEditorCompletion({
    viewRef, nodeKey, nodes,
    offers: { tags: workspaceTags, attrClassTags, canSetAttr: !!onAttrSet, canInsertPage: !!onInsertPage, canCreateNote: inserts.canCreateNote, moduleItems: moduleInserts, mentions },
    onPicked: (view, next, at) => {
      // The value input opens where the list was; focus goes to it, not the editor.
      if (next?.kind === "attr") attribute.open(next.field, at);
      else completeItem(view, next);
    },
  });

  // ── Initialize editor ──────────────────────────────────────────────────────

  useEffect(() => {
    if (!containerRef.current) return;

    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [noteEditorCore({
          history: text.history(),
          embeds: embedContext,
          readOnly,
          taskWords,
          cardsOff,
          enterFirst: completion.accept,
          afterFormat: toolbars.close,
          // Each lands where the caret is, in order, so the person can keep typing after the last.
          pasteMedia: inserts.pasteMedia,
          partLinkPaste: () => ({
            noteId: nodeKeyRef.current,
            stillOn: (id) => (id === nodeKeyRef.current ? viewRef.current : null),
          }),
          host: [
            EditorView.contentAttributes.of({ "aria-label": t("Note content") }),
            editorTheme,
            typewriterRef.current.of(zen ? typewriterScroll : []),
            blockHistoryPreview,
            paragraphFrame,
            blockMove,
            headingFolding((marks) => saveFoldMarks(nodeKeyRef.current, marks), ExternalSync),
            editorSelectionTools(),
            editorAnchors(() => nodeKeyRef.current),
            taskNotice.of((notice) => addToast(
              "created" in notice ? tRef.current("{n} tasks created", { n: notice.created })
                : tRef.current(notice.refused === "heading" ? "A heading can't become a task. Put the words on a normal line first." : "A quote can't become a task. Put the words on a normal line first."),
              "info")),
            lineTasksRef.current.of(lineTasks.of(noteLineTasksRef.current)),
            editorCitations((blockId, anchor) => openCitationsRef.current?.(blockId, anchor)),
            partLinksExtension,
            mentionCards,
            suggestionPlaces,
            moveMarks,
            linkFollow.extension,
            emptyDocHint(placeholder ?? ""),
            editorFind,
            // Ahead of the core's keys, which end with CodeMirror's defaults (lib/noteEditorCore).
            keymap.of([
              { key: "ArrowDown", run: completion.next },
              { key: "ArrowUp", run: completion.previous },
              { key: "Escape", run: completion.dismiss },
              // Tab takes the highlighted row, as Enter does; with no list it is the core's indent.
              { key: "Tab", run: (v) => !v.composing && completion.accept() },
              { key: "Mod-Shift-Enter", run: toolbars.promoteTaskAtCaret },
            ]),
            text.extension,
            paneControls,
            inserts.extension,
            completion.extension,
            hints.extension,
            toolbars.extension,
          ],
        })],
      }),
      parent: containerRef.current,
    });

    viewRef.current = view;
    bindEditorNote(view, () => nodeKeyRef.current);

    return () => {
      view.destroy(); viewRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Which note's text the editor holds, what the host hears of it, and what is put back when it arrives.
  // Called after the effect that creates the view: its effects need one.
  const text = useEditorNoteText({ viewRef, nodeKeyRef, nodeKey, value, onChange, onComposingChange });
  const { enterRoom } = text;
  const moveMarks = useMoveMarks(viewRef, nodeKey);

  // The bars and menus over the text. After the view too: the keyboard watch needs one.
  const toolbars = useEditorToolbars({
    viewRef, nodeKey, readOnly, onOpenNoteHistory, inserts,
    menu: { noteTitle, tags: workspaceTags, functions: blockFunctions, handToAi, onImportModuleTag },
  });

  useImperativeHandle(ref, () => ({ insertMediaFile: insertMediaAtCaret, insertText: insertTextAtCaret, openFind: () => { const v = viewRef.current; if (v) openFind(v); },
    revealWords: (words) => { const v = viewRef.current; if (v) revealFirstMatch(v, words); },
    foldAll: () => { const v = viewRef.current; if (v) foldAllHeadings(v); },
    unfoldAll: () => { const v = viewRef.current; if (v) unfoldAllHeadings(v); },
    scrollToLine: (line) => {
      const v = viewRef.current;
      if (!v) return;
      const from = v.state.doc.line(Math.min(Math.max(line + 1, 1), v.state.doc.lines)).from;
      revealFolded(v, from);
      v.dispatch({ effects: EditorView.scrollIntoView(from, { y: "start", yMargin: 16 }) });
    },
    lineTops: (lines) => {
      const v = viewRef.current;
      return lines.map((line) => v ? v.documentTop + v.lineBlockAt(v.state.doc.line(Math.min(Math.max(line + 1, 1), v.state.doc.lines)).from).top : NaN);
    },
    focusAt: (offset) => {
      const v = viewRef.current;
      if (!v) return;
      const anchor = Math.min(Math.max(offset, 0), v.state.doc.length);
      v.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
      v.focus();
    },
    focusEnd: () => {
      const v = viewRef.current;
      if (!v) return false;
      v.dispatch({ selection: { anchor: v.state.doc.length } });
      v.focus();
      return v.hasFocus;
    },
    appendWords: (words) => {
      const v = viewRef.current;
      if (!v) return;
      const from = v.state.doc.length;
      const insert = afterText(v.state.doc.toString(), words);
      dispatchUserEdit(v, { changes: { from, insert }, selection: { anchor: from + insert.length } });
    },
    roomView: (inRoom) => {
      if (inRoom !== undefined) enterRoom(inRoom);
      return viewRef.current;
    },
  }), [insertMediaAtCaret, insertTextAtCaret, enterRoom]);

  // The numbers beside cited paragraphs follow the host's latest answer.
  useEffect(() => { viewRef.current?.dispatch({ effects: setCitations.of(blockCitations ?? []) }); }, [blockCitations, nodeKey]);

  // The cards under mentions follow the host's latest.
  const mentionCardList = mentions?.cards;
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setMentionCards.of(mentionCardList ? [...mentionCardList] : []) });
  }, [mentionCardList]);

  // Where the note's paragraphs are, as the server last measured them (the editor moves them with each keystroke:
  // lib/editorAnchors). After the text sync above, so they are checked against this note's text; again whenever the
  // server's anchors change.
  const anchorsSeen = useSyncExternalStore(watchAnchors, anchorsVersion, () => 0);
  useEffect(() => {
    const view = viewRef.current;
    if (view) view.dispatch({ effects: setEditorAnchors.of(nodeKey ? anchorSpansOf(nodeKey, view.state.doc.toString()) : []) });
  }, [nodeKey, anchorsSeen]);

  // The places under an AI's suggestions follow the host's latest. After the
  // text sync above, and again when the text changes: the places were counted
  // on the host's text, and a sync that lands after them would move them.
  const suggestionList = suggestions?.places;
  // Nothing to draw and nothing drawn: no transaction (this runs on every key, and each one costs the whole editor an update).
  const placesShown = useRef(false);
  useEffect(() => {
    const any = !!suggestionList?.length;
    if (!any && !placesShown.current) return;
    placesShown.current = any;
    viewRef.current?.dispatch({ effects: setSuggestionPlaces.of(suggestionList ? [...suggestionList] : []) });
  }, [suggestionList, value]);

  // Reconfigure typewriter-scroll when zen toggles live (the editor never
  // remounts — only this compartment swaps, so the caret is preserved). On
  // turning zen ON, immediately centre the current line so the jump happens
  // once on toggle rather than only on the next keystroke.
  useEffect(() => {
    if (viewRef.current) setNoteEditorTaskWords(viewRef.current, taskWords);
  }, [taskWords]);

  useEffect(() => {
    if (viewRef.current) setNoteEditorCardsOff(viewRef.current, cardsOff);
  }, [cardsOff]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: lineTasksRef.current.reconfigure(lineTasks.of(noteLineTasks)) });
  }, [noteLineTasks]);

  useEffect(() => {
    if (viewRef.current) setNoteEditorReadOnly(viewRef.current, readOnly);
  }, [readOnly]);
  // A click made while the notes were still opening gets its caret now.
  useFocusOnceEditable(viewRef, readOnly, nodeKey);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: typewriterRef.current.reconfigure(zen ? typewriterScroll : []) });
    if (zen) {
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "center" }) });
    }
  }, [zen]);

  return (
    <div ref={toolbars.wrapRef} className="md-editor-wrap">
      <div ref={containerRef} className="md-editor-cm" />
      {toolbars.beside}
      {linkFollow.chip}
      {toolbars.historySheet}
      {embedEdit && (
        <EmbedEditSheet
          embed={embedEdit.embed} hostNodeId={nodeKey ?? null}
          canEdit={canEditEmbedSource?.(embedEdit.embed.node) ?? false}
          onOpenSource={(id, title) => onOpenWikilink?.(title, id)}
          onRevealSyntax={embedEdit.revealSource}
          onExpand={embedEdit.embed.kind === "note" && !embedEdit.embed.heading ? toolbars.expandEmbeddedNote(embedEdit.embed.node.id) : undefined}
          onClose={() => setEmbedEdit(null)}
        />
      )}

      {toolbars.bar}

      {hints.element}

      {completion.element}

      {attribute.element}

      {handToAi && <Suspense fallback={null}><HandToAiPreview hand={handToAi} /></Suspense>}
      {toolbars.floating}
    </div>
  );
}

export default forwardRef<MarkdownEditorHandle, Props>(MarkdownEditor);
