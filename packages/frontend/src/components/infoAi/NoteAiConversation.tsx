import { Eraser } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { t as translate, useT } from "../../lib/i18n";
import { revealBlockInNote } from "../../lib/noteReveal";
import { scrollToSuggestionBar } from "../../lib/noteChatDom";
import { aiLabel } from "../../lib/actorLabel";
import { waysOf, wouldOnlyWait } from "../../lib/handToAi";
import { notAnsweringText } from "../../lib/aiRuntimeText";
import { confirmDialog } from "../ConfirmDialog";
import { openSettings, openSpacesAndMembers } from "../../lib/settingsRequest";
import type { ContentNode } from "../../lib/api";
import { Button } from "../ui";
import AnswerCard from "./AnswerCard";
import ScopeBox from "./ScopeBox";
import type { NoteAi } from "./useNoteAi";
import "./NoteAiConversation.css";

// The conversation about one note, in the info panel's 「AI」 tab and in the phone's bottom panel — the same
// component in both frames (InfoAiTab, PhoneAiPanel): who answers, the questions and answers (newest at the
// bottom), three starters while it is empty, what the AI will read, and the box to ask in. The frame owns the
// conversation (useNoteAi) and decides where it lives; this draws it and never learns which frame it is in.
// The conversation belongs to the note and stays on the server (services/panelChat.ts); `/clear` in the box starts it over.

/** Every way to start over goes through here: it asks first, and an empty conversation has nothing to ask about. */
async function clearAfterAsking(chat: NoteAi['chat']) {
  if (chat.turns.length === 0) return;
  const yes = await confirmDialog(translate("The questions, answers and attached files here are removed. The note is not changed."), { title: translate("Clear this conversation?"), confirmLabel: translate("Clear"), danger: true });
  if (yes) await chat.clear();
}

export function QuestionBox({ node, chat, hint }: { node: ContentNode; chat: NoteAi['chat']; hint?: string }) {
  const text = useSyncExternalStore(chat.draft.subscribe, chat.draft.read, chat.draft.read);
  if (chat.entry.blocked) return null;
  const target = chat.entry.target;
  return <>
    {target && wouldOnlyWait(target) && <p className="note-ai-quiet" role="status">{notAnsweringText()}</p>}
    <ScopeBox nodeId={node.id} noteTitle={node.title} chips={chat.chips} text={text} sending={chat.sending}
    targets={chat.roles.flatMap(role => role.reason === null ? waysOf(role).map(runtime => ({ role, runtime })) : [])}
    target={chat.entry.target} onPick={chat.setPick}
    jpeg={chat.image?.jpeg} onAttach={chat.attach} preparing={chat.preparing}
    files={chat.files} readingFile={chat.readingFile} onAddFile={chat.addFile} onRemoveFile={chat.removeFile}
    hint={hint} onClear={chat.busy ? undefined : () => void clearAfterAsking(chat)} disabled={!chat.entry.target} canSend={(!!text.trim() || !!chat.image || chat.files.length > 0) && !!chat.entry.target && !chat.busy}
    onText={chat.draft.write} onAdd={chat.addScope} onRemove={chat.removeScope} onSend={() => chat.send()} />
  </>;
}

export function NoteAiConversation({ node, ai, onSelectNode, onRevealNote, collapsed }: {
  collapsed?: boolean;
  node: ContentNode;
  ai: NoteAi;
  /** Open a note from a source link. */
  onSelectNode: (id: string) => void;
  /** The person's next step is in the note (an answer put in, edits to decide, a source in this note): a frame
   *  that covers the note steps aside. */
  onRevealNote?: () => void;
}) {
  const t = useT();
  const { chat, online, canEdit } = ai;
  const thread = useRef<HTMLDivElement>(null);
  const liveText = chat.live?.text.length ?? 0;
  const lastTurn = chat.turns[chat.turns.length - 1];
  const last = lastTurn?.session_id;
  const answered = lastTurn?.status === "completed";
  // Newest at the bottom: follow a question and the answer as it is written. A finished answer lands as a whole (or the
  // stream ends): show it from its first line, with its question, rather than from its last.
  useEffect(() => {
    const el = thread.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.turns.length, last, liveText, chat.live?.step]);
  useEffect(() => {
    const el = thread.current;
    const turn = el?.querySelector<HTMLElement>(".note-ai-turn:last-of-type");
    if (el && turn && answered) el.scrollTop = turn.offsetTop - el.offsetTop;
  }, [answered, last]);

  const openSource = (source: { node_id: string; block_id: string | null }) => {
    if (source.block_id) revealBlockInNote(source.node_id, source.block_id);
    if (source.node_id === node.id) onRevealNote?.();
    else onSelectNode(source.node_id);
  };
  const jumpToSuggestions = () => {
    onRevealNote?.();
    scrollToSuggestionBar();
  };
  const put = async (text: string) => { if (await chat.putIntoNote(text)) onRevealNote?.(); };

  const empty = chat.loaded && chat.turns.length === 0 && !chat.entry.blocked;
  const starters = [
    { label: t("Summarize this note"), question: t("Summarize this note.") },
    { label: t("Find related notes"), question: t("Which other notes relate to this one?") },
    { label: t("Suggest improvements"), question: t("Suggest improvements to this note.") },
  ];

  // The composer owns switching, including in the phone's single row.
  const headLine = chat.entry.target
    ? null
    : <span className="note-ai-line">{chat.options ? t("No AI can answer") : t("Looking for an AI…")}</span>;

  return (
    <section className="note-ai" aria-label={aiLabel()}>
      {headLine !== null && <header className="note-ai-head">
        {headLine}
        {/* No AI, so no box to type `/clear` in: an old conversation can still be cleared. */}
        {chat.options && chat.turns.length > 0 && !chat.busy && <Button variant="icon" aria-label={t("Clear this conversation")} title={t("Clear this conversation")}
          onClick={() => void clearAfterAsking(chat)}><Eraser size={16} aria-hidden="true" /></Button>}
      </header>}

      {chat.entry.blocked && (
        <div className="note-ai-blocked" role="note">
          <p>{chat.entry.blocked}</p>
          {online && chat.entry.fix && (
            <Button size="sm" variant="secondary"
              onClick={() => (chat.entry.fix === "spaces" ? openSpacesAndMembers(node.space_id ?? undefined) : openSettings("ai"))}>
              {t("Open AI settings")}
            </Button>
          )}
        </div>
      )}

      <div className="note-ai-thread" ref={thread} aria-live="polite">
        {empty && (
          <div className="note-ai-intro">
            <p className="note-ai-quiet">{t("Ask about this note. The AI changes nothing until you agree.")}</p>
            <ul className="note-ai-starters" aria-label={t("Ways to start")}>
              {starters.map((starter) => (
                <li key={starter.label}>
                  <Button size="sm" variant="secondary" disabled={!chat.entry.target || chat.busy} onClick={() => void chat.send(starter.question)}>{starter.label}</Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {chat.turns.map((turn) => (
          <AnswerCard key={turn.session_id} turn={turn} canEdit={canEdit} online={online}
            live={chat.live?.sessionId === turn.session_id ? chat.live : null}
            onOpenSource={openSource} onPut={(text) => void put(text)}
            onDecide={(decision) => void chat.decide(turn, decision)} onJumpToSuggestions={jumpToSuggestions}
            onStop={() => void chat.cancel(turn.session_id)} />
        ))}
      </div>

      {/* No AI can answer: the reason and the way to settings above say it all; a box to type in would only lead nowhere. */}
      {!collapsed && !chat.entry.blocked && <div className="note-ai-composer">
        <QuestionBox node={node} chat={chat} />
      </div>}
    </section>
  );
}
