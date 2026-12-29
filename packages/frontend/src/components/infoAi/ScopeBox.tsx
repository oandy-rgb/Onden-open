import { useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { ArrowUp, Camera, Check, Eraser, FileText, Hash, ImagePlus, Paperclip, Plus, UserRound, X } from "lucide-react";
import { targetLine, type HandPick, type HandTarget } from "../../lib/handToAi";
import { stepActive } from "../../lib/listNav";
import { useTagRows, useSearchableNodes } from "../../lib/appStore";
import { useT } from "../../lib/i18n";
import { nodeIndexOf } from "../../lib/nodeIndex";
import { displayTitle } from "../../lib/noteLabel";
import { containsTitle } from "../../lib/noteSearch";
import { listsAsNote } from "../../lib/nodeTags";
import { mentionQuery, QUESTION_MAX, withoutMention, SCOPE_MAX, type ScopeChip } from "../../lib/noteChat";
import { isImeComposing } from "../../lib/keys";
import { QUESTION_FILES_MAX } from "@onden/markdown/contract";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useDismiss } from "../../hooks/useEscapeKey";
import type { QuestionFile } from "./questionFile";
import ScopePickSheet, { type ScopePickKind } from "./ScopePickSheet";
import { Button, Chip, FileInput, Img, keepFocus, Popover, Pressable, TextArea, useInlinePopover } from "../ui";

// The question box of the AI conversation. The chips above it say what the AI will read: the open note
// (fixed) and each note or tag the person added (removable). Typing `@` offers notes and tags to add (ranked
// by title: lib/noteSearch containsTitle); choosing one makes a chip and removes the `@word`.
// On a phone typing `@`, and `+` › Note / Tag, open the place picker as a sheet instead (ScopePickSheet);
// leaving it changes nothing in the box.
// The box is one line when empty, grows to about six lines and then scrolls; send is the arrow inside its
// right edge. Enter sends where there is a keyboard (Shift+Enter: a new line); on a phone Enter is a new
// line, and ⌘/Ctrl+Enter sends. An IME candidate's Enter never sends.
// Everything else one can do here is a command in the one list behind `+` and `/`: add an image or a source, choose who
// answers, clear the conversation. The empty box says who answers, as its hint; a command typed out in full (`/clear`)
// is the chosen one, so Enter or the arrow runs it.

const MAX_COMPOSER_LINES = 6;

type Row = { kind: ScopeChip["kind"]; id: string; title: string; parent?: string };
/** Matches the `@` list holds; it scrolls, and typing narrows it. */
const ROWS = 50;

export default function ScopeBox({ nodeId, noteTitle, chips, text, disabled, canSend, sending, onText, onAdd, onRemove, onSend, onClear, hint, jpeg, onAttach, preparing, files, readingFile, onAddFile, onRemoveFile, targets, target, onPick }: {
  targets: HandTarget[]; target: HandTarget | null; onPick: (pick: HandPick) => void;
  jpeg?: string; onAttach: (file: File | null, command?: { original: string; remaining: string }) => Promise<void>; preparing: boolean;
  files: readonly QuestionFile[]; readingFile: boolean; onAddFile: (file: File, command?: { original: string; remaining: string }) => Promise<void>; onRemoveFile: (id: string) => void;
  /** What is going on, after who answers, while the box is empty (the phone's one-row bar has no other place for it). */
  hint?: string;
  /** Absent while there is a question being answered. */
  onClear?: () => void;
  nodeId: string; noteTitle: string; chips: readonly ScopeChip[]; text: string; disabled: boolean; canSend: boolean; sending: boolean;
  onText: (text: string) => void; onAdd: (chip: ScopeChip) => void; onRemove: (chip: ScopeChip) => void; onSend: () => Promise<boolean>;
}) {
  const t = useT();
  const phone = useIsMobile();
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const pendingFile = useRef<{ original: string; remaining: string } | undefined>(undefined);
  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = "";
    // A picture chosen as a file is still a picture: the AI is shown it.
    if (file) void (file.type.startsWith("image/") ? onAttach : onAddFile)(file, pendingFile.current);
    pendingFile.current = undefined;
  };
  const [plus, setPlus] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  // The phone's sheet: what it lists, and what the box holds once something is picked from it.
  const [sheet, setSheet] = useState<{ kind: ScopePickKind; rest: string } | null>(null);
  const [sourcePicker, setSourcePicker] = useState<{ kind: ScopeChip['kind']; original: string; prefix: string } | null>(null);
  const kind = sourcePicker?.kind;
  useDismiss(() => {
    if (sourcePicker) onText(sourcePicker.original);
    setSourcePicker(null);
    setDismissed(true);
  }, !!sourcePicker && !plus);
  const listId = useId();
  const submit = async () => {
    const field = input.current;
    if (await onSend() && phone && field?.matches(":focus") && (!field.value || field.value === text)) field.blur();
  };
  // Grow with the text up to MAX_LINES, then scroll (no resize handle).
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    el.style.height = "auto";
    if (el.scrollHeight <= 0) return;
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    const pad = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + pad, line * MAX_COMPOSER_LINES + el.offsetHeight - el.clientHeight + 2)}px`;
  }, [text]);
  const nodes = useSearchableNodes();
  const tags = useTagRows();
  const mention = useMemo(() => mentionQuery(text), [text]);
  const rows = useMemo((): Row[] => {
    if (phone || !mention || chips.length >= SCOPE_MAX) return [];
    // The first ROWS that fit, stopping there: a workspace can hold thousands of notes.
    const byId = nodeIndexOf(nodes);
    const out: Row[] = [];
    const offer = (row: Row) => {
      if (chips.some((c) => c.kind === row.kind && c.id === row.id)) return;
      if (!mention.query || containsTitle(mention.query, row.title)) out.push(row);
    };
    if (kind !== 'tag') for (const n of nodes) {
      if (out.length >= ROWS) return out;
      if (!listsAsNote(n) || n.id === nodeId) continue;
      const parent = n.parent_id ? byId.get(n.parent_id) : undefined;
      offer({ kind: "note", id: n.id, title: displayTitle(n.title), parent: parent && displayTitle(parent.title) });
    }
    if (kind !== 'note') for (const tag of tags ?? []) {
      if (out.length >= ROWS) return out;
      offer({ kind: "tag", id: tag.id, title: tag.name });
    }
    return out;
  }, [phone, mention, nodes, tags, chips, nodeId, kind]);

  const choose = (row: Row) => {
    if (!mention) return;
    onAdd({ kind: row.kind, id: row.id, title: row.title });
    onText(withoutMention(text, mention));
    setSourcePicker(null);
  };

  // A phone keyboard adds a space after a word: `/clear ` alone in the box is still the command.
  const spaced = /^\/([^\s/]+)\s+$/u.exec(text);
  const slash = !plus && !dismissed && (spaced ?? /(?:^|\s)\/([^\s/]*)$/u.exec(text));
  const base = slash ? text.slice(0, slash.index + slash[0].indexOf('/')) : text;
  const query = slash ? slash[1]!.toLowerCase() : '';
  const prefix = base && !/\s$/u.test(base) ? `${base} ` : base;
  const labelOf = (option: HandTarget) => [targetLine(option), option.runtime === 'api' && option.role.model_name].filter(Boolean).join(' · ');
  const commands = (plus || slash) && !disabled && !sending ? [
    ...(!preparing ? [
      { label: t('Attach image'), alias: 'image', icon: ImagePlus, file: picker },
      { label: t('Take a photo'), alias: 'camera photo', icon: Camera, file: camera },
    ] : []),
    ...(!readingFile && files.length < QUESTION_FILES_MAX ? [{ label: t('Attach file'), alias: 'file pdf', icon: Paperclip, file: filePicker }] : []),
    ...(chips.length < SCOPE_MAX && prefix.length < QUESTION_MAX ? (['note', 'tag'] as const).map(source => ({
      label: source === 'note' ? t('Note') : t('Tag'), alias: source, icon: source === 'note' ? FileText : Hash,
      run: () => {
        if (phone) { setSheet({ kind: source, rest: slash ? base : text }); return; }
        setSourcePicker({ kind: source, original: text, prefix }); onText(`${prefix}@`);
      },
    })) : []),
    ...targets.map(option => ({
      label: labelOf(option),
      alias: `model role ${t('Role and model')}`, icon: UserRound,
      current: target?.role.actor_id === option.role.actor_id && target.runtime === option.runtime,
      run: () => { if (slash) onText(base); onPick({ roleId: option.role.actor_id, runtime: option.runtime }); },
    })),
    ...(onClear ? [{ label: t('Clear this conversation'), alias: 'clear', icon: Eraser, run: () => { if (slash) onText(base); onClear(); } }] : []),
  ].filter(c => spaced && slash ? c.alias === query : !query || containsTitle(query, `${c.label} ${c.alias}`)) : [];
  const index = active >= 0 ? Math.min(active, commands.length - 1) : commands.findIndex(c => c.alias === query);
  const open = commands.length > 0;
  const listing = !open && rows.length > 0;
  const rowIndex = Math.max(0, Math.min(active, rows.length - 1));
  const rowsRef = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    rowsRef.current?.children[rowIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [rowIndex]);
  const close = () => { setPlus(false); setDismissed(true); setActive(-1); };
  const pop = useInlinePopover({ open, placement: 'top-start', onClose: close });
  useLayoutEffect(() => {
    if (index >= 0) pop.popup.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' });
  }, [index, pop.popup]);
  const run = (command: typeof commands[number]) => {
    close();
    input.current?.focus({ preventScroll: true });
    if ('file' in command && command.file) {
      pendingFile.current = slash ? { original: text, remaining: base } : undefined;
      command.file.current?.click();
    } else command.run?.();
  };

  return (
    <div className="note-ai-box" ref={pop.anchor}>
      {/* This note alone needs no row: the box already says "ask about this note". The row is for what was added to it. */}
      {chips.length > 0 && <ul className="note-ai-scope-list" aria-label={t("What the AI will read")}>
        <li><Chip tone="neutral" className="note-ai-scope-item" title={t("This note is always included")}>{displayTitle(noteTitle)}</Chip></li>
        {chips.map((chip) => (
          <li key={`${chip.kind}:${chip.id}`}>
            <Chip tone="info" className="note-ai-scope-item">
              <span>{chip.kind === "tag" ? `#${chip.title}` : chip.title}</span>
              <Pressable className="note-ai-scope-x" aria-label={t("Remove {name} from the AI's reach", { name: chip.title })} onClick={() => onRemove(chip)}>
                <X size={12} aria-hidden="true" />
              </Pressable>
            </Chip>
          </li>
        ))}
      </ul>}
      {(jpeg || preparing) && <div className="note-ai-picture">
        {jpeg && <Img src={`data:image/jpeg;base64,${jpeg}`} alt={t("Attached image")} />}
        <span role="status">{preparing ? t("Preparing image…") : t("Attached to this question only")}</span>
        <Button variant="icon" aria-label={t("Remove image")} disabled={sending} onClick={() => void onAttach(null)}><X size={16} aria-hidden="true" /></Button>
      </div>}
      {files.map((file) => <div key={file.id} className="note-ai-picture note-ai-file">
        <Paperclip size={16} aria-hidden="true" />
        <span><span className="note-ai-file-name">{file.name}</span>
          {[file.pdf && t("{n} pages", { n: file.pages.length }), t("Kept until you clear this conversation")].filter(Boolean).join(" · ")}</span>
        <Button variant="icon" aria-label={t("Remove {name}", { name: file.name })} disabled={sending} onClick={() => onRemoveFile(file.id)}><X size={16} aria-hidden="true" /></Button>
      </div>)}
      {readingFile && <div className="note-ai-picture"><span role="status">{t("Reading the file…")}</span></div>}
      <div className="note-ai-compose">
        <FileInput hidden ref={picker} accept="image/png,image/jpeg,image/webp" onChange={chosen} />
        <FileInput hidden ref={camera} accept="image/*" capture="environment" onChange={chosen} />
        <FileInput hidden ref={filePicker} onChange={chosen} />
        <Button variant="icon" className="note-ai-attach" aria-label={t('Sources and commands')} title={t('Sources and commands')} disabled={disabled || sending}
          aria-expanded={open} aria-haspopup="listbox" onMouseDown={keepFocus}
          onClick={() => { close(); if (!plus) setPlus(true); }}><Plus size={20} aria-hidden="true" /></Button>
        {open && <Popover popover={pop} role="group" label={t('Sources and commands')} className="note-ai-commands">
          <div role="listbox" id={listId} aria-label={t('Sources and commands')}>
            {commands.map((command, i) => <Pressable key={i} id={`${listId}-${i}`} role="option" aria-selected={i === index}
              className="note-ai-pick-row" onClick={() => run(command)}>
              <command.icon size={16} aria-hidden="true" /> <span className="note-ai-pick-title">{command.label}</span>
              {'current' in command && command.current && <Check size={16} aria-label={t('Who answers')} />}
            </Pressable>)}
          </div>
        </Popover>}
        <TextArea
          ref={input} className="note-ai-input" rows={1} value={text} maxLength={QUESTION_MAX} disabled={disabled}
          placeholder={[hint, target ? t("Ask {name}", { name: targetLine(target) }) : t("Ask the AI")].filter(Boolean).join(" · ")}
          aria-label={t("Ask the AI")} aria-expanded={open || rows.length > 0} aria-haspopup="listbox"
          aria-controls={open || listing ? listId : undefined}
          aria-activedescendant={index >= 0 ? `${listId}-${index}` : listing ? `${listId}-${rowIndex}` : undefined}
          onSelect={({ currentTarget: field }) => {
            if (slash && field.selectionStart !== field.value.length) close();
          }}
          onChange={(event) => {
            const field = event.target;
            setPlus(false); setActive(-1);
            setDismissed(field.selectionStart !== field.value.length || (event.nativeEvent as InputEvent).inputType === 'insertFromPaste');
            if (sourcePicker && (!mentionQuery(field.value) || !field.value.startsWith(`${sourcePicker.prefix}@`))) setSourcePicker(null);
            onText(field.value);
            // Only an `@` just typed opens the sheet: not a pasted one, and not one left over after deleting.
            const typed = mentionQuery(field.value);
            if (phone && typed?.query === '' && field.value.length > text.length && field.selectionStart === field.value.length
              && (event.nativeEvent as InputEvent).inputType !== 'insertFromPaste' && chips.length < SCOPE_MAX) {
              setSheet({ kind: 'any', rest: withoutMention(field.value, typed) });
            }
          }}
          onPaste={(event) => {
            const file = Array.from(event.clipboardData.files).find((f) => f.type.startsWith("image/") || f.type === "application/pdf");
            if (file && !sending && file.type.startsWith("image/")) { event.preventDefault(); void onAttach(file); }
            else if (file && !sending && !readingFile && files.length < QUESTION_FILES_MAX) { event.preventDefault(); void onAddFile(file); }
          }}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            // Tab takes a completion (a typed `/` or `@`), as in the note editor. Shift+Tab, a list with nothing typed or
            // highlighted (`+`) and no list leave Tab to move the focus.
            const takes = event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
            if (takes && open && (index >= 0 || slash)) { event.preventDefault(); run(commands[Math.max(index, 0)]!); return; }
            if (takes && !open && rows.length > 0) { event.preventDefault(); choose(rows[0]!); return; }
            if (open) {
              const next = stepActive(event.key, index, commands.length);
              if (next !== null) { event.preventDefault(); setActive(next); return; }
              if (event.key === 'Enter') {
                if (event.ctrlKey || event.metaKey || (!event.shiftKey && (index >= 0 || !phone))) event.preventDefault();
                if (index >= 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey) run(commands[index]!);
                else close();
                return;
              }
            }
            if (listing) {
              const next = stepActive(event.key, rowIndex, rows.length);
              if (next !== null) { event.preventDefault(); setActive(next); return; }
            }
            if (event.key !== "Enter") return;
            if (rows.length > 0 && !event.shiftKey) { event.preventDefault(); choose(rows[rowIndex]!); return; }
            const sends = event.metaKey || event.ctrlKey || (!phone && !event.shiftKey);
            if (!sends) return;
            event.preventDefault();
            if (canSend && !sending) void submit();
          }}
        />
        <Button variant="icon" className="note-ai-send" aria-label={t("Send question")} title={t("Send question")}
          disabled={open ? index < 0 : !canSend} aria-busy={sending || undefined} onMouseDown={phone ? keepFocus : undefined} onClick={() => { if (open) run(commands[index]!); else void submit(); }}>
          <ArrowUp size={20} aria-hidden="true" />
        </Button>
      </div>
      {listing && (
        <ul ref={rowsRef} id={listId} className="note-ai-pick" role="listbox" aria-label={t("Notes and tags to add")}>
          {rows.map((row, i) => (
            <li key={`${row.kind}:${row.id}`} id={`${listId}-${i}`} role="option" aria-selected={i === rowIndex}>
              <Pressable className="note-ai-pick-row" onClick={() => choose(row)}>
                <span className="note-ai-pick-kind">{row.kind === "tag" ? t("Tag") : t("Note")}</span>
                <span className="note-ai-pick-title">{row.title}</span>
                {row.parent && <span className="note-ai-pick-parent">{row.parent}</span>}
              </Pressable>
            </li>
          ))}
        </ul>
      )}
      {sheet && <ScopePickSheet kind={sheet.kind} nodeId={nodeId} chips={chips} onClose={() => setSheet(null)}
        onPick={(chip) => { onAdd(chip); onText(sheet.rest); setSheet(null); }} />}
    </div>
  );
}
