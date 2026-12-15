import { useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { ArrowUp, Camera, Check, FileText, Hash, ImagePlus, Plus, UserRound, X } from "lucide-react";
import { targetLine, type HandPick, type HandTarget } from "../../lib/handToAi";
import { stepActive } from "../../lib/listNav";
import { useAppSelector, selectSearchableNodes, useTagRows } from "../../lib/appStore";
import { useT } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import { containsTitle } from "../../lib/noteSearch";
import { listsAsNote } from "../../lib/nodeTags";
import { mentionQuery, QUESTION_MAX, withoutMention, SCOPE_MAX, type ScopeChip } from "../../lib/noteChat";
import { isImeComposing } from "../../lib/keys";
import { useIsMobile } from "../../hooks/useIsMobile";
import { Button, Chip, FileInput, Img, keepFocus, Popover, Pressable, TextArea, useInlinePopover } from "../ui";

// The question box of the AI conversation. The chips above it say what the AI will read: the open note
// (fixed) and each note or tag the person added (removable). Typing `@` offers notes and tags to add (ranked
// by title: lib/noteSearch containsTitle); choosing one makes a chip and removes the `@word`.
// The box is one line when empty, grows to about six lines and then scrolls; send is the arrow inside its
// right edge. Enter sends where there is a keyboard (Shift+Enter: a new line); on a phone Enter is a new
// line, and ⌘/Ctrl+Enter sends. An IME candidate's Enter never sends.

const MAX_COMPOSER_LINES = 6;

type Row = { kind: ScopeChip["kind"]; id: string; title: string };
const ROWS = 6;

export default function ScopeBox({ nodeId, noteTitle, chips, text, disabled, canSend, sending, onText, onAdd, onRemove, onSend, placeholder, jpeg, onAttach, preparing, targets, target, onPick }: {
  targets: HandTarget[]; target: HandTarget | null; onPick: (pick: HandPick) => void;
  jpeg?: string; onAttach: (file: File | null) => Promise<void>; preparing: boolean;
  placeholder?: string;
  nodeId: string; noteTitle: string; chips: readonly ScopeChip[]; text: string; disabled: boolean; canSend: boolean; sending: boolean;
  onText: (text: string) => void; onAdd: (chip: ScopeChip) => void; onRemove: (chip: ScopeChip) => void; onSend: () => Promise<boolean>;
}) {
  const t = useT();
  const phone = useIsMobile();
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = "";
    if (file) void onAttach(file);
  };
  const [plus, setPlus] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [kind, setKind] = useState<ScopeChip['kind'] | null>(null);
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
  const nodes = useAppSelector(selectSearchableNodes);
  const tags = useTagRows();
  const mention = useMemo(() => mentionQuery(text), [text]);
  const rows = useMemo((): Row[] => {
    if (!mention || chips.length >= SCOPE_MAX) return [];
    // The first ROWS that fit, stopping there: a workspace can hold thousands of notes.
    const out: Row[] = [];
    const offer = (row: Row) => {
      if (chips.some((c) => c.kind === row.kind && c.id === row.id)) return;
      if (!mention.query || containsTitle(mention.query, row.title)) out.push(row);
    };
    if (kind !== 'tag') for (const n of nodes) {
      if (out.length >= ROWS) return out;
      if (listsAsNote(n) && n.id !== nodeId) offer({ kind: "note", id: n.id, title: displayTitle(n.title) });
    }
    if (kind !== 'note') for (const tag of tags ?? []) {
      if (out.length >= ROWS) return out;
      offer({ kind: "tag", id: tag.id, title: tag.name });
    }
    return out;
  }, [mention, nodes, tags, chips, nodeId, kind]);

  const choose = (row: Row) => {
    if (!mention) return;
    onAdd({ kind: row.kind, id: row.id, title: row.title });
    onText(withoutMention(text, mention));
    setKind(null);
  };

  const slash = !dismissed && /(?:^|\s)\/([^\s/]*)$/u.exec(text);
  const base = slash ? text.slice(0, text.length - slash[1]!.length - 1) : text;
  const query = slash ? slash[1]!.toLowerCase() : '';
  const prefix = base && !/\s$/u.test(base) ? `${base} ` : base;
  const commands = (plus || slash) && !disabled && !sending ? [
    ...(!preparing ? [
      { label: t('Attach image'), alias: 'image', icon: ImagePlus, run: () => picker.current?.click() },
      { label: t('Take a photo'), alias: 'camera photo', icon: Camera, run: () => camera.current?.click() },
    ] : []),
    ...(chips.length < SCOPE_MAX && prefix.length < QUESTION_MAX ? (['note', 'tag'] as const).map(source => ({
      label: source === 'note' ? t('Note') : t('Tag'), alias: source, icon: source === 'note' ? FileText : Hash,
      run: () => { setKind(source); onText(`${prefix}@`); },
    })) : []),
    ...targets.map(option => ({
      label: [targetLine(option), option.runtime === 'api' && option.role.model_name].filter(Boolean).join(' · '),
      alias: `model role ${t('Role and model')}`, icon: UserRound,
      current: target?.role.actor_id === option.role.actor_id && target.runtime === option.runtime,
      run: () => onPick({ roleId: option.role.actor_id, runtime: option.runtime }),
    })),
  ].filter(c => `${c.label} ${c.alias}`.toLowerCase().includes(query)) : [];
  const index = Math.min(active, commands.length - 1);
  const close = () => { setPlus(false); setDismissed(true); setActive(0); };
  const pop = useInlinePopover({ open: commands.length > 0, placement: 'top-start', onClose: close });
  useLayoutEffect(() => {
    if (index >= 0) pop.popup.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' });
  }, [index, pop.popup]);
  const run = (command: typeof commands[number]) => {
    close();
    if (slash) onText(base);
    command.run();
    input.current?.focus({ preventScroll: true });
  };

  return (
    <div className="note-ai-box">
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
      <div className="note-ai-compose" ref={pop.anchor}>
        <FileInput hidden ref={picker} accept="image/png,image/jpeg,image/webp" onChange={chosen} />
        <FileInput hidden ref={camera} accept="image/*" capture="environment" onChange={chosen} />
        <Button variant="icon" className="note-ai-attach" aria-label={t('Sources and commands')} title={t('Sources and commands')} disabled={disabled || sending}
          aria-expanded={index >= 0} aria-haspopup="listbox" onMouseDown={keepFocus}
          onClick={() => { if (index >= 0) close(); else { setPlus(true); setActive(0); } }}><Plus size={20} aria-hidden="true" /></Button>
        {index >= 0 && <Popover popover={pop} role="group" label={t('Sources and commands')} className="note-ai-commands">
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
          placeholder={placeholder ?? t("Ask about this note (@ adds notes)")}
          aria-label={t("Ask the AI")} aria-expanded={index >= 0 || rows.length > 0} aria-haspopup="listbox"
          aria-controls={index >= 0 ? listId : undefined} aria-activedescendant={index >= 0 ? `${listId}-${index}` : undefined}
          onChange={(event) => {
            setPlus(false); setDismissed(false); setActive(0);
            if (!mentionQuery(event.target.value)) setKind(null);
            onText(event.target.value);
          }}
          onPaste={(event) => {
            const file = Array.from(event.clipboardData.files).find((f) => f.type.startsWith("image/"));
            if (file && !sending) { event.preventDefault(); void onAttach(file); }
          }}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if (index >= 0) {
              const next = stepActive(event.key, index, commands.length);
              if (next !== null) { event.preventDefault(); setActive(next); return; }
              if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); run(commands[index]!); return; }
            }
            if (event.key !== "Enter") return;
            if (rows.length > 0 && !event.shiftKey) { event.preventDefault(); choose(rows[0]!); return; }
            const sends = event.metaKey || event.ctrlKey || (!phone && !event.shiftKey);
            if (!sends) return;
            event.preventDefault();
            if (canSend && !sending) void submit();
          }}
        />
        <Button variant="icon" className="note-ai-send" aria-label={t("Send question")} title={t("Send question")}
          disabled={!canSend || !!slash && index >= 0} aria-busy={sending || undefined} onMouseDown={phone ? keepFocus : undefined} onClick={() => void submit()}>
          <ArrowUp size={20} aria-hidden="true" />
        </Button>
      </div>
      {index < 0 && rows.length > 0 && (
        <ul className="note-ai-pick" role="listbox" aria-label={t("Notes and tags to add")}>
          {rows.map((row) => (
            <li key={`${row.kind}:${row.id}`} role="option" aria-selected={false}>
              <Pressable className="note-ai-pick-row" onClick={() => choose(row)}>
                <span className="note-ai-pick-kind">{row.kind === "tag" ? t("Tag") : t("Note")}</span>
                <span className="note-ai-pick-title">{row.title}</span>
              </Pressable>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
