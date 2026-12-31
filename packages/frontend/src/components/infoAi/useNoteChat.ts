import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { addToast } from "../../lib/appStore";
import { questionImage } from "./questionImage";
import { readQuestionFile, type QuestionFile } from "./questionFile";
import { getApiBase } from "../../lib/api";
import { drafts, onlineOperation, reads, uploadQuestionFile } from "../../lib/data";
import { QUESTION_FILES_MAX } from "@onden/markdown/contract";
import { t } from "../../lib/i18n";
import { randomUUID } from "../../lib/uuid";
import { pollWhileVisible } from "../../lib/noteChatDom";
import { insertIntoNoteEditor } from "../../lib/editorInsert";
import { announceSuggestionsChanged } from "../../lib/aiSuggestionsBus";
import { useSpaces } from "../../lib/spaces";
import { aiAnswerForNote } from "../../lib/aiAnswerForNote";
import { wouldOnlyWait, type HandOptions, type HandPick } from "../../lib/handToAi";
import { answererPref, isGone, pickIn, spaceKeyOf, wishFor, withPick } from "./answererPref";
import {
  addChip, additionAtEnd, chatEntry, chipsToScope, insertion, removeChip, turnIsOpen, withoutAddition,
  type ScopeChip,
} from "../../lib/noteChat";
import type { ChatTurn } from "@onden/contract";
import { noteChatDraft } from "./noteChatDraft";

const POLL_MS = 3_000;
/** How often to ask again whether something answers now. */
const ANSWERER_LOOK_MS = 30_000;

export type LiveAnswer = { sessionId: string; text: string; step: { what: "read" | "search" | "write"; title: string | null } | null };

/** The info panel's 「AI」 tab for the open note: who can answer, this person's conversation (kept on the
 *  server, so another device or the next visit sees it), the scope chips, and the one question in flight.
 *  Asking goes through the online write path with a request id that stays the same until the server took
 *  the question, so a lost reply never asks twice. Nothing says "answered" before the server did. */
export function useNoteChat({ nodeId, spaceId, online, canEdit, reasonText }: {
  nodeId: string; spaceId: string | null | undefined; online: boolean; canEdit: boolean; reasonText: (code: string | null) => string;
}) {
  const [options, setOptions] = useState<HandOptions | null>(null);
  const [optionsOf, setOptionsOf] = useState<string | null>(null); // the note `options` was read for
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [loaded, setLoaded] = useState(false);
  // Who answers: the person's choice in this note's space, kept for the account (answererPref), so another note,
  // a closed panel or a reload does not put the first AI back. Only a wish: the note's own list decides who can.
  const space = spaceKeyOf(spaceId);
  const { value: picks, settled: pickSettled } = answererPref.useValue();
  const pick = useMemo(() => pickIn(picks, space), [picks, space]);
  const setPick = useCallback((next: HandPick) => {
    answererPref.store.save(withPick(answererPref.store.get().value, space, next));
  }, [space]);
  const [chips, setChips] = useState<ScopeChip[]>([]);
  // Kept outside this hook (noteChatDraft): closing the panel that shows the box must not lose what is typed.
  const draft = useMemo(() => noteChatDraft(nodeId), [nodeId]);
  const sending = useSyncExternalStore(draft.subscribe, draft.sending, draft.sending);
  const ownSend = useRef(false);
  const [picture, setPicture] = useState<{ node: string; jpeg: string; key: string } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const imageRequest = useRef(0);
  const image = picture?.node === nodeId ? picture : null;
  const attach = async (file: File | null, command?: { original: string; remaining: string }) => {
    const request = ++imageRequest.current;
    if (!file) { setPicture(null); setPreparing(false); return; }
    setPreparing(true);
    try {
      const jpeg = await questionImage(file);
      if (request === imageRequest.current) {
        setPicture({ node: nodeId, jpeg, key: randomUUID() });
        if (command && draft.read() === command.original) draft.write(command.remaining);
      }
    } catch {
      if (request === imageRequest.current) addToast(t("Choose a PNG, JPEG or WebP image up to 20 MB."), "error");
    } finally { if (request === imageRequest.current) setPreparing(false); }
  };
  const [files, setFiles] = useState<QuestionFile[]>([]);
  const [readingFile, setReadingFile] = useState(false);
  const addFile = async (file: File, command?: { original: string; remaining: string }) => {
    const node = nodeId;
    setReadingFile(true);
    const read = await readQuestionFile(file).catch(() => null);
    if (nodeRef.current !== node) return;
    setReadingFile(false);
    if (!read) { addToast(t("Choose a PDF up to 15 MB or a text file up to 1 MB. A locked or damaged file can't be read."), "error"); return; }
    setFiles((all) => [...all, read].slice(-QUESTION_FILES_MAX));
    if (command && draft.read() === command.original) draft.write(command.remaining);
  };
  const removeFile = (id: string) => setFiles((all) => all.filter((f) => f.id !== id));
  const [live, setLive] = useState<LiveAnswer | null>(null);
  const nodeRef = useRef(nodeId);
  nodeRef.current = nodeId;
  // Who can answer depends on the spaces' AI switches and members. Every change to them (Settings here, another
  // device through the sync's membership epoch) reloads the spaces, so that reload is the signal to ask again.
  const { spaces } = useSpaces(online);
  const [rolesAsk, setRolesAsk] = useState(0);
  const stopRef = useRef<() => void>(() => {});
  const alive = useRef(true);

  const reloadThread = useCallback(async (): Promise<ChatTurn[]> => {
    const id = nodeRef.current;
    try {
      const body = await reads.panelChat.thread<{ turns: ChatTurn[] }>(id);
      const all = Array.isArray(body.turns) ? body.turns : [];
      if (nodeRef.current === id) { setTurns(all); setLoaded(true); }
      return all;
    } catch { return []; /* offline for a moment: what was shown stays */ }
  }, []);

  const follow = useCallback((sessionId: string, opts: { eager?: boolean } = { eager: true }) => {
    if (!alive.current) return; // the box was closed meanwhile: the next one follows it
    stopRef.current();
    // For API runs the server starts streaming immediately; for MCP runs the computer may still be
    // picking up the question (queued/delivered), so keep `live` null until the first real step/text
    // arrives and let the truthful waiting status remain visible until then.
    if (opts.eager !== false) setLive({ sessionId, text: "", step: null });
    const source = new EventSource(`${getApiBase()}/api/ai/selection-actions/${sessionId}/stream`, { withCredentials: true });
    let ended = false;
    const end = () => {
      ended = true;
      source.close();
      stopRef.current = () => {};
      setLive((current) => (current?.sessionId === sessionId ? null : current));
      void reloadThread().then((all) => {
        const turn = all.find((x) => x.session_id === sessionId);
        // The AI may have filed suggestions: the editor's bar reads them again.
        if (turn && turn.suggestions.pending > 0) announceSuggestionsChanged(nodeRef.current, false);
      });
    };
    source.onmessage = (message) => {
      let frame: { kind?: string; text?: string; what?: "read" | "search" | "write"; title?: string | null };
      try { frame = JSON.parse(message.data); } catch { return; }
      if (frame.kind === "text" && typeof frame.text === "string") {
        const delta = frame.text;
        setLive((current) => (current?.sessionId === sessionId
          ? { ...current, text: current.text + delta, step: null }
          : { sessionId, text: delta, step: null }));
      } else if (frame.kind === "restart") {
        setLive((current) => (current?.sessionId === sessionId ? { ...current, text: "" } : current));
      } else if (frame.kind === "step" && frame.what) {
        const step = { what: frame.what, title: frame.title ?? null };
        setLive((current) => (current?.sessionId === sessionId
          ? { ...current, step }
          : { sessionId, text: "", step }));
      } else if (frame.kind === "end") end();
    };
    // A dropped connection: the browser retries by itself; a closed one means the thread is the truth now.
    source.onerror = () => { if (!ended && source.readyState === EventSource.CLOSED) end(); };
    stopRef.current = () => source.close();
  }, [reloadThread]);

  const followOpen = useCallback((all: ChatTurn[]) => {
    const open = all.find(turnIsOpen);
    if (open) follow(open.session_id, { eager: open.runtime === "api" });
  }, [follow]);

  // A different note: nothing of the last one is kept.
  useEffect(() => {
    stopRef.current(); stopRef.current = () => {};
    setOptions(null); setOptionsOf(null); setTurns([]); setLoaded(false); setChips([]); setLive(null);
    imageRequest.current++; setPicture(null); setPreparing(false); setFiles([]); setReadingFile(false);
    if (!online) return;
    let cancelled = false;
    void reloadThread().then((all) => {
      // An answer still being written (this tab was closed, or another device asked): follow it.
      if (!cancelled) followOpen(all);
    });
    return () => { cancelled = true; };
  }, [nodeId, online, reloadThread, followOpen]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; stopRef.current(); };
  }, []);

  // A question sent from a box since closed: when it lands, this one shows it too.
  useEffect(() => {
    let was = draft.sending();
    return draft.subscribe(() => {
      const now = draft.sending();
      if (was && !now && !ownSend.current) void reloadThread().then(followOpen);
      was = now;
    });
  }, [draft, reloadThread, followOpen]);

  // Who can answer: asked for the note, and again whenever the spaces change, without closing the panel. The earlier
  // answer stays on screen until the new one arrives, so a refresh does not flash "looking for an AI".
  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    reads.panelChat.roles<{ roles: HandOptions["roles"] }>(nodeId)
      .then((body) => {
        if (cancelled) return;
        setOptions({ can_hand_off: true, roles: Array.isArray(body.roles) ? body.roles : [] });
        setOptionsOf(nodeId);
      })
      .catch(() => { /* a failed reload keeps the last answer; a new note already cleared it above */ });
    return () => { cancelled = true; };
  }, [nodeId, online, spaces, rolesAsk]);

  // A remembered AI the note's list no longer has at all is forgotten, not kept in the way of the default. Never from a
  // list that is empty or still loading, never for one that is only unable to answer now (isGone), and never before the
  // account's own saved choice has been read: an older copy on this device must not overwrite a newer one from another.
  // Forgetting is a write made without a click, so it also waits while the database waits for another device's notes.
  useEffect(() => {
    if (!options || optionsOf !== nodeId || !pickSettled || !isGone(options, pickIn(picks, space))) return;
    let cancelled = false;
    void reads.workspace.waitingForJoin().then((waits) => {
      const current = answererPref.store.get().value; // read again: the person may have chosen since
      if (!cancelled && !waits && isGone(options, pickIn(current, space))) answererPref.store.save(withPick(current, space, {}));
    });
    return () => { cancelled = true; };
  }, [options, optionsOf, nodeId, pickSettled, picks, space]);

  // Subscription / MCP answers do not stream: look at the thread again while one is open.
  const waiting = turns.some(turnIsOpen) && live === null;
  useEffect(() => {
    if (!waiting) return;
    return pollWhileVisible(() => { void reloadThread(); }, POLL_MS);
  }, [waiting, reloadThread]);

  const entry = useMemo(() => chatEntry({ online, options, pick: wishFor(options, pick), reasonText }), [online, options, pick, reasonText]);
  const busy = sending || preparing || readingFile || live !== null || turns.some(turnIsOpen);
  // An answering program may start while the panel is open: keep asking while a question would only wait.
  const onlyWaits = !!entry.target && wouldOnlyWait(entry.target);
  useEffect(() => {
    if (!onlyWaits) return;
    return pollWhileVisible(() => setRolesAsk((n) => n + 1), ANSWERER_LOOK_MS);
  }, [onlyWaits]);

  const addScope = useCallback((chip: ScopeChip) => setChips((all) => addChip(all, chip, nodeRef.current)), []);
  const removeScope = useCallback((chip: ScopeChip) => setChips((all) => removeChip(all, chip)), []);

  /** Ask the question in the box, or — a starter — this one, leaving what is typed in the box alone. */
  const send = useCallback(async (override?: string): Promise<boolean> => {
    const original = draft.read();
    const attachment = override === undefined ? image : null;
    const added = override === undefined ? files : [];
    const question = (override ?? original).trim() || (attachment ? t("Please explain this image.") : added.length > 0 ? t("Please explain this file.") : "");
    const target = entry.target;
    if (!question || !target || entry.blocked || busy || draft.sending()) return false;
    const id = nodeRef.current;
    ownSend.current = true;
    draft.setSending(true);
    try {
      // The server reads the saved note: the text on screen is saved first.
      if (!(await drafts.flush())) {
        addToast(t("The note couldn't be saved, so nothing was sent. Your text is kept."), "error");
        return false;
      }
      const scope = chipsToScope(chips);
      const key = JSON.stringify([id, question, scope, target.role.actor_id, target.runtime, attachment?.key, added.map((f) => f.id)]);
      if (draft.request?.key !== key) draft.request = { key, id: randomUUID() };
      const requestId = draft.request.id;
      const result = await onlineOperation(`panel-chat:${id}:${requestId}`, t("Asking the AI needs a connection."), async (submit) => {
        for (const file of added) await uploadQuestionFile(id, file);
        return submit<{ session_id: string }>("/api/ai/panel-chat",
          JSON.stringify({ agent_actor_id: target.role.actor_id, node_id: id, text: question, request_id: requestId, runtime: target.runtime, image_jpeg: attachment?.jpeg, file_ids: added.length > 0 ? added.map((f) => f.id) : undefined, ...scope }));
      });
      draft.request = null;
      if (nodeRef.current !== id) return true;
      if (override === undefined && draft.read() === original) draft.write("");
      if (attachment) setPicture((p) => p === attachment ? null : p);
      if (added.length > 0) setFiles((all) => all.filter((f) => !added.includes(f)));
      if ("deduped" in result) { await reloadThread(); return true; }
      await reloadThread();
      follow(result.session_id, { eager: target.runtime === "api" });
      return true;
    } catch {
      return false; // the online write path already told the person why; the question stays in the box
    } finally {
      draft.setSending(false);
      ownSend.current = false;
    }
  }, [draft, image, files, entry, busy, chips, reloadThread, follow]);

  const cancel = useCallback(async (sessionId: string) => {
    try {
      await onlineOperation(`panel-chat-cancel:${sessionId}`, t("Stopping needs a connection."),
        (submit) => submit(`/api/agent-sessions/${sessionId}/cancel`));
    } catch { return; /* told already; it keeps running */ }
    stopRef.current(); stopRef.current = () => {};
    setLive(null);
    await reloadThread();
  }, [reloadThread]);

  const clear = useCallback(async (): Promise<boolean> => {
    const id = nodeRef.current;
    try {
      await onlineOperation(`panel-chat-clear:${id}`, t("Clearing the conversation needs a connection."),
        (submit) => submit(`/api/ai/panel-chat/${encodeURIComponent(id)}`, undefined, "DELETE"));
    } catch { return false; }
    setTurns([]);
    return true;
  }, []);

  /** Accept or turn down every place this answer proposed (one request per suggestion; the editor reads them again). */
  const decide = useCallback(async (turn: ChatTurn, decision: "accept" | "reject"): Promise<boolean> => {
    const id = nodeRef.current;
    if (decision === "accept" && !(await drafts.flush())) {
      addToast(t("The note couldn't be saved, so nothing was accepted. Your text is kept."), "error");
      return false;
    }
    const bySuggestion = new Map<string, string[]>();
    for (const p of turn.pending) bySuggestion.set(p.suggestion_id, [...(bySuggestion.get(p.suggestion_id) ?? []), p.item_id]);
    let noteChanged = false;
    try {
      for (const [suggestionId, itemIds] of bySuggestion) {
        const result = await onlineOperation(`ai-suggestion:${id}:${suggestionId}`, t("Accepting or rejecting needs a connection."),
          (submit) => submit<{ accepted?: string[] }>(`/api/ai-suggestions/${suggestionId}/${decision}`, JSON.stringify({ item_ids: itemIds })));
        if (decision === "accept" && (!("deduped" in result) ? (result.accepted?.length ?? 0) > 0 : true)) noteChanged = true;
      }
    } catch { /* told already; the places stay, so the person can try again */ }
    announceSuggestionsChanged(id, noteChanged);
    await reloadThread();
    return true;
  }, [reloadThread]);

  const lastInsert = useRef<{ nodeId: string; added: string } | null>(null);
  /** Take the answer back out, only while it is still there exactly as it was put in. */
  const undoInsert = useCallback(async (): Promise<boolean> => {
    const last = lastInsert.current;
    if (!last) return false;
    let removed = false;
    const result = await drafts.editText(last.nodeId, (body) => {
      const next = withoutAddition(body, last.added);
      removed = next !== null;
      return next ?? body;
    });
    if (result !== "applied" || !removed) {
      addToast(t("The answer has been changed since, so it was left in. Use the note's versions to go back."), "info");
      return false;
    }
    lastInsert.current = null;
    return true;
  }, []);

  /** 「放進筆記」: the person's own edit, written like typing (at the caret of the open editor, else at the end). */
  const putIntoNote = useCallback(async (answer: string): Promise<boolean> => {
    const id = nodeRef.current;
    // The `$$` fences of a formula are put on lines of their own first (or the text is left as the AI wrote it: aiAnswerForNote).
    const text = aiAnswerForNote(answer.trim());
    if (!text || !canEdit) return false;
    let added = insertion(text);
    let done = insertIntoNoteEditor(id, added, { endIfNoCaret: true });
    if (!done) {
      done = (await drafts.editText(id, (body) => { added = additionAtEnd(body, text); return body + added; })) === "applied";
    }
    if (!done) { addToast(t("Open the note in the editor to put the answer in."), "info"); return false; }
    lastInsert.current = { nodeId: id, added };
    addToast(t("Put into the note."), "success", { label: t("Undo"), onClick: () => { void undoInsert(); } });
    return true;
  }, [canEdit, undoInsert]);

  return {
    entry, options, pick, setPick, roles: options?.roles ?? [], turns, loaded, live, busy, sending,
    chips, addScope, removeScope, draft, image, preparing, attach, files, readingFile, addFile, removeFile, send, cancel, clear, decide, putIntoNote, undoInsert, reloadThread,
  };
}
