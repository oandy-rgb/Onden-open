import { createSaveDebounce } from "../persistScheduler";
import { classifyWriteFailure } from "./writeErrors";
import type { WriteResult } from "./writeQueue";

export type AutosaveStatus = "idle" | "unsaved" | "saving" | "accepted" | "queued" | "error";
type Save = (options: { keepalive: boolean }) => Promise<{ status: WriteResult<unknown>["status"] }>;
type Entry = {
  save: Save; wait: ReturnType<typeof createSaveDebounce>; failed?: boolean;
  /** Started (its timer fired or it was flushed) and not settled: either waiting its turn behind `after`, or in flight. */
  running?: Promise<void>;
  /** `save` has been called: this draft is in flight and can no longer be replaced. */
  invoked?: boolean;
  /** Call `save` now (page leave) instead of waiting for the turn; set while `running`. */
  invoke?: (keepalive: boolean) => void;
  /** The save of the same document still in flight when this draft was made: this one goes out after it (never two at once). */
  after?: Promise<void>;
  /** Dropped by `discard` while waiting its turn: it never calls `save`. */
  discarded?: boolean;
};

/** Per-document debounce (the shared one, with its longest wait), flush and explicit retry. Domain writers report
 * failures; this controller retains the latest failed draft until accepted.
 * Per key there is at most ONE draft that has not been sent, and the newest replaces it (also while it waits its turn
 * behind the save in flight), so an older draft that has not started never goes out after a newer one — a page leave
 * included. A draft is never replaced once it is in flight; the newer one goes out after it settles.
 * `amend` is the same for a draft that is a set of changes: they merge until sent, and each save takes all of them.
 * `statusOf` answers for one document; `notify` reports the status of all of them together. */
export function createAutosave(notify: (status: AutosaveStatus) => void) {
  const entries = new Map<string, Entry>();
  // A page that is only hidden sends the waiting draft beside the one in flight, so answers can come back out of
  // order: each call is numbered, and an answer to an older call never undoes what a newer one said.
  let calls = 0;
  const landed = new Map<string, { call: number; status: AutosaveStatus }>();
  /** Keys whose refusal no newer save has landed since (value: the refused call): shown as an error even after the
   *  refused draft was replaced by a newer one that has not landed yet. */
  const refused = new Map<string, number>();
  const running = new Map<Promise<void>, { key: string; entry: Entry }>();
  /** Keys being read again after the server refused the copy their drafts were made from (supersede). */
  const superseded = new Map<string, number>();
  /** `amend`'s changes not handed to a save yet, and how many of its saves have gone out, per key. */
  const unsent = new Map<string, object>();
  const sends = new Map<string, number>();
  let last: AutosaveStatus = "idle";
  const emit = () => notify(refused.size || [...entries.values()].some((entry) => entry.failed) ? "error"
    : running.size ? "saving" : entries.size ? "unsaved" : last);
  const inFlight = (key: string) => [...running.values()].filter((save) => save.key === key);

  function start(key: string, entry: Entry, keepalive: boolean): Promise<void> {
    if (entry.running) {
      // Waiting its turn and the page is leaving: it does not wait for the save in flight (the page may be gone before it settles).
      if (keepalive) entry.invoke?.(true);
      return entry.running;
    }
    entry.wait.cancel(); entry.failed = false;
    const turn = entry.after;
    entry.after = undefined;
    let invoke!: (keepalive: boolean) => void;
    let called = false; // this round only: `entry.invoked` is reset when the round settles, and a late turn must not start another
    let call = 0;
    const operation = new Promise<{ status: WriteResult<unknown>["status"] } | undefined>((resolve, reject) => {
      invoke = entry.invoke = (ka) => {
        if (called) return;
        called = true;
        entry.invoked = true;
        if (entry.discarded) { resolve(undefined); return; }
        call = ++calls;
        entry.save({ keepalive: ka }).then(resolve, reject);
      };
    });
    // Invoke synchronously when nothing is ahead of it: keepalive writers must record recovery before the first await,
    // while pagehide still has a live document.
    if (!turn || keepalive) invoke(keepalive);
    else void turn.then(() => invoke(false));
    const task = operation.then((result) => {
      if (entries.get(key) === entry) entries.delete(key);
      if (!result || call < (landed.get(key)?.call ?? 0)) return;
      landed.set(key, { call, status: result.status });
      last = result.status;
      if ((refused.get(key) ?? call) < call) refused.delete(key);
    }, () => {
      // Superseded while in flight: nothing of it is kept, so no flush sends it again.
      if (entry.discarded) { if (entries.get(key) === entry) entries.delete(key); return; }
      entry.failed = true;
      if (call > (landed.get(key)?.call ?? 0)) refused.set(key, Math.max(call, refused.get(key) ?? 0));
    }).finally(() => {
      running.delete(task); entry.running = undefined; entry.invoked = false; entry.invoke = undefined; emit();
    });
    entry.running = task; running.set(task, { key, entry }); emit();
    return task;
  }

  function schedule(key: string, save: Save, delay = 800) {
    if (superseded.has(key)) return;
    const entry = entries.get(key);
    if (entry && !entry.invoked) {
      // The one draft that has not gone out (still in its debounce, or due and waiting for the save in flight): the newest replaces it.
      entry.save = save; entry.failed = false; entry.discarded = false;
      if (!entry.running) entry.wait.run(() => { void start(key, entry, false); });
    } else {
      // Nothing waiting: a new draft, after the one in flight if there is one (never two at once).
      const fresh: Entry = { save, wait: createSaveDebounce(delay), after: entry?.running };
      entries.set(key, fresh);
      fresh.wait.run(() => { void start(key, fresh, false); });
    }
    emit();
  }

  async function flush(keepalive = false): Promise<boolean> {
    const tasks = [...entries].map(([key, entry]) => start(key, entry, keepalive));
    await Promise.all([...running.keys(), ...tasks]);
    return entries.size === 0 && refused.size === 0;
  }

  /** Is anything under `key` not settled: a draft waiting, in flight, or refused and kept? One document's
   *  question (a view's builder asks it of its own view), where the status above is everyone's. */
  function isOpen(key: string): boolean {
    return entries.has(key) || refused.has(key) || inFlight(key).length > 0;
  }

  /** `status` for one document: another one's failure or save says nothing about it. */
  function statusOf(key: string): AutosaveStatus {
    if (refused.has(key) || entries.get(key)?.failed) return "error";
    if (inFlight(key).length) return "saving";
    return entries.has(key) ? "unsaved" : landed.get(key)?.status ?? "idle";
  }

  /** Drop the draft waiting under `key` (failed or not yet sent) — after the
   *  server refused it as stale and the editor reloaded the current copy, so
   *  neither a retry nor a flush sends it again. One already in flight is
   *  left to finish. */
  function discard(key: string) {
    const entry = entries.get(key);
    if (!entry || entry.invoked) return;
    entry.wait.cancel();
    entry.discarded = true;
    if (!entry.running) entries.delete(key);
    refused.delete(key);
    emit();
  }

  /** The server refused a save of `key` as made from an old copy: everything made from that copy is dropped. Call it
   *  from the refused save, before it settles, with the read of the current copy. The draft waiting is never sent, a
   *  save in flight is not kept for a retry, and drafts scheduled until `reread` settles (made while the old copy was
   *  still shown, which the read replaces) are ignored. */
  function supersede(key: string, reread: Promise<unknown>) {
    superseded.set(key, (superseded.get(key) ?? 0) + 1);
    const waiting = entries.get(key);
    if (waiting) {
      waiting.wait.cancel();
      waiting.discarded = true;
      if (!waiting.running) entries.delete(key);
    }
    for (const { entry } of inFlight(key)) entry.discarded = true;
    refused.delete(key);
    unsent.delete(key);
    emit();
    void reread.finally(() => {
      const left = superseded.get(key)! - 1;
      if (left) superseded.set(key, left); else superseded.delete(key);
    }).catch(() => {});
  }

  /** `schedule` for a draft that is a set of changes: `change` merges an edit into those not sent yet, and the save
   *  sends all of them. A set the server refused is not sent again (the writer keeps it in recovery): the next save
   *  carries only what was changed since. One that could not be stored stays, under anything newer. */
  function amend<C extends object>(key: string, change: (waiting: C | undefined) => C, send: (changes: C) => ReturnType<Save>, delay?: number) {
    if (superseded.has(key)) return;
    unsent.set(key, change(unsent.get(key) as C | undefined));
    schedule(key, async () => {
      const batch = unsent.get(key) as C | undefined;
      if (!batch) throw new Error("refused: nothing to send again"); // a retry of a refused set stays an error
      unsent.delete(key);
      const call = (sends.get(key) ?? 0) + 1;
      sends.set(key, call);
      try { return await send(batch); }
      catch (error) {
        // Not when a later set already went out: sending this one again would undo it.
        if (classifyWriteFailure(error) !== "rejected" && sends.get(key) === call) unsent.set(key, { ...batch, ...unsent.get(key) });
        throw error;
      }
    }, delay);
  }

  return { schedule, amend, flush, discard, supersede, isOpen, statusOf };
}
