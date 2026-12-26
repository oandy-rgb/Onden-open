// A restore in the browser version is "done" only once the browser stored the copy that holds it (issue #2028).
//
// The restore runs as a job (services/backupRestoreJobs.ts): POST …/apply answers "started" (202) at once and the job goes on
// by itself. The worker holds its queue until the job ends, then saves the copy (afterRestore below); the page follows the job
// by polling GET /api/backup/restore/jobs/:job, and that poll waits behind the save. The job's row says "done" as soon as the
// restore committed in memory. If the browser then did not store the copy, a reload starts from the stored copy, which does not
// have the restore: the poll's answer for that job says `restore_not_kept` instead of "done", until a later save does store a
// copy. Whether it counts as stored is the rule a file from another device follows (saveLoop.ts mayBeSaidDone). The same answer
// replaces "failed" when a restore stopped part way and left changes behind: they are no more stored than a finished one.
//
// Saving goes on after that answer (unlike a device file that was not kept, worker.ts joinFile, after which no screen lets the
// person go on working): stopping it here would drop whatever they type next. So once there is room a later save may store the
// restored notes, and the page's words for `restore_not_kept` promise neither outcome of a reload: "not saved yet", and restore
// again, which never overwrites a note. Until then an edit to a restored note can be lost (replayed onto a copy without
// that note), and the sentence says so.
//
// The answer is changed here and not written to the job's row: the row is in the same memory copy that was not stored, and the
// job did run; only the browser's storage failed.
import type { BridgeSaveState } from "@onden/markdown";
import { mayBeSaidDone, type SaveLoop } from "./saveLoop.js";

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
  /** Still in the queue, after the page heard "started": run the job to its end, save the copy, and remember whether it was stored. */
  afterRestore(jobId: string): Promise<void>;
};

export function createRestoreRelay(deps: {
  saveLoop: Pick<SaveLoop, "state" | "afterJob" | "flushInJob">;
  /** `?temp=1`: nothing of this session is meant to be kept. */
  temporary: boolean;
  /** Run the work the answered request left (hostQueue.ts), the restore's job among it; resolves when it has ended. */
  startHeld: () => Promise<void>;
  /** A "started" answer that named no job (the page is then not told whether it was stored). */
  onNoJob?: () => void;
}): RestoreRelay {
  const notKept = new Set<string>();
  const stored = () => mayBeSaidDone(deps.saveLoop.state(), deps.temporary);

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
    if (stored()) { notKept.delete(jobId); return body; }
    let parsed: { job?: Record<string, unknown> };
    try { parsed = JSON.parse(new TextDecoder().decode(body)) as typeof parsed; } catch { return body; }
    // "done", or failed with changes left behind (an event, not taken back)
    const left = parsed.job?.status === "done" || (parsed.job?.status === "failed" && parsed.job.event_id != null && !parsed.job.rolled_back);
    if (status !== 200 || !left) return body;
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
      await deps.startHeld();
      await deps.saveLoop.afterJob();
      // The restore's steps are not in the journal: until a copy holds the result, closing the page right now would lose it.
      await deps.saveLoop.flushInJob();
      if (stored()) notKept.delete(jobId);
      else notKept.add(jobId);
    },
  };
}
