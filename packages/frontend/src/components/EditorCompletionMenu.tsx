import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { EditorView, type Command } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { CheckSquare, Square, Plus } from "lucide-react";
import type { ContentNode, Tag } from "../lib/api";
import { useT } from "../lib/i18n";
import { applyCompletion, getCompletions, type CompletionFollowUp, type CompletionItem, type CompletionType, type FunctionItem, type SlashItem, type TagItem, type TaskLinkItem } from "../lib/editorCompletion";
import { functionWord } from "@onden/markdown/block-functions";
import { typedFunctions } from "../lib/tagFunctions";
import { useModuleFilter } from "../hooks/useModuleFilter";
import { useLineWords } from "../lib/appStore";
import { completionTriggerAt } from "../lib/noteEditorCore";
import { changeOrigin } from "../lib/editorChangeOrigin";
import { caretPoint, type CaretPoint } from "../lib/popoverPoint";
import type { MentionRow, MentionsHost, SkillRow } from "../lib/agentMentions";
import { useTaskRefs } from "../lib/taskRefs";
import { useLinkTargets } from "../hooks/useLinkTargets";
import { useBlockRefs } from "../hooks/useBlockRefs";
import { useAfterRenderRef } from "../hooks/useAfterRenderRef";
import type { LinkTargetRow as LinkTargetItem } from "../lib/wikilinkTargets";
import { isBlockRefRow } from "../lib/blockRefSearch";
import { Popover, useInlinePopover, Pressable } from "./ui";
import { SnippetText } from "./SnippetText";
import { LinkTargetRow } from "./LinkTargetRow";
import { BlockRefRow } from "./BlockRefRow";
import { SearchIncompleteNotice } from "./SearchOfflineNotice";

/** Lists that are not drawn while they hold nothing: what was typed is then only text (`{{date}}`). */
const HIDDEN_WHEN_EMPTY: readonly CompletionType[] = ["mention", "skill", "blockfn"];

type PopupState = {
  type: CompletionType;
  query: string;
  triggerStart: number;
} & CaretPoint;

/** What the host has for the lists to offer. */
type CompletionOffers = {
  tags: TagItem[];
  attrClassTags: Tag[];
  canSetAttr: boolean;
  canInsertPage: boolean;
  canCreateNote: boolean;
  moduleItems?: ReadonlyArray<Extract<SlashItem, { kind: "module" }>>;
  /** Absent: `@` is only text. */
  mentions?: MentionsHost;
};

/** The list that opens at the caret while `[[`, `((`, `/`, `#`, `{` or `@` is being typed: when it opens and closes,
 *  what it lists, and writing the chosen item. Only the person's own typing opens it.
 *
 *  The host puts `extension` in the view, renders `element`, and binds its keys to the four commands: `next`,
 *  `previous` and `dismiss` (each false when the list did not take the key), and `accept` for Enter and Tab. `onPicked` gets
 *  what the chosen item still asks for (nothing: null) and where the list was. */
export function useEditorCompletion({ viewRef, nodeKey, nodes, offers, onPicked }: {
  viewRef: RefObject<EditorView | null>;
  nodeKey: string | undefined;
  nodes: ContentNode[];
  offers: CompletionOffers;
  onPicked: (view: EditorView, next: CompletionFollowUp | null, at: CaretPoint) => void;
}): { extension: Extension; element: ReactNode; next: Command; previous: Command; dismiss: Command; accept: () => boolean } {
  const t = useT();
  const taskRefs = useTaskRefs();
  const lineWords = useLineWords();
  const isImported = useModuleFilter();
  const { mentions } = offers;
  const [popup, setPopup] = useState<PopupState | null>(null);
  const [selIdx, setSelIdx] = useState(0);
  // The list belongs to the note it opened in: its trigger position is meaningless in another text.
  const [shownKey, setShownKey] = useState(nodeKey);
  if (shownKey !== nodeKey) { setShownKey(nodeKey); setPopup(null); }
  // Other words typed: back to the first row.
  const [seenQuery, setSeenQuery] = useState(popup?.query);
  if (seenQuery !== popup?.query) { setSeenQuery(popup?.query); setSelIdx(0); }

  // The rows are built from these as of the last committed render.
  const nodesRef = useAfterRenderRef(nodes);
  const tagsRef = useAfterRenderRef(offers.tags);
  const attrClassTagsRef = useAfterRenderRef(offers.attrClassTags);
  const canSetAttrRef = useAfterRenderRef(offers.canSetAttr);
  const canInsertPageRef = useAfterRenderRef(offers.canInsertPage);
  const mentionsRef = useAfterRenderRef(mentions);

  // Refs for synchronous keymap access
  const popupRef      = useRef<PopupState | null>(null);
  const selIdxRef     = useRef(0);
  const popupItemsRef = useRef<unknown[]>([]);
  const applyItemRef  = useRef<(item: unknown) => void>(() => {});

  // Layout effects, not passive ones: the popup's buttons are in the DOM as
  // soon as React commits, and a click (or key) can land before passive
  // effects run — applyItem would then read a stale null popup and do nothing.
  useLayoutEffect(() => { popupRef.current  = popup; },  [popup]);
  useLayoutEffect(() => { selIdxRef.current = selIdx; }, [selIdx]);
  // `[[Note#` lists that note's headings and paragraphs (lib/wikilinkTargets).
  const linkTargets = useLinkTargets(popup?.type === "wikilink" ? popup.query : null, {
    nodes, currentId: nodeKey, currentText: () => viewRef.current?.state.doc.toString() ?? "",
  });
  // `((` searches every note's paragraphs; 「最近存的段落」 lead it and the plain `[[` list.
  // The words being typed are left out of the open note's text, or `((words`
  // would find its own line.
  const blockRefs = useBlockRefs(popup, {
    nodes, currentId: nodeKey, currentText: () => {
      const state = viewRef.current?.state;
      const p = popupRef.current;
      if (!state) return "";
      return p?.type === "blockref" ? state.doc.sliceString(0, p.triggerStart) + state.doc.sliceString(state.selection.main.head) : state.doc.toString();
    },
  });

  // ── Trigger detection ──────────────────────────────────────────────────────

  const detectTrigger = useCallback((view: EditorView) => {
    // No list in code or a formula (lib/noteEditorCore completionTriggerAt).
    const m = completionTriggerAt(view.state);
    // `@` is only text where mentions are not wired (read-only host, no note).
    if (!m || ((m.type === "mention" || m.type === "skill") && !mentionsRef.current)) { setPopup(null); return; }
    const triggerStart = m.triggerStart;
    // No position to draw at (the line is not laid out): close rather than
    // leave the previous popup open over text it no longer belongs to.
    const c = caretPoint(view, triggerStart);
    setPopup(c ? { type: m.type, query: m.query, triggerStart, ...c } : null);
  }, [mentionsRef]);

  // ── Apply autocomplete item ────────────────────────────────────────────────

  const applyItem = (item: unknown) => {
    const view = viewRef.current;
    const p    = popupRef.current;
    if (!view || !p) return;
    const next = applyCompletion(view, p, item as CompletionItem);
    setPopup(null);
    onPicked(view, next, { x: p.x, y: p.y, lineTop: p.lineTop });
  };
  useLayoutEffect(() => { applyItemRef.current = applyItem; });

  // ── Popup items (filtered) ─────────────────────────────────────────────────

  const popupItems = popup ? getCompletions(popup, {
    nodes: nodesRef.current,
    tasks: taskRefs,
    tags: tagsRef.current,
    attrClassTags: attrClassTagsRef.current,
    canSetAttr: canSetAttrRef.current,
    canInsertPage: canInsertPageRef.current,
    moduleItems: offers.moduleItems,
    canCreateNote: offers.canCreateNote,
    functions: typedFunctions(lineWords, isImported),
    linkTargets: linkTargets?.rows,
    blockRefs: blockRefs.rows,
    recentBlocks: blockRefs.recentForWikilink,
    mentionRows: mentions ? mentions.rows : undefined,
    skillRows: mentions ? mentions.skillRows : undefined,
  }) : [];

  useLayoutEffect(() => { popupItemsRef.current = popupItems; });
  // The menus sit just under the caret and never take focus from the text being typed in
  // (their keys, Esc included, are the editor's keymap above); the popover keeps them in the window.
  const completionPop = useInlinePopover({
    open: !!popup && (!HIDDEN_WHEN_EMPTY.includes(popup.type) || popupItems.length > 0),
    onClose: () => setPopup(null),
    at: popup ? { x: popup.x + 12, y: popup.y + 4, lineTop: popup.lineTop - 4 } : undefined,
  });
  // Which AI can be asked is looked up when the menu opens, not on every keystroke.
  const mentionMenu = popup?.type === "mention" || popup?.type === "skill" ? popup.type : null;
  useEffect(() => { if (mentionMenu) mentionsRef.current?.onMenuOpen(mentionMenu); }, [mentionMenu, mentionsRef]);

  // ── Keys ───────────────────────────────────────────────────────────────────

  const [keys] = useState(() => {
    // IME guard (CJK/IME): while a composition is active, the arrows, Esc and Enter belong to the IME candidate
    // picker — the list must NOT hijack them, or a Chinese-speaking user can't select a candidate. Enter is guarded
    // inside the core's Enter, and `accept` is asked after it.
    const step = (by: 1 | -1): Command => (v) => {
      if (v.composing) return false;
      if (!popupRef.current || !popupItemsRef.current.length) return false;
      setSelIdx((i) => (i + by + popupItemsRef.current.length) % popupItemsRef.current.length); return true;
    };
    return {
      next: step(1),
      previous: step(-1),
      dismiss: ((v) => { if (v.composing) return false; if (!popupRef.current) return false; setPopup(null); return true; }) as Command,
      // Enter, Shift+Enter and Tab with the list open apply its item; the core's own rules run otherwise (lib/noteEditorCore).
      accept: (): boolean => {
        if (popupRef.current && popupItemsRef.current.length > 0) {
          applyItemRef.current(popupItemsRef.current[selIdxRef.current]);
          return true;
        }
        return false;
      },
    };
  });

  const [extension] = useState<Extension>(() => EditorView.updateListener.of((update) => {
    if (changeOrigin(update) !== "person") return;
    if (update.docChanged) detectTrigger(update.view);
    // The caret moved without typing (End, Home, arrows, a tap): it left the text the list was
    // completing, and Enter would replace everything up to wherever the caret now is.
    else if (update.selectionSet) setPopup(null);
  }));

  // ── Popup item renderer ────────────────────────────────────────────────────

  function renderPopupItem(item: unknown, i: number) {
    const active = i === selIdx ? " active" : "";
    const renderHintRow = (row: { text: string }) => (
      <Pressable key="hint" className={`slash-menu-item slash-menu-item--mention slash-menu-item--hint${active}`}
        onMouseDown={() => applyItem(row)}
        onMouseEnter={() => setSelIdx(i)}>
        <span className="slash-menu-title">{row.text}</span>
      </Pressable>
    );
    // Create-action row (miss-state of the wikilink popup).
    const create = item as { __create?: "note"; query?: string };
    if (create.__create) {
      const label = t("Create note “{query}”", { query: create.query ?? "" });
      return (
        <Pressable key={`__create-${create.__create}`} className={`slash-menu-item slash-menu-item--create${active}`}
          onMouseDown={() => applyItem(item)}
          onMouseEnter={() => setSelIdx(i)}>
          <span className="slash-menu-icon"><Plus size={16} /></span>
          <span className="slash-menu-title">{label}</span>
        </Pressable>
      );
    }
    if (popup?.type === "slash") {
      const si = item as SlashItem;
      return (
        <Pressable key={si.title} className={`slash-menu-item${active}`}
          onMouseDown={() => applyItem(si)}
          onMouseEnter={() => setSelIdx(i)}>
          <span className="slash-menu-icon"><si.Icon size={16} /></span>
          <span className="slash-menu-title">{t(si.title)}</span>
        </Pressable>
      );
    }
    if (isBlockRefRow(item)) {
      const before = popupItems[i - 1];
      return <BlockRefRow key={`${item.origin}-${item.noteId}-${item.target.start}`} row={item} active={i === selIdx}
        firstOfOrigin={!isBlockRefRow(before) || before.origin !== item.origin}
        onPick={() => applyItem(item)} onHover={() => setSelIdx(i)} />;
    }
    if ("__target" in (item as object)) {
      const row = item as LinkTargetItem;
      const before = popupItems[i - 1] as LinkTargetItem | undefined;
      return <LinkTargetRow key={`${row.target.kind}-${row.target.start}`} row={row} active={i === selIdx}
        firstOfKind={!before || before.target.kind !== row.target.kind}
        onPick={() => applyItem(row)} onHover={() => setSelIdx(i)} />;
    }
    if (popup?.type === "wikilink" && "__task" in (item as object)) {
      const task = item as TaskLinkItem;
      return (
        <Pressable key={`task-${task.id}`} className={`slash-menu-item slash-menu-item--task${active}`}
          onMouseDown={() => applyItem(task)}
          onMouseEnter={() => setSelIdx(i)}>
          <span className="slash-menu-icon" aria-hidden="true">{task.done ? <CheckSquare size={16} /> : <Square size={16} />}</span>
          <span className="slash-menu-title"><SnippetText snippet={{ text: task.title, ranges: task.ranges ?? [] }} markClassName="search-hl" /></span>
          <span className="slash-menu-source">{task.hint}</span>
        </Pressable>
      );
    }
    if (popup?.type === "wikilink") {
      const n = item as { id: string; title: string; ranges?: [number, number][] };
      return (
        <Pressable key={n.id} className={`slash-menu-item${active}`}
          onMouseDown={() => applyItem(n)}
          onMouseEnter={() => setSelIdx(i)}>
          <span className="slash-menu-icon slash-menu-icon--brackets">[[</span>
          <span className="slash-menu-title"><SnippetText snippet={{ text: n.title, ranges: n.ranges ?? [] }} markClassName="search-hl" /></span>
        </Pressable>
      );
    }
    if (popup?.type === "blockfn") {
      const fn = item as FunctionItem;
      return (
        <Pressable key={fn.__fn} className={`slash-menu-item${active}`}
          onMouseDown={() => applyItem(fn)}
          onMouseEnter={() => setSelIdx(i)}>
          <span className="slash-menu-icon"><fn.Icon size={16} aria-hidden="true" /></span>
          <span className="slash-menu-title">{fn.title}</span>
          <span className="slash-menu-source">{functionWord(fn.__fn)}</span>
        </Pressable>
      );
    }
    if (popup?.type === "blocktag") {
      const tg = item as TagItem;
      return (
        <Pressable key={tg.id} className={`slash-menu-item${active}`}
          onMouseDown={() => applyItem(tg)}
          onMouseEnter={() => setSelIdx(i)}>
          <span
            className="slash-menu-icon tag-color-dot"
            style={tg.color ? ({ "--dot-color": tg.color } as CSSProperties) : undefined}
          />
          <span className="slash-menu-title">{tg.name}</span>
          {tg.module && (
            <span className={`slash-menu-source${tg.module?.state === "needs-import" ? " is-needs-import" : ""}`}>
              {tg.module.state === "imported" ? t("From the “{module}” module", { module: t(tg.module.title) })
                : tg.module.state === "needs-import" ? t("Adds the “{module}” function", { module: t(tg.module.title) })
                : t("The “{module}” function is off", { module: t(tg.module.title) })}
            </span>
          )}
        </Pressable>
      );
    }
    if (popup?.type === "mention") {
      const row = item as MentionRow;
      if (row.kind === "hint") return renderHintRow(row);
      return (
        <Pressable key={row.handle} className={`slash-menu-item slash-menu-item--mention${row.available ? "" : " is-unavailable"}${active}`}
          onMouseDown={() => applyItem(row)}
          onMouseEnter={() => setSelIdx(i)}>
          <span className="slash-menu-icon">@</span>
          <span className="slash-menu-title">@{row.handle}</span>
          {row.detail && <span className="slash-menu-source">{row.detail}</span>}
        </Pressable>
      );
    }
    if (popup?.type === "skill") {
      const row = item as SkillRow;
      if (row.kind === "hint") return renderHintRow(row);
      return (
        <Pressable key={row.title} className={`slash-menu-item slash-menu-item--mention${active}`}
          onMouseDown={() => applyItem(row)}
          onMouseEnter={() => setSelIdx(i)}>
          <span className="slash-menu-icon">/</span>
          <span className="slash-menu-title">{row.title}</span>
          {row.detail && <span className="slash-menu-source">{row.detail}</span>}
        </Pressable>
      );
    }
    return null;
  }

  const element = popup && (!HIDDEN_WHEN_EMPTY.includes(popup.type) || popupItems.length > 0) && (
    <Popover popover={completionPop} label={t("Suggestions")} role="group" className="slash-menu-popup">
      {popupItems.length === 0
        ? <div className="slash-menu-empty">
            {popup.type === "slash" ? t("No results")
              : popup.type === "wikilink" ? (
                linkTargets?.status === "loading" ? t("Loading…")
                : linkTargets?.status === "unavailable" ? t("Could not read that note.")
                : linkTargets ? t("No matching headings or paragraphs")
                : t("Type a note title…"))
              : popup.type === "blockref" ? (
                blockRefs.searching ? t("Searching…")
                : popup.query.trim() ? <>{t("No matching paragraphs")}{blockRefs.incomplete && <SearchIncompleteNotice />}</>
                : t("Type words to search the paragraphs of all your notes"))
              : popup.type === "blocktag" ? t("A new tag: close with } and it is made when the note saves")
              : t("Type a tag name…")}
          </div>
        : <>
            <div className="slash-menu ui-surface--float">{popupItems.map((item, i) => renderPopupItem(item, i))}</div>
            {popup.type === "blockref" && blockRefs.incomplete && <SearchIncompleteNotice />}
          </>
      }
    </Popover>
  );

  return { extension, element, ...keys };
}
