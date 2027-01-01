// A restore from a backup runs as a job (routes/backup.ts): POST …/apply
// checks the target, records a job and answers 202 at once; the restore
// itself (services/backupRestore.ts applyRestore, committing in batches) runs
// in this process and writes its progress to the job row, which the settings
// page polls (GET …/jobs/:id). A big restore takes minutes; a request that
// waited for it would hit the proxy's timeout while the restore went on.
//
// One job per upload, so a retry of apply (a lost 202, a double click) finds
// the job — running, done with its report, or failed — instead of an upload
// already discarded. The restore itself runs under its own operation key
// (spine/idempotency.ts), never the request's. A job
// that failed before anything committed may be started again from the same
// upload; one that committed (and was undone, or left for History) may not.
//
// One running restore per space (a partial unique index, migration 123): two
// restores into one empty space would otherwise both pass the empty check
// and both commit, and two merges would interleave their batches. The second
// is refused with 409 restore_running.
//
// A job runs only under the claim on its upload (db.ts tryHoldLock), taken
// before its row says "running" and kept until the run is over. So a running
// row whose claim can be taken has nothing running it (the process died, or the
// answer to recording it was lost): cutOff undoes what it had committed and then
// marks it failed ("interrupted"), so that running it again starts from the state
// before the first attempt. Until the undo is over the row stays "running", which
// keeps another restore out of its space (a merge would count the notes about to
// be undone as already there); an undo that loses the database leaves the row so,
// and the next ask goes on with it. That happens on boot (failInterruptedRestoreJobs)
// and when a restore of the same upload or space is asked for. Nobody else may
// mark a row running, or decide that one is not.

import { isUuid } from "@onden/markdown";
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { q, tryHoldLock, withBulkWrites } from "../db.js";
import { db } from "../dbKysely.js";
import { isTransientDbError } from "../dbErrors.js";
import { log } from "../logger.js";
import { nextTurn, startAfterRequest } from "../backgroundJobs.js";
import type { ActorCtx } from "../types.js";
import { AuthorityError, IdempotentReplay } from "../spine/mutate.js";
import { ScopeError } from "../spine/toolScope.js";
import { mediaFiles } from "./mediaFiles.js";
import {
  BackupFileError, BackupRestoreRefusal, BackupUploadNotFound, discardUpload, holdUpload, openBackupUpload, releaseUpload,
  sweepUploadsAtBoot, uploadAvailable, type BackupReader,
} from "./backupFile.js";
import { ZipReadError } from "./zip.js";
import { sweepBackupScratchAtBoot } from "./backupArchive.js";
import { applyRestore, checkRestoreTarget, RestoreAbandoned, undoInSteps, type RestoreProgress } from "./backupRestore.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import type { RestoreJob, RestoreMode, RestoreParentNote, RestoreReport } from "@onden/contract";

const COLUMNS = `id::text, upload_id::text, space_id::text, mode, status, phase, done, total, event_id::text,
  error, error_status, rolled_back, result, created_at::text, updated_at::text`;

type JobRow = Omit<RestoreJob, "retryable">;

async function withRetryable(actorId: string, row: JobRow): Promise<RestoreJob> {
  const retryable = startableAgain(row) && await uploadAvailable(actorId, row.upload_id);
  return { ...row, retryable };
}

async function jobByUpload(uploadId: string): Promise<(JobRow & { actor_id: string }) | null> {
  return (await q<JobRow & { actor_id: string }>(
    `SELECT ${COLUMNS}, actor_id::text FROM backup_restore_jobs WHERE upload_id = $1`, [uploadId])).rows[0] ?? null;
}

/** Job `jobId` of `actorId`; anyone else's reads as not found. */
export async function getRestoreJob(actorId: string, jobId: string): Promise<RestoreJob | null> {
  // A real uuid shape only: 36 dashes or hex in the wrong places would reach
  // the uuid column and fail as a 500 instead of reading as not found.
  if (!isUuid(jobId)) return null;
  const row = (await q<JobRow>(
    `SELECT ${COLUMNS} FROM backup_restore_jobs WHERE id = $1 AND actor_id = $2`, [jobId, actorId])).rows[0];
  return row ? withRetryable(actorId, row) : null;
}

/** A job that failed before anything committed may be started again from the same upload. */
const startableAgain = (job: JobRow) => job.status === "failed" && job.event_id === null && job.error !== "already_restored";

/** The right to run, or to cut off, the job of upload `uploadId`; null while someone has it. */
const claim = (uploadId: string) => tryHoldLock(`onden-restore:${uploadId}`);

/** How long an ask waits for a claim held with no job to answer with. */
const CLAIM_WAIT_MS = 5_000;

/** Only for the holder of the claim: the job of `uploadId`, if its row says running, was cut off. Marks it failed when
 *  nothing was committed; otherwise has the row say it is "undoing" (the counts of the run that was cut off mean nothing
 *  by then) and returns that undo, which the holder runs before giving the claim back and which marks it failed when it is
 *  over. */
async function cutOff(uploadId: string): Promise<(() => Promise<void>) | null> {
  const job = await db.selectFrom("backup_restore_jobs").select(["id", "workspace_id", "actor_id", "event_id"])
    .where("upload_id", "=", uploadId).where("status", "=", "running").executeTakeFirst();
  if (!job) return null;
  log.warn("backup", "restore job was interrupted", { job: job.id });
  if (job.event_id === null) {
    await recordInterrupted(job.id, false);
    return null;
  }
  await progress(job.id, { phase: "undoing", done: 0, total: 0, eventId: null });
  const committed = { ...job, event_id: String(job.event_id) };
  return () => rollBackInterrupted(committed);
}

async function recordInterrupted(jobId: string, rolledBack: boolean): Promise<void> {
  await db.updateTable("backup_restore_jobs")
    .set({ status: "failed", error: "interrupted", error_status: 500, rolled_back: rolledBack, updated_at: sql`now()` })
    .where("id", "=", jobId).where("status", "=", "running").execute();
}

/** cutOff for a job this caller does not hold: nothing while someone does. An undo goes on after the return. */
async function cutOffIfAbandoned(uploadId: string): Promise<void> {
  const release = await claim(uploadId);
  if (!release) return;
  let undo: (() => Promise<void>) | null = null;
  try {
    undo = await cutOff(uploadId);
  } finally {
    if (!undo) await release();
  }
  if (undo) startAfterRequest(() => undo().finally(release));
}

const isUniqueViolation = (error: unknown) => (error as { code?: string } | null)?.code === "23505";

/** Start restoring upload `uploadId` into `spaceId`, or find the job that
 *  already did. `started` is false for an existing job. Throws as the
 *  restore's checks do (403, 404 upload or space, 409 target_not_empty). */
export async function startRestoreJob(
  actor: ActorCtx, workspaceId: string, uploadId: string, spaceId: string, mode: RestoreMode, parentNote: RestoreParentNote | null,
): Promise<{ job: RestoreJob; started: boolean }> {
  const found = async (job: JobRow & { actor_id: string }) => {
    if (job.actor_id !== actor.id) throw new BackupUploadNotFound();
    return { job: await withRetryable(actor.id, job), started: false };
  };
  let release = await claim(uploadId);
  const deadline = Date.now() + CLAIM_WAIT_MS;
  while (!release) {
    const job = await jobByUpload(uploadId);
    if (job && !startableAgain(job)) return found(job);
    // Its holder is about to record it, or has just recorded that it failed.
    if (Date.now() > deadline) throw new BackupRestoreRefusal("restore_running", 409);
    await nextTurn();
    release = await claim(uploadId);
  }
  let handedOn = false;
  try {
    let existing = await jobByUpload(uploadId);
    if (existing && existing.actor_id !== actor.id) throw new BackupUploadNotFound();
    if (existing?.status === "running") {
      const undo = await cutOff(uploadId);
      existing = (await jobByUpload(uploadId))!;
      if (undo) {
        handedOn = true;
        startAfterRequest(() => undo().finally(release));
        return found(existing);
      }
    }
    const retry = existing !== null && startableAgain(existing);
    if (existing && !retry) return found(existing);

    let reader: BackupReader;
    try {
      reader = await openBackupUpload(actor.id, uploadId);
    } catch (error) {
      // The upload is gone; the job that used it still answers.
      if (existing && error instanceof BackupUploadNotFound) return found(existing);
      throw error;
    }
    let row: JobRow | undefined;
    try {
      const inSpace = await db.selectFrom("backup_restore_jobs").select("upload_id")
        .where("space_id", "=", spaceId).where("status", "=", "running").executeTakeFirst();
      if (inSpace) {
        // "merge" asks only who the caller is to this space. Then, before the other checks: what an interrupted job left
        // behind is undone even if they refuse this request.
        await checkRestoreTarget(actor, workspaceId, "merge", spaceId);
        await cutOffIfAbandoned(inSpace.upload_id);
      }
      await checkRestoreTarget(actor, workspaceId, mode, spaceId);
      if (parentNote && mode !== "merge") throw new BackupRestoreRefusal("bad_request", 400);
      row = retry
        ? (await q<JobRow>(
          `UPDATE backup_restore_jobs SET status = 'running', phase = 'queued', done = 0, total = 0, error = NULL, error_status = NULL,
                  space_id = $2, mode = $3, result = NULL, updated_at = now()
            WHERE upload_id = $1 AND status = 'failed' AND event_id IS NULL RETURNING ${COLUMNS}`, [uploadId, spaceId, mode])).rows[0]
        // No row: another restore runs into this space.
        : (await q<JobRow>(
          `INSERT INTO backup_restore_jobs (id, workspace_id, actor_id, upload_id, space_id, mode, status, phase)
           VALUES ($1, $2, $3, $4, $5, $6, 'running', 'queued') ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
          [randomUUID(), workspaceId, actor.id, uploadId, spaceId, mode])).rows[0];
    } catch (error) {
      reader.close();
      // The retry's UPDATE met the one-running-per-space index.
      if (isUniqueViolation(error)) throw new BackupRestoreRefusal("restore_running", 409);
      // The row may be recorded though its answer was lost: nothing will run it. (If this fails too, the next ask does it.)
      await cutOff(uploadId).catch((e) => log.error("backup", "failing an unstarted restore job failed", { err: e }));
      throw error;
    }
    if (!row) {
      reader.close();
      throw new BackupRestoreRefusal("restore_running", 409);
    }
    const job: RestoreJob = { ...row, retryable: false };
    holdUpload(uploadId);
    handedOn = true;
    // A restore makes every note of the backup, one transaction after another (db.ts withBulkWrites).
    startAfterRequest(() => withBulkWrites(() => runJob(job.id, actor, workspaceId, reader, uploadId, spaceId, mode, parentNote)).finally(release));
    return { job, started: true };
  } finally {
    if (!handedOn) await release();
  }
}

async function progress(jobId: string, p: RestoreProgress | (Omit<RestoreProgress, "phase"> & { phase: "undoing" })): Promise<void> {
  await q(
    `UPDATE backup_restore_jobs SET phase = $2, done = $3, total = $4, event_id = COALESCE($5::bigint, event_id), updated_at = now()
      WHERE id = $1 AND status = 'running'`,
    [jobId, p.phase, p.done, p.total, p.eventId],
  );
}

/** The code and HTTP status a failed job reports. */
function failure(error: unknown): { code: string; status: number } {
  // An attachment's stream that went bad after the upload was checked (the file on this disk changed): zip.ts's refusal.
  if (error instanceof ZipReadError && error.problem === "entry_damaged") return { code: "entry_damaged", status: 400 };
  if (error instanceof BackupRestoreRefusal || error instanceof BackupFileError) return { code: error.code, status: error.status };
  if (error instanceof BackupUploadNotFound) return { code: "upload_not_found", status: 404 };
  if (error instanceof AuthorityError || error instanceof ScopeError) return { code: "forbidden", status: 403 };
  // The key committed in another process: this backup was restored already.
  if (error instanceof IdempotentReplay) return { code: "already_restored", status: 409 };
  return { code: "restore_failed", status: 500 };
}

async function runJob(
  jobId: string, actor: ActorCtx, workspaceId: string, reader: BackupReader, uploadId: string, spaceId: string, mode: RestoreMode, parentNote: RestoreParentNote | null,
): Promise<void> {
  let committed = false;
  try {
    const report = await applyRestore(actor, workspaceId, reader, mode, spaceId, uploadId, async (p) => {
      if (p.eventId) committed = true;
      await progress(jobId, p);
    }, parentNote);
    committed = true;
    await q(
      `UPDATE backup_restore_jobs SET status = 'done', phase = 'done', done = total, event_id = $2::bigint, result = $3::jsonb, updated_at = now()
        WHERE id = $1`, [jobId, report.event_id, JSON.stringify(report)]);
  } catch (error) {
    const abandoned = error instanceof RestoreAbandoned ? error : null;
    if (abandoned) committed = true;
    const { code, status } = failure(abandoned ? abandoned.reason : error);
    if (status >= 500) log.error("backup", "restore job failed", { err: abandoned ?? error, job: jobId });
    await q(
      `UPDATE backup_restore_jobs SET status = 'failed', error = $2, error_status = $3, rolled_back = $4,
              event_id = COALESCE($5::bigint, event_id), updated_at = now()
        WHERE id = $1`,
      [jobId, abandoned ? "restore_failed" : code, abandoned ? 500 : status, abandoned?.rolledBack ?? false, abandoned?.eventId ?? null],
    ).catch((e) => log.error("backup", "recording a failed restore job failed", { err: e, job: jobId }));
  } finally {
    reader.close();
    releaseUpload(uploadId);
    // A restore that committed is done with its upload (a retry finds the
    // job); one that failed before any commit keeps it, to try again.
    if (committed) await discardUpload(uploadId).catch(() => undefined);
  }
}

/** Boot: cut off every "running" job that no process holds, drop old finished
 *  jobs, half-written uploads and the temporary files a media write left
 *  behind. The undo of what the cut-off restores had committed goes on in the
 *  background, one job at a time; each such job says "running" until its own is
 *  done. Call before serving. */
export async function failInterruptedRestoreJobs(): Promise<void> {
  const running = await db.selectFrom("backup_restore_jobs").select("upload_id").where("status", "=", "running").execute();
  const undos: Array<() => Promise<void>> = [];
  for (const { upload_id } of running) {
    const release = await claim(upload_id);
    if (!release) continue;
    const undo = await cutOff(upload_id);
    if (undo) undos.push(() => undo().finally(release));
    else await release();
  }
  await q(`DELETE FROM backup_restore_jobs WHERE status <> 'running' AND updated_at < now() - interval '30 days'`);
  await sweepUploadsAtBoot();
  await sweepBackupScratchAtBoot();
  await mediaFiles().sweepIncomplete();
  if (undos.length) void (async () => { for (const undo of undos) await undo(); })();
}

/** Undo the committed part of an interrupted restore, as a failed batch does, then record the job as failed. A database
 *  that cannot be reached leaves the job "running", for the next ask to go on from there. */
async function rollBackInterrupted(job: { id: string; workspace_id: string; actor_id: string; event_id: string }): Promise<void> {
  try {
    let rolledBack = false;
    try {
      const actor = await resolveCurrentActor({ id: job.actor_id, tokenScope: undefined }, job.workspace_id);
      rolledBack = await undoInSteps(actor, job.workspace_id, job.event_id);
    } catch (error) {
      if (isTransientDbError(error)) throw error;
      log.warn("backup", "undoing an interrupted restore failed", { err: error, job: job.id });
    }
    await recordInterrupted(job.id, rolledBack);
  } catch (error) {
    log.warn("backup", "undoing an interrupted restore stopped; it goes on when asked again", { err: error, job: job.id });
  }
}
