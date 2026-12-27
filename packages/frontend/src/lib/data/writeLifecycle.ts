import { t } from "../i18n";
import { saveLocalCopyNow } from "../localDb";
import { randomUUID } from "../uuid";
import { recordWrite, submitWrite, type WriteRequest, type WriteResult } from "./writeQueue";
import { classifyWriteFailure, isHandledNoteExists, reportWriteFailure } from "./writeErrors";
import { rememberUnconfirmedWrite, protectPendingWriteOnExit } from "./writeRecovery";
import type { ToastFn } from "./types";

type Context = { online: boolean; addToast: ToastFn; scheduleUserFolderSync?: () => void };
type Effects<T> = {
  /** Refresh the mirror from CURRENT domain state, never a captured whole row. */
  mirror?: () => Promise<unknown>;
  accepted?: (result: WriteResult<T>) => void | Promise<void>;
  rejected?: () => void | Promise<void>;
  /** Deletions keep the local cascade intact until submission is accepted. */
  destructive?: boolean;
  /** A deletion that takes what other resources hold (the notes under a note): their writes made before it, and not
   *  yet on the send lane, get there first; every write made meanwhile gets there after it. */
  takesWith?: readonly string[];
  /** Retain an unconfirmed intent for recovery, releasing its in-memory journal. */
  unconfirmed?: () => void;
};

const pending = new Map<string, Promise<unknown>>();
/** The writes not yet on the send lane (submitWrite, which sends in the order it is called): when each gets there,
 *  and its resource. */
const unsent = new Map<Promise<void>, string>();
/** A deletion still waiting for writes of what it takes: later writes go to the send lane after it. */
let ahead: Promise<void> | undefined;

/** The mirror's rows reach disk with the whole-copy save, 2 s after the last change, and a save made while a request
 *  was out holds its value. Refused, that value would be shown for good by a page reloaded before the next save (no
 *  sync brings the row again: the server never changed it). Not waited for: neither the report of the refusal nor the
 *  next write depends on it. */
async function saveRolledBackCopy(): Promise<void> {
  try { await saveLocalCopyNow(); }
  catch { /* a copy that cannot be saved says so itself (the snapshot-save notice) */ }
}

/** A write of this note is being made or is still in its lane, which includes the time before its queue row is durable
 *  (the queue itself says nothing about it yet). */
export const isWritingNode = (id: string): boolean => pending.has(`node:${id}`);

/** Internal domain infrastructure. UI code uses task/tag/canvas intent APIs.
 * One resource lane also covers local mirror updates and rollback, so domains
 * sharing a node cannot race SQLite snapshots before queue persistence.
 * An operation inside a lane must not wait for a deletion: a deletion may be waiting for that lane. */
export function inWriteOrder<T>(resource: string, operation: () => Promise<T>): Promise<T> {
  const previous = pending.get(resource);
  const result = previous ? previous.catch(() => {}).then(operation) : operation();
  pending.set(resource, result);
  void result.finally(() => { if (pending.get(resource) === result) pending.delete(resource); }).catch(() => {});
  return result;
}

export function makeWriteLifecycle(ctx: Context) {
  return function commit<T>(resource: string, request: WriteRequest, effects: Effects<T> = {}): Promise<WriteResult<T>> {
    const prepared = { ...request, idemKey: request.idemKey ?? randomUUID() };
    if (prepared.init?.keepalive) rememberUnconfirmedWrite(prepared);
    const releaseExitProtection = protectPendingWriteOnExit(prepared);
    // The queue row first, now, in the order writes are made; the local copy only after it is durable: a page killed
    // at any instant leaves no text in the local copy that the queue does not hold (writeQueue.recordWrite).
    const recorded = recordWrite(prepared);
    // The resource's own lane orders its writes; only the others need waiting for. With none, nothing is held up.
    const taken = effects.takesWith
      ? [...unsent].flatMap(([reached, held]) => held !== resource && effects.takesWith!.includes(held) ? [reached] : [])
      : [];
    const first = ahead ? [ahead, ...taken] : taken;
    let onSendLane!: () => void;
    const reached = new Promise<void>((resolve) => { onSendLane = resolve; });
    unsent.set(reached, resource);
    if (taken.length) ahead = reached;
    void reached.then(() => { unsent.delete(reached); if (ahead === reached) ahead = undefined; });
    return inWriteOrder(resource, async () => {
      let mirrorFailed = false;
      const mirror = async () => {
        try { await effects.mirror?.(); mirrorFailed = false; }
        catch { mirrorFailed = true; }
      };
      await recorded;
      if (!effects.destructive) await mirror();
      if (first.length) await Promise.all(first);
      let result: WriteResult<T>;
      try {
        const sending = submitWrite<T>({ ...prepared, online: ctx.online }, { recorded });
        onSendLane();
        result = await sending;
      } catch (error) {
        if (classifyWriteFailure(error) === "rejected") {
          try { await effects.rejected?.(); }
          catch { mirrorFailed = true; }
          if (!effects.destructive) await mirror();
        } else effects.unconfirmed?.();
        if (!isHandledNoteExists(prepared, error)) reportWriteFailure(error, ctx.addToast);
        if (mirrorFailed) ctx.addToast(t("The local copy could not be updated. Keep your changes and retry."), "error");
        if (!effects.destructive && classifyWriteFailure(error) === "rejected") void saveRolledBackCopy();
        throw error;
      }
      // After acknowledgement, reconciliation/cache errors cannot turn a
      // successful server write into a failed write or trigger rollback.
      releaseExitProtection();
      let reconcileFailed = false;
      try { await effects.accepted?.(result); }
      catch { reconcileFailed = true; }
      await mirror();
      if (mirrorFailed || reconcileFailed) ctx.addToast(t("The change is saved, but its local copy could not be updated."), "error");
      try { ctx.scheduleUserFolderSync?.(); }
      catch { ctx.addToast(t("The change is saved, but its local copy could not be updated."), "error"); }
      return result;
    }).finally(() => { onSendLane(); releaseExitProtection(); });
  };
}

/** Replace only fields which still match this operation's optimistic value. */
export function reconcileFields<T extends object>(current: T, expected: Partial<T>, replacement: Partial<T>): T {
  const next = { ...current };
  for (const key of Object.keys(replacement) as (keyof T)[]) {
    if (current[key] === expected[key]) next[key] = replacement[key] as T[keyof T];
  }
  return next;
}
