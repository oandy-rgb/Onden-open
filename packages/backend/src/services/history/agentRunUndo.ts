// Undo and redo of one agent run (History → "復原這次修改").
//
// For each chosen note, with  end = the body after the run's last write,
// without = end with the run's own changes taken out, now = the body today:
//
//   undo   three-way merge, base = end, theirs = without, ours = now:
//          what the agent changed goes back, what a person wrote since stays.
//   redo   base = the body the undo saved, theirs = the body it replaced, ours = now: what the undo took out goes back, and nothing
//          else (a paragraph the person deleted before or after the undo stays deleted, text still in the note is not put in again).
//          "The body it replaced" is the undo save's own fact, rebuilt from its inverse patch: while two devices' writes are joined the
//          note shows a text no save holds, and the body of the event before the undo is only one of them (the other device's words
//          would go). Not rebuilt: the note is skipped.
//
// `without` is not the body before the run's first write: someone else may have written between two of its writes. Each unbroken
// stretch of the run's writes is taken out on its own, newest first. Where the run and someone else changed the same lines, theirs
// stay and the note is reported (`kept`).
//
// Each of those merges takes the paragraph as the conflict unit (services/noteMerge/undo.ts): a paragraph the person left alone goes
// back, one the run added goes, and only one both changed can conflict. Lines both changed keep `now` in the note and the other side goes
// to the inbox as BODY_CONFLICT (updateNode keepOnConflict: "current"), so nothing a person wrote is overwritten. The merge runs inside updateNode,
// under the workspace event lock and the current write policy; one note's
// refusal leaves the others alone, and any other failure leaves all of them as
// they were. Each save is a normal NODE_UPDATED whose
// tx_meta names the run (undoes_agent_run + agent_run_action), which is also
// how a run knows it is undone. An undo that would take nothing out, every paragraph of the run being mixed with
// what a person wrote, saves nothing and is no undo (`mixed`): there is nothing for a redo to put back.
//
// Only the body goes back. A note the run created has no earlier body and is
// skipped; a title the agent changed stays.

import { sql } from "kysely";
import { db } from "../../dbKysely.js";
import { loadSession, sessionIsOpen } from "../agentSessionStore.js";
import { AuthorityError } from "../../spine/authority.js";
import { withEventTransaction } from "../../spine/eventTransaction.js";
import { ScopeError } from "../../spine/toolScope.js";
import { NodeUpdateError, updateNode } from "../nodeUpdate.js";
import type { ActorCtx } from "../../types.js";
import { bodyHashesBefore, findAgentRun, type AgentRun } from "./agentRuns.js";
import { mergeSavedText } from "../noteMerge/index.js";
import { bodiesByHash } from "./bodyEvents.js";
import { StatusError } from "../../statusError.js";
import { NO_INVERSE_PATCH, rebuildPreEventBody } from "../eventLog/index.js";

export class AgentRunError extends StatusError {
  constructor(message: string, status: 404 | 409) {
    super(status, message);
    this.name = "AgentRunError";
  }
}

export type RunRevertResult = {
  /** Notes now in the state the action asked for (including already there). */
  undone: string[];
  /** Notes whose overlapping lines went to the inbox. Also in `undone`. */
  conflicts: string[];
  /** Notes where lines someone changed between two of the run's writes stay as they left them. Also in `undone`. */
  kept: string[];
  /** Notes left untouched: not in the run, nothing to go back to, no write permission. */
  skipped: string[];
  /** Notes left untouched because each paragraph the run changed was changed again by someone: nothing could go back alone. Not in `undone`. */
  mixed: string[];
};

/** A marker only counts while the run has not written the note again: a later
 *  write of the same run (a session still going) puts the agent's text back. */
function markerStillHolds(marker: Marker | undefined, note: { lastEventId: string }): Marker | undefined {
  return marker && BigInt(marker.eventId) > BigInt(note.lastEventId) ? marker : undefined;
}

/** `bodyHash`: the body the undo or redo saved; `inversePatch`: its way back to the text it replaced. */
type Marker = { action: "undo" | "redo"; eventId: string; bodyHash: string | null; inversePatch: string | null };

/** Per note, the latest undo/redo of this run. */
export async function runMarkers(workspaceId: string, runId: string): Promise<Map<string, Marker>> {
  const r = await sql<{ target_id: string; action: "undo" | "redo"; event_id: string; body_hash: string | null; inverse_patch: string | null }>`
    SELECT DISTINCT ON (e.target_id) e.target_id, e.tx_meta->>'agent_run_action' AS action, e.id::text AS event_id, e.payload->>'body_hash' AS body_hash,
           e.tx_meta->>'inverse_patch' AS inverse_patch
       FROM domain_events e
      WHERE e.workspace_id = ${workspaceId} AND e.event_type = 'NODE_UPDATED'
        AND e.tx_meta->>'undoes_agent_run' = ${runId}
      ORDER BY e.target_id, e.id DESC`.execute(db);
  return new Map(r.rows.map((m) => [m.target_id, { action: m.action, eventId: m.event_id, bodyHash: m.body_hash, inversePatch: m.inverse_patch }]));
}

/** Whether every note of the run that can go back has been sent back. */
export async function isRunUndone(workspaceId: string, run: AgentRun): Promise<boolean> {
  const goBack = run.notes.filter((n) => !n.created && n.preHash !== null);
  if (goBack.length === 0) return false;
  const markers = await runMarkers(workspaceId, run.runId);
  return goBack.every((n) => markerStillHolds(markers.get(n.nodeId), n)?.action === "undo");
}

export function undoAgentRun(workspaceId: string, runId: string, nodeIds: string[], opts: { actor: ActorCtx }): Promise<RunRevertResult> {
  return revertRun(workspaceId, runId, nodeIds, "undo", opts);
}

export function redoAgentRun(workspaceId: string, runId: string, nodeIds: string[], opts: { actor: ActorCtx }): Promise<RunRevertResult> {
  return revertRun(workspaceId, runId, nodeIds, "redo", opts);
}

/** One transaction for every note, so the request's idempotency key is spent only with all of them (spine/idempotency.ts);
 *  a note that is refused rolls back alone (updateNode is a savepoint of it). */
function revertRun(
  workspaceId: string, runId: string, nodeIds: string[], action: "undo" | "redo", opts: { actor: ActorCtx },
): Promise<RunRevertResult> {
  return withEventTransaction(workspaceId, () => revertNotes(workspaceId, runId, nodeIds, action, opts));
}

async function revertNotes(
  workspaceId: string, runId: string, nodeIds: string[], action: "undo" | "redo", { actor }: { actor: ActorCtx },
): Promise<RunRevertResult> {
  const run = await findAgentRun(actor, workspaceId, runId);
  if (!run) throw new AgentRunError("agent run not found", 404);
  // One run is the whole session: while it can still write, an undo now would be
  // overtaken by its next write (agentSessions.revertSession asks the same).
  if (run.sessionId) {
    const session = await loadSession(run.sessionId);
    if (session && session.workspace_id === workspaceId && sessionIsOpen(session.status)) throw new AgentRunError("the agent is still working on this run", 409);
  }
  const markers = await runMarkers(workspaceId, runId);
  const notes = new Map(run.notes.map((n) => [n.nodeId, n]));
  const before = await bodyHashesBefore(workspaceId, run.notes.flatMap((n) => n.writes.map((w) => ({ node: n.nodeId, before: w.eventId }))));
  const bodies = await bodiesByHash([
    ...run.notes.flatMap((n) => n.writes.map((w) => w.hash)), ...[...markers.values()].flatMap((m) => (m.bodyHash ? [m.bodyHash] : [])),
    ...[...before.values()].flatMap((h) => (h ? [h] : [])),
  ]);
  const bodyOf = (hash: string | null | undefined) => (hash ? bodies.get(hash) : undefined);

  const result: RunRevertResult = { undone: [], conflicts: [], kept: [], skipped: [], mixed: [] };
  for (const nodeId of new Set(nodeIds)) {
    const note = notes.get(nodeId);
    const marker = note ? markerStillHolds(markers.get(nodeId), note) : undefined;
    // undo takes the agent's change out (end → without); redo puts back what the undo took out (its save, backwards). A redo needs an undo before it.
    const end = note ? bodies.get(note.endHash) : undefined;
    const taken = note && !note.created && action === "undo" ? withoutRun(note, before, bodies) : null;
    const undid = action === "redo" && marker?.action === "undo" ? marker : undefined;
    // a redo reads the undo's save: the body it made, and the one it replaced rebuilt from it
    const baseBody = action === "undo" ? end : undid && bodyOf(undid.bodyHash);
    const targetBody = action === "undo" ? taken?.body : undid && baseBody !== undefined ? replacedBy(undid, baseBody) : undefined;
    if (!note || targetBody === undefined || baseBody === undefined) {
      result.skipped.push(nodeId);
      continue;
    }
    // Already where it was asked to be (a retry after a lost response).
    if (marker?.action === action) {
      result.undone.push(nodeId);
      if (action === "undo" && taken?.kept) result.kept.push(nodeId);
      continue;
    }
    try {
      const saved = await updateNode(workspaceId, nodeId, { markdown: targetBody }, {
        actor,
        baseMarkdown: baseBody,
        keepOnConflict: "current",
        agentRunRevert: true,
        event: {
          uiContext: `history.agent_run.${action}`,
          txMeta: { undoes_agent_run: runId, agent_run_action: action },
          cascadeLabel: `history.agent_run.${action}.cascade`,
          backupPrefix: "NODE_UPDATED",
        },
      });
      result.undone.push(nodeId);
      if (action === "undo" && taken!.kept) result.kept.push(nodeId);
      if (saved.bodyConflicts.length > 0) result.conflicts.push(nodeId);
    } catch (error) {
      if (error instanceof NodeUpdateError && error.code === "agent_run_mixed") {
        result.mixed.push(nodeId);
        continue;
      }
      if (error instanceof AuthorityError || error instanceof ScopeError || (error instanceof NodeUpdateError && error.status === 404)) {
        result.skipped.push(nodeId);
        continue;
      }
      throw error;
    }
  }
  return result;
}

/** The text the undo's save replaced (what the note showed then), from the body it saved and its inverse patch; undefined when that cannot be rebuilt. */
function replacedBy(undo: Marker, saved: string): string | undefined {
  if (undo.inversePatch === null || undo.inversePatch === NO_INVERSE_PATCH) return undefined;
  return rebuildPreEventBody(saved, undo.inversePatch) ?? undefined;
}

/** The body after the run's last write with the run's own changes taken out (see the header); null when a version it needs is gone.
 *  `kept`: someone else had changed lines the run wrote, and theirs stand. */
function withoutRun(note: AgentRun["notes"][number], before: ReadonlyMap<string, string | null>, bodies: ReadonlyMap<string, string>): { body: string; kept: boolean } | null {
  const stretches: Array<{ from: string | null; to: string }> = [];
  for (const w of note.writes) {
    const from = before.get(`${note.nodeId}:${w.eventId}`) ?? null;
    const last = stretches.at(-1);
    if (last && last.to === from) last.to = w.hash;
    else stretches.push({ from, to: w.hash });
  }
  let body = bodies.get(note.endHash);
  let kept = false;
  for (const { from, to } of stretches.reverse()) {
    const was = from ? bodies.get(from) : undefined;
    const became = bodies.get(to);
    if (body === undefined || was === undefined || became === undefined) return null;
    const merge = mergeSavedText(became, was, body, { by: "run" });
    body = merge.merged;
    kept ||= merge.conflicts.length > 0;
  }
  return body === undefined ? null : { body, kept };
}
