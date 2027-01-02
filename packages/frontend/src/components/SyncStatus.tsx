import { useRef, useState, useSyncExternalStore } from "react";
import { useProtocolBlock } from "../lib/protocolGate";
import { addToast, useConnection, useNode } from "../lib/appStore";
import { displayTitle } from "../lib/noteLabel";
import { usePendingWrites, usePendingStuck, usePendingRetry, useIncomingProblem, moveStuckWritesToRecovery, dataSync, WriteActionError, writeErrors, recovery } from "../lib/data";
import type { SendFailureReason } from "../lib/data";
import { useLocalCopyUnavailable } from "../lib/localCopyStatus";
import { useLocalOnlyStatus } from "../lib/localOnlyStatus";
import { agoLabel } from "../lib/timeLabels";
import { useT , tn } from "../lib/i18n";
import { hostKind } from "../lib/hostCapabilities";
import { inDesktopShell } from "../lib/desktopBridge";
import { classNames } from "../lib/utils";
import "./SyncStatus.css";
import { Button, Pressable } from "./ui";

export type SyncAction = () => void | Promise<{ ok: boolean }>;

const STUCK_REASONS: Record<SendFailureReason, string> = {
  server: "The server keeps answering with an error.",
  connection: "The connection is too unstable to send it.",
  signin: "You're signed out, so it can't be sent. Sign in again.",
  unknown: "It has been failing for a while.",
};

/** Still inside the retries, before the queue counts as stuck: calm, but says what failed last. */
const RETRY_SENTENCES: Record<SendFailureReason, string | null> = {
  server: "Still trying — your changes are safe on this device. The server answered with an error.",
  connection: "Still trying — your changes are safe on this device. The connection dropped.",
  signin: null,
  unknown: null,
};

/** The other direction: the browser is online but the server's newest content is not arriving. */
const INCOMING_SENTENCES = {
  unreachable: "The server isn't responding, so changes from other devices haven't arrived. Yours are safe on this device.",
  refused: "The server couldn't send the latest changes. Yours are safe on this device.",
} as const;

/** What the save line says right now. `useSyncState` is the one place that
 * decides it: the avatar badge, Settings and the account panel only read it. */
type SyncState = {
  /** "ok" is not news: no badge. */
  kind: "ok" | "offline" | "pending" | "error";
  title: string;
  /** A second sentence that adds to the title (why, or what else waits). */
  detail: string | null;
  /** The head of a stuck queue: the note it is about and how long it has waited. */
  stuck: { noteId: string | null; ago: string } | null;
  /** Offer 「立即同步」. */
  canSend: boolean;
  /** Set on a page that keeps its notes on this device: the line opens this. */
  open: (() => void) | null;
};

function useSyncState(): SyncState {
  const t = useT();
  const pending = usePendingWrites();
  const connection = useConnection();
  const block = useProtocolBlock();
  const refused = useSyncExternalStore(recovery.subscribe, recovery.list, recovery.list).length;
  const stuck = usePendingStuck();
  const retry = usePendingRetry();
  const incoming = useIncomingProblem();
  const copyUnavailable = useLocalCopyUnavailable();
  const localOnly = useLocalOnlyStatus();
  // Notes kept only on this device: there is no server to sync with, so the line says where they are.
  if (localOnly) return { kind: localOnly.trouble ? "error" : "ok", title: localOnly.trouble ?? localOnly.label, detail: null, stuck: null, canSend: false, open: localOnly.open };
  const offline = connection === "offline";
  const condition = offline ? null : block ?? (connection === "update" ? "page_old" : null);
  const update = condition === "page_old" ? t("Reload to continue with the new version.") : condition ? t("The server needs an update") : null;
  const waiting = pending > 0 ? tn("1 change waiting to sync", "{n} changes waiting to sync", pending) : null;
  const state = (kind: SyncState["kind"], title: string, detail: string | null = null): SyncState => ({
    kind, title, detail, stuck: null, canSend: !offline && !condition && (pending > 0 || incoming !== null), open: null,
  });
  if (stuck) return {
    ...state("error", offline ? tn("Offline — 1 change can't be sent", "Offline — {n} changes can't be sent", stuck.count) : tn("1 change can't be sent", "{n} changes can't be sent", stuck.count), update ?? t(STUCK_REASONS[stuck.reason])),
    stuck: { noteId: stuck.noteId, ago: stuck.oldestAt === null ? "" : agoLabel(new Date(stuck.oldestAt).toISOString()) },
  };
  if (copyUnavailable) return state("error", offline ? t("Offline — this device's local copy cannot be saved") : t("This device's local copy cannot be saved"), waiting);
  // a page that only connects to its server says so (the other kind of device has its own line, browserApp/nodeLine.ts)
  if (offline && pending === 0 && hostKind() === "server" && !inDesktopShell()) return state("offline", t("Can't reach your server. This device only connects to it."), t("Offline — changes save locally"));
  if (offline) return state("offline", pending > 0 ? tn("Offline — 1 change will sync on reconnect", "Offline — {n} changes will sync on reconnect", pending) : t("Offline — changes save locally"));
  if (refused > 0) return state("error", t("Recovery inputs ({n})", { n: refused }), waiting);
  if (update) return state("pending", update, waiting);
  if (pending > 0 && retry?.reason === "signin") return state("error", tn("1 change can't sync until you sign in again", "{n} changes can't sync until you sign in again", pending), t("Your changes are safe on this device."));
  const trying = retry && RETRY_SENTENCES[retry.reason];
  if (waiting) return state("pending", waiting, trying ? t(trying) : null);
  if (incoming) return state("error", t(INCOMING_SENTENCES[incoming]));
  return state("ok", t("Connected"));
}

/** The save line in one sentence, for a place that only names it (a phone's 「更多」). */
export function useSyncSentence(): string {
  return useSyncState().title;
}

export type SyncTrouble = { kind: "offline" | "pending" | "error"; label: string };

/** What is wrong with saving right now, or null when nothing is. The avatar
 * shows a badge only for these; "connected" is not news. */
export function useSyncTrouble(): SyncTrouble | null {
  const { kind, title } = useSyncState();
  return kind === "ok" ? null : { kind, label: title };
}

/** The sync status block of the account panel (the avatar's dialog). */
export default function SyncStatus({ onSyncNow, onOpenNote, disabled = false }: {
  onSyncNow?: SyncAction; onOpenNote?: (noteId: string) => void; disabled?: boolean;
}) {
  const t = useT();
  const { kind, title, detail, stuck, canSend, open } = useSyncState();
  const oldestNote = useNode(stuck?.noteId);
  const busy = useRef(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true; setWorking(true); setError(null);
    try { await action(); }
    catch (cause) { writeErrors.report(cause, setError); }
    finally { busy.current = false; setWorking(false); }
  }
  const syncNow = () => run(async () => {
    const result = await onSyncNow!();
    if (result && !result.ok) throw new WriteActionError(t("Sync could not finish. Check your connection and try again."));
  });
  const moveToRecovery = () => run(async () => {
    const moved = await moveStuckWritesToRecovery();
    if (moved > 0) addToast(tn("Moved 1 change to recovery.", "Moved {n} changes to recovery.", moved), "info");
    // A sync drains unrelated writes and reads back the tasks just moved, even if another pass was in flight.
    if (moved && canSend) dataSync.syncForChange();
    else await dataSync.flushQueue();
  });
  const dot = <span className={classNames("status-dot", kind === "ok" ? "online" : kind)} />;
  const className = classNames("sync-status", kind === "ok" ? "online" : kind);
  if (open) return <Pressable type="button" className={classNames(className, "sync-status--btn")} onClick={open} title={title} aria-label={title}>
    {dot}<span className="sync-title">{title}</span>
  </Pressable>;
  return <div className={className}>
    {dot}
    <span className="sync-title">{title}</span>
    {canSend && <Button className="sync-now" onClick={() => void syncNow()} disabled={!onSyncNow || disabled}
      aria-disabled={working || undefined}>{working ? t("Syncing…") : t("Sync now")}</Button>}
    {(detail || stuck) && <div className="sync-trouble" role="status">
      {detail && <p>{detail}</p>}
      {stuck && (stuck.noteId ? <p className="sync-oldest">
        <span>{t("Oldest:")}</span>
        {onOpenNote ? <Pressable type="button" className="sync-note-link" onClick={() => onOpenNote(stuck.noteId!)}>{displayTitle(oldestNote?.title)}</Pressable>
          : <strong>{displayTitle(oldestNote?.title)}</strong>}
        {stuck.ago && <span>{t("· {ago}", { ago: stuck.ago })}</span>}
      </p> : stuck.ago && <p>{t("Oldest: {ago}", { ago: stuck.ago })}</p>)}
      {stuck && <Button className="sync-recover" onClick={() => void moveToRecovery()} disabled={working}>{t("Move to recovery")}</Button>}
    </div>}
    {error && <p className="sync-feedback" role="status">{error}</p>}
  </div>;
}
