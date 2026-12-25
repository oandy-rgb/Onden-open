// A restore in the browser version is "done" only once the browser stored the copy that holds it (issue #2028).
//
// The restore runs as a job (services/backupRestoreJobs.ts): POST …/apply answers "started" (202) at once and the job goes on
// by itself. The worker holds its queue until the job ends, then saves the copy (afterRestore below); the page follows the job
// by polling GET /api/backup/restore/jobs/:job, and that poll waits behind the save. The job's row says "done" as soon as the
// restore committed in memory. If the browser then failed to store the copy (full or blocked: the save loop says `failed`, the
// same judgement as taking a file from another device, saveLoop.ts memoryIsStored), a reload starts from the stored copy, which
// does not have the restore: the poll's answer for that job says `restore_not_kept` instead of "done", until a later save does
// store a copy.
//
// A store of kind "none" is not a failed save: a temporary session (worker.ts) or a browser with no usable storage never keeps a
// copy, by design and before any restore, and the app already says so; a restore there is "done" as everything else there is.
//
// The answer is changed here and not written to the job's row: the row is in the same memory copy that was not stored, and the
// job did restore; only the browser's storage failed.
import type { BridgeSaveState } from "@onden/markdown";
import { memoryIsStored, type SaveLoop } from "./saveLoop.js";

const RESTORE_APPLY = /^\/api\/backup\/restore\/[^/]+\/apply$/;
const RESTORE_JOB_POLL = /^\/api\/backup\/restore\/jobs\/([^/]+)$/;

/** Whether this request starts a restore. */
export const isRestoreApply = (method: string, path: string): boolean => method.toUpperCase() === "POST" && RESTORE_APPLY.test(path);

export type RelayedAnswer = {
  status: number;
  headers: [string, string][];
  body: ArrayBuffer;
  /** The job a "restore started" answer names: pass it to afterRestore once the page has the answer. */
  restoreJob?: string;
};

export type RestoreRelay = {
  /** The answer the page hears for a request the backend answered with `response` (not a stream). Reads the body. */
  relay(method: string, path: string, response: Response): Promise<RelayedAnswer>;
  /** Still in the queue, after the page heard "started": wait for the job, save the copy, and remember whether it was stored. */
  afterRestore(jobId: string): Promise<void>;
};

/** A save that ended without the copy in the browser's storage — not a store that never keeps one (see the header). */
const saveFailed = (state: BridgeSaveState): boolean => state.store !== "none" && !memoryIsStored(state);

export function createRestoreRelay(deps: {
  saveLoop: Pick<SaveLoop, "state" | "afterJob" | "flushInJob">;
  waitForRestore: (jobId: string) => Promise<void>;
  /** Start the work the answered request left (hostQueue.ts), the restore's job among it. */
  startHeld?: () => void;
  /** A "started" answer that named no job (its end is then not waited for). */
  onNoJob?: () => void;
}): RestoreRelay {
  const notKept = new Set<string>();

  const jobOf = (body: ArrayBuffer): string | undefined => {
    try {
      return (JSON.parse(new TextDecoder().decode(body)) as { job?: { id?: string } }).job?.id;
    } catch {
      return undefined;
    }
  };

  function pollAnswer(jobId: string, status: number, body: ArrayBuffer): ArrayBuffer {
    if (!notKept.has(jobId)) return body;
    // A later save stored everything up to now, the restore included.
    if (!saveFailed(deps.saveLoop.state())) { notKept.delete(jobId); return body; }
    let parsed: { job?: Record<string, unknown> };
    try { parsed = JSON.parse(new TextDecoder().decode(body)) as typeof parsed; } catch { return body; }
    if (status !== 200 || parsed.job?.status !== "done") return body;
    const job = { ...parsed.job, status: "failed", phase: "done", error: "restore_not_kept", error_status: 507, rolled_back: false, result: null, retryable: false };
    return new TextEncoder().encode(JSON.stringify({ ...parsed, job })).buffer as ArrayBuffer;
  }

  return {
    async relay(method, path, response) {
      const verb = method.toUpperCase();
      const headers = [...response.headers.entries()];
      const body = await response.arrayBuffer();
      const polled = verb === "GET" ? RESTORE_JOB_POLL.exec(path)?.[1] : undefined;
      if (polled) {
        // A rewritten answer's length is not the backend's any more.
        return { status: response.status, headers: headers.filter(([name]) => name.toLowerCase() !== "content-length"), body: pollAnswer(decodeURIComponent(polled), response.status, body) };
      }
      // Read before the answer's bytes are handed to the page: a transferred buffer is empty here afterwards (2026-11-02).
      if (response.status === 202 && isRestoreApply(method, path)) {
        const restoreJob = jobOf(body);
        if (!restoreJob) deps.onNoJob?.();
        return { status: response.status, headers, body, ...(restoreJob ? { restoreJob } : {}) };
      }
      return { status: response.status, headers, body };
    },
    async afterRestore(jobId) {
      deps.startHeld?.();
      await deps.waitForRestore(jobId);
      await deps.saveLoop.afterJob();
      // The restore's steps are not in the journal: until a copy holds the result, closing the page right now would lose it.
      await deps.saveLoop.flushInJob();
      if (saveFailed(deps.saveLoop.state())) notKept.add(jobId);
      else notKept.delete(jobId);
    },
  };
}
