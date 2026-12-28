import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, Pencil } from "lucide-react";
import { embedEditable } from "@onden/markdown";
import { anchorSpansOf, anchorsVersion, watchAnchors } from "../lib/blockAnchorStore";
import { useDecisionsContext } from "../hooks/DecisionsContext";
import { useNode } from "../lib/appStore";
import { nodeNeedsBody } from "../lib/api";
import { useCardDraft, type SaveCardBody } from "../hooks/useCardDraft";
import { drafts, reads } from "../lib/data";
import { embedSource, type EmbedSource } from "../lib/embedSources";
import type { EditableEmbed } from "../lib/embedDom";
import { tn, useT } from "../lib/i18n";
import { copyText } from "../lib/clipboard";
import PanelHeader from "./PanelHeader";
import ShellDialog from "./ShellDialog";
import "./EmbedEditSheet.css";
import { Button, Pressable, TextArea } from "./ui";

type EmbedEditable = NonNullable<ReturnType<typeof embedEditable>>;
type Target = { blockId: string | null; heading: string | null };

/** What `target` of note `noteId` shows in `markdown`, as one editable text: a block is found by the note's anchors, which are read against that very text. */
const editableOf = (markdown: string, target: Target, noteId: string): EmbedEditable | null =>
  embedEditable(markdown, target, anchorSpansOf(noteId, markdown));

/** Where the caret at `at` of `before` goes in `after`: with its own line when `after` has that line once, else where
 *  it was between what both texts start and end with, else before the rest of its line, else where the change begins. */
function caretIn(before: string, after: string, at: number): number {
  const once = (words: string) => {
    const found = words ? after.indexOf(words) : -1;
    return found === after.lastIndexOf(words) ? found : -1;
  };
  const start = before.lastIndexOf("\n", at - 1) + 1;
  const newline = before.indexOf("\n", at);
  const end = newline < 0 ? before.length : newline;
  const line = once(before.slice(start, end));
  if (line >= 0) return line + at - start;
  const shorter = Math.min(before.length, after.length);
  let head = 0, tail = 0;
  while (head < shorter && before[head] === after[head]) head++;
  while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  if (at <= head) return at;
  if (at >= before.length - tail) return at + after.length - before.length;
  const rest = once(before.slice(at, end));
  return rest >= 0 ? rest : head;
}

/** The note's text as this device has it now: the open editor's draft, else the stored body (read again when the
 *  note's row holds none). Undefined while that is not known. */
function useNoteBody(nodeId: string): string | undefined {
  const draft = drafts.useSnapshot(nodeId)?.markdown;
  const row = useNode(nodeId);
  const [read, setRead] = useState<{ row: typeof row; text: string }>(); // of that row only: an older read is older text
  const slim = draft === undefined && !!row && nodeNeedsBody(row);
  useEffect(() => {
    if (!slim) return;
    let live = true;
    reads.notes.full(nodeId).then((full) => { if (live) setRead({ row, text: full.markdown ?? "" }); }, () => {}); // unread: the box keeps its text
    return () => { live = false; };
  }, [nodeId, row, slim]);
  return draft ?? (slim ? (read?.row === row ? read?.text : undefined) : row?.markdown);
}

type Props = {
  embed: EditableEmbed;
  /** The note the embed is written in: when it is also the source, the edit
   *  goes through that note's open draft instead of a second writer. */
  hostNodeId: string | null;
  /** May this person change the source note? Read-only otherwise. */
  canEdit: boolean;
  onOpenSource: (nodeId: string, title: string) => void;
  /** Show the `![[…]]` text of the embed that opened this sheet. Left out where
   *  the embed is not written in any note (the review screen): there is no
   *  syntax to show, so the button is not offered. */
  onRevealSyntax?: () => void;
  /** Put this child note's text back into the host note (「展開回內文」); only
   *  given for an embed of one of the host's own child notes. */
  onExpand?: { run: () => void; disabled?: string };
  onClose: () => void;
};

/** Edit what a block / section / note embed shows, in the note it comes from.
 *  The text is the embed's own range (@onden/markdown embedEditable); each save
 *  puts it back into the whole source note as one of that note's saves —
 *  merged onto its newer text from the version the sheet opened on, like a
 *  whiteboard card (drafts.saveBody). A phone shows it as a bottom sheet, a
 *  desktop as a side panel (EmbedEditSheet.css). */
export default function EmbedEditSheet({ embed, hostNodeId, canEdit, onOpenSource, onRevealSyntax, onExpand, onClose }: Props) {
  const t = useT();
  const [source, setSource] = useState<EmbedSource | null>(null);
  useEffect(() => {
    let live = true;
    void embedSource(embed.node).then((read) => { if (live) setSource(read); });
    return () => { live = false; };
    // The sheet edits the note it opened on; a sync that follows is not a reopen.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const target: Target = embed.kind === "block" ? { blockId: embed.blockId ?? null, heading: null } : { blockId: null, heading: embed.heading ?? null };

  // The text the sheet opened on, with the editor's unsaved draft of that note
  // (the host note embedding its own block) taking precedence.
  const opened = useMemo(() => {
    if (!source?.ok) return null;
    const whole = drafts.read(embed.node.id)?.markdown ?? source.markdown;
    return editableOf(whole, target, embed.node.id);
  }, [source, embed]); // eslint-disable-line react-hooks/exhaustive-deps

  const decisions = useDecisionsContext();

  const title = source?.ok ? embed.node.title || embed.label : "";
  const header = (
    <PanelHeader icon={<Pencil size={16} aria-hidden="true" />} title={title ? t("Edit: {title}", { title }) : t("Edit embed")} onClose={() => void close()}>
      {opened && (
        <Pressable type="button" className="embed-edit-open" title={t("Open the source note")} aria-label={t("Open the source note")}
          onClick={() => void leave(() => onOpenSource(embed.node.id, embed.node.title))}>
          <ArrowUpRight size={16} aria-hidden="true" />
        </Pressable>
      )}
    </PanelHeader>
  );

  // Close once the input is saved; a refused save keeps the sheet and the input.
  const body = useRef<{ flush: () => Promise<boolean> } | null>(null);
  async function close() {
    if (!body.current || await body.current.flush()) onClose();
  }
  async function leave(then: () => void) {
    if (body.current && !(await body.current.flush())) return;
    onClose();
    // After the dialog has given focus back to where it came from.
    setTimeout(then, 0);
  }

  return (
    <ShellDialog sheet label={title ? t("Edit: {title}", { title }) : t("Edit embed")} className="embed-edit-sheet" onClose={() => void close()}>
      {header}
      {source === null && <p className="embed-edit-note" role="status">{t("Loading…")}</p>}
      {source && !source.ok && (
        <p className="embed-edit-note" role="status">
          {source.reason === "forbidden" ? t("Content you cannot access") : source.reason === "notFound" ? t("Not found") : t("Cannot load this right now")}
        </p>
      )}
      {source?.ok && !opened && <p className="embed-edit-note" role="status">{t("This block was not found")}</p>}
      {opened && (
        <SheetEditor
          ref={body} nodeId={embed.node.id} hostNodeId={hostNodeId} opened={opened} canEdit={canEdit} onLeaveUnsaved={onClose}
          onDecide={() => void leave(() => { onOpenSource(embed.node.id, embed.node.title); decisions?.requestOpenAt(embed.node.id); })}
          onRevealSyntax={onRevealSyntax && (() => void leave(onRevealSyntax))}
          onExpand={onExpand && { ...onExpand, run: () => void leave(onExpand.run) }}
        />
      )}
    </ShellDialog>
  );
}

function SheetEditor({ ref, nodeId, hostNodeId, opened, canEdit, onRevealSyntax, onExpand, onLeaveUnsaved, onDecide }: {
  ref: React.Ref<{ flush: () => Promise<boolean> }>;
  nodeId: string; hostNodeId: string | null; opened: EmbedEditable; canEdit: boolean; onRevealSyntax?: () => void;
  onExpand?: Props["onExpand"];
  /** Close without the note having taken the input. */
  onLeaveUnsaved: () => void;
  /** Go to the source note, at what waits for a decision there. */
  onDecide: () => void;
}) {
  const t = useT();
  // The part each sent text left behind, keyed by that text: the hook names what
  // it sent from (`base`), a refused send hands that name back, and the next send
  // then builds on the same note text.
  const parts = useRef(new Map([[opened.text, opened]]));
  // What the box shows once nothing is unsent: the part as the note has it.
  const [shown, setShown] = useState(opened.text);
  const save: SaveCardBody = async (_id, text, { keepalive, base }) => {
    // An emptied part writes nothing, so the box goes back to what the note holds.
    if (!text.trim()) return;
    const before = parts.current.get(base) ?? opened;
    const after = before.apply(text);
    // Held before the send: typing on may send the next save before this one answers.
    parts.current.set(text, after);
    if (after.markdown !== before.markdown) {
      if (nodeId === hostNodeId) {
        // The open note's own draft: its autosave sends it (drafts.editText).
        let lost = false;
        const done = await drafts.editText(nodeId, (current) => {
          const found = before.foundIn(current)?.apply(text);
          lost = !found;
          if (!found) return current;
          parts.current.set(text, found);
          return found.markdown;
        });
        if (done !== "applied" || lost) throw new Error("embed edit not applied");
      } else {
        await drafts.saveBody(nodeId, after.markdown, before.markdown, { keepalive });
      }
    }
    setShown(text);
  };
  const draft = useCardDraft(nodeId, shown, save);
  const flushRef = useRef(draft.flush);
  flushRef.current = draft.flush;
  useImperativeHandle(ref, () => ({ flush: () => flushRef.current() }), []);

  // Like the note's editor, a box with nothing unsent follows the note when it is changed elsewhere, so what is typed
  // next builds on the words there now. With input unsent the box keeps it, and the save's base is the text it was
  // typed onto: the server merges, and asks about a line both changed. A part that is gone stays in the box.
  const noteBody = useNoteBody(nodeId);
  const anchors = useSyncExternalStore(watchAnchors, anchorsVersion, anchorsVersion);
  const [composing, setComposing] = useState(false);
  // A swapped text would leave the caret at the end: it is put back beside the words it was at.
  const field = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<[number, number, HTMLTextAreaElement["selectionDirection"]]>(null);
  useLayoutEffect(() => {
    if (caret.current) field.current?.setSelectionRange(...caret.current);
    caret.current = null;
  }, [shown]);
  useEffect(() => {
    const held = parts.current.get(shown);
    if (noteBody === undefined || draft.status !== "idle" || composing || !held || held.markdown === noteBody) return;
    const next = held.followIn(noteBody, anchorSpansOf(nodeId, noteBody));
    if (!next) return;
    // The same words (a typed trailing line is not stored): the box keeps what it shows.
    const text = next.text === held.text.replace(/\s+$/, "") ? shown : next.text;
    const box = field.current;
    if (box && text !== shown) caret.current = [caretIn(shown, text, box.selectionStart), caretIn(shown, text, box.selectionEnd), box.selectionDirection];
    parts.current.set(text, next);
    setShown(text);
  }, [noteBody, anchors, draft.status, composing, shown]); // eslint-disable-line react-hooks/exhaustive-deps

  // The box covers the source note's own line about what waits there, so it says it too.
  const waiting = useDecisionsContext()?.decisions.byNote.get(nodeId)?.bodyConflicts ?? 0;

  // Some refusals never pass (the part is gone, or cannot be told from a copy of it), and closing waits for a save:
  // this is the way out. The input is dropped only once the clipboard has all of it.
  const inBox = useRef(draft.content);
  inBox.current = draft.content;
  const leaveWithCopy = async () => {
    const copied = inBox.current;
    if (!await copyText(copied) || inBox.current !== copied) return;
    draft.discard();
    onLeaveUnsaved();
  };

  return (
    <>
      {!canEdit && <p className="embed-edit-note" role="status">{t("You can read this note but not change it, so this opens read-only.")}</p>}
      <TextArea
        ref={field} className="embed-edit-text" aria-label={t("Source text")} value={draft.content} readOnly={!canEdit} spellCheck={false}
        onChange={(e) => { if (canEdit) draft.edit(e.target.value); }} onBlur={() => void draft.flush()}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
      />
      {draft.status !== "idle" && (
        <div className="embed-edit-status" role="status">
          <span>{t(draft.status === "unsaved" ? "Unsaved card changes" : draft.status === "saving" ? "Saving card…" : "Card changes not saved")}</span>
          {draft.status === "rejected" && <>
            <Button type="button" onClick={() => void draft.retry()}>{t("Retry saving")}</Button>
            <Button type="button" onClick={() => void leaveWithCopy()}>{t("Copy my words and close")}</Button>
          </>}
        </div>
      )}
      {waiting > 0 && (
        <div className="embed-edit-status" role="status">
          <Button type="button" onClick={onDecide}>{tn("1 thing waits for your decision", "{n} things wait for your decision", waiting)}</Button>
        </div>
      )}
      {onRevealSyntax && <Pressable type="button" className="embed-edit-syntax" onClick={onRevealSyntax}>{t("Edit embed syntax")}</Pressable>}
      {onExpand && (
        <Pressable type="button" className="embed-edit-syntax" disabled={!!onExpand.disabled} title={onExpand.disabled} onClick={onExpand.run}>
          {t("Expand back into the text")}
        </Pressable>
      )}
    </>
  );
}
