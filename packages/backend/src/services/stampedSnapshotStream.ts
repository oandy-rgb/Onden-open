// The wire form of a stamped snapshot: lines of JSON (NDJSON), one message each, so neither side holds more than a page.
//
//   {"kind":"hello","dataShape":<SYNC_DATA_SHAPE_VERSION>,"workspaceId":…,"source":…,"former":{…},"brought":{…},"sealing":{},"cut":…,"person":…}     first (`former`, `brought`, `sealing`: StampedPage's)
//   {"kind":"page","page":{…}}  × N                                    pages of services/stampedSnapshot.ts
//   {"kind":"manifest","pages":N,"digest":[…]}                         last: what the pages must add up to
//   {"kind":"error","code":…}                                          instead of the manifest, when the source gave up half way
//
// EVERY LINE STARTS WITH `"kind":` (`line()` builds it first, stampedSnapshotTwoProcess.integration.test.ts fails when one does not): a reader may
// look at the first bytes of a line to tell its kind apart without parsing a page. The `dataShape` of the hello is the version of what the
// pages mean (spine/syncDataShape.ts); a file that names none, or another one, is refused at its first line (`join_data_shape`).
//
// exportSnapshotStream is the source side (owner only), importSnapshotStream the receiver's (owner of the empty workspace only):
// it starts a join on the hello, applies each page, and finishes on the manifest; a refusal or a stream that ends early abandons
// the join, so what it leaves is the empty database (and the empty workspace is made again at once). Both are what the two owner-only
// routes call; they add nothing else.
//
// WHO BECOMES WHO: the one who uploads is the owner of this (empty) database, and after the import their sign-in opens the workspace as the
// person the hello names, with that person's role in the snapshot. The hello is request content, so it could name any human of the
// snapshot; that is accepted because only the owner of an empty database can import, and the owner can already do anything on this
// machine. The person must be a human of the snapshot (checked at the end); no other person gets a sign-in. A person without a sign-in
// here (an administrator with no login) is refused, because nobody could open the workspace afterwards.

import { log } from "../logger.js";
import { CodedStatusError } from "../statusError.js";
import { requireOwnerPerson } from "../spine/authority.js";
import { requireActor } from "../spine/mutate.js";
import { SYNC_DATA_SHAPE_VERSION, mergeRulesOfShapes } from "../spine/syncDataShape.js";
import { outerSealingProblem, type OuterSealing } from "../spine/spaceSealing.js";
import type { ActorCtx } from "../types.js";
import type { StampedPage, TableDigest } from "../spine/snapshotSql.js";
import { consumeFreshProof } from "./freshProof.js";
import { readStampedPages, snapshotSourceNode } from "./stampedSnapshot.js";
import { abandonJoin, applyJoinPage, databaseJoinReadiness, finishJoin, JOIN_NO_LOGIN, joinLoginOf, joinProgress, joinRefused, startJoin, type JoinReadiness } from "./stampedJoin.js";

/** One line may not be longer than this: a page is about 4 MiB plus one row; more is not a page. */
const MAX_SNAPSHOT_LINE_BYTES = 64 * 1024 * 1024;

type Message =
  | { kind: "hello"; dataShape: number; workspaceId: string; source: string; former?: Record<string, number>; brought?: Record<string, Record<string, number>>; sealing: OuterSealing; cut: number; person: string }
  | { kind: "page"; page: StampedPage }
  | { kind: "manifest"; pages: number; digest: TableDigest[] }
  | { kind: "error"; code: string };

const requireSnapshotOwner = (actor: ActorCtx): Promise<void> => requireOwnerPerson(actor, "snapshot", "only the owner of the workspace can copy it to another device");

/** Whether this database would accept a snapshot now, and what that would delete; changes nothing (GET /api/snapshot/readiness). While a join runs the
 *  answer is `join_in_progress` for anyone (there is no owner to ask, and a page must know to hold the app back); otherwise owner only, like the join
 *  itself. A person with no sign-in here is answered with the refusal the import gives before it reads a line. Two refusals depend on the file and come
 *  when it is read: a file made on this very device (`join_from_self`) and another data shape (`join_data_shape`). */
export async function snapshotReadiness(actor: ActorCtx | null): Promise<JoinReadiness> {
  const answer = await databaseJoinReadiness();
  if (!answer.ready && answer.code === "join_in_progress") return answer;
  const person = requireActor(actor);
  await requireSnapshotOwner(person);
  return (await joinLoginOf(person.id)) === null && "holds" in answer ? { ready: false, code: JOIN_NO_LOGIN.code, kind: null, holds: answer.holds } : answer;
}

const encoder = new TextEncoder();
// `kind` is written first by construction: the object is made with it in front, and a later key cannot move it.
const line = ({ kind, ...rest }: Message) => encoder.encode(`${JSON.stringify({ kind, ...rest })}\n`);

/** What lets a snapshot leave this node, and who it leaves to: the owner's fresh confirmation (`freshProofGate`, GET /api/snapshot), or an admitted device's
 *  join (services/peerAdmission.ts, GET /api/peer/snapshot). The stream is the same; only the gate differs.
 *    spend    called after every check that can refuse before the read, and before anything is read; a refusal here is the request's answer
 *    check    asked inside the read snapshot, as the reader is there, before the first row: what must hold in the very state that is read
 *    served   called with the snapshot's cut when every page was written, before the last line: a reader that saw the manifest finds the cut recorded
 *    reader   who the server's log names as the one who read it
 *    await exportSnapshotStream(owner, workspaceId, freshProofGate(owner, c.req.header(FRESH_PROOF_HEADER))) */
type SnapshotGate = { spend(): Promise<void>; check?(reader: ActorCtx): Promise<void>; served?(cut: number): Promise<void>; readonly reader: string };

/** The owner's gate: the owner's own session is not enough for the whole workspace, it must carry a ticket from a fresh confirmation (services/freshProof.ts),
 *  spent after the owner check (a non-owner burns nobody's ticket) and before anything is read. A ticket spent here is NOT given back if the stream then fails:
 *  the person confirms again. That is deliberate (a refund would make a failing request a way to keep a ticket alive); do not change it to refund on failure. */
export const freshProofGate = (actor: ActorCtx, ticket: string | null | undefined): SnapshotGate => ({
  spend: () => consumeFreshProof(actor, "snapshot_export", ticket),
  reader: "the owner",
});

/** The snapshot of `workspaceId` as the owner reads it, as a stream of lines, let out by `gate`. A refusal before the first page (not the owner, a
 *  database with another node's stamps …) is thrown here, so the route answers it with its status; one after it ends the stream
 *  with an `error` line instead of a manifest, which an importer takes as "not complete". */
export async function exportSnapshotStream(actor: ActorCtx, workspaceId: string, gate: SnapshotGate): Promise<ReadableStream<Uint8Array>> {
  await requireSnapshotOwner(actor);
  // A gate is spent only when the data is about to leave: whatever can be refused before that (a database that holds another device's stamps) is
  // refused first, so it does not use up the password the person just typed. The same check opens the read itself (services/stampedSnapshot.ts).
  await snapshotSourceNode(workspaceId);
  await gate.spend();
  // The whole workspace in plain text leaves here: the server's log says who and when (a backup download leaves no event either, so this is the record).
  log.info("snapshot", `${gate.reader} read a snapshot of the workspace`, { workspaceId, actorId: actor.id });
  // A few lines may wait in the stream before the consumer reads (a readable side of size 0 would not let the first line out before a reader came).
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>(undefined, undefined, new CountQueuingStrategy({ highWaterMark: 4 }));
  const writer = writable.getWriter();
  let first!: () => void;
  const ready = new Promise<void>((resolve) => { first = resolve; });
  let cut: number | null = null;
  const run = readStampedPages(actor, workspaceId, { since: null, layer: "rows", before: gate.check }, async (page) => {
    if (cut === null) {
      cut = page.cut;
      await writer.write(line({ kind: "hello", dataShape: SYNC_DATA_SHAPE_VERSION, workspaceId, source: page.source, former: page.former, brought: page.brought, sealing: page.sealing, cut: page.cut, person: actor.id }));
    }
    await writer.write(line({ kind: "page", page }));
    first();
  }).then(
    async (summary) => {
      // a cut the gate could not record ends the stream as failed: the reader joins again rather than holding a join the source does not know of
      const recorded = cut === null || !gate.served ? true : await gate.served(cut).then(() => true, () => false);
      await writer.write(line(recorded ? { kind: "manifest", pages: summary.pages, digest: summary.digest } : { kind: "error", code: "snapshot_failed" }));
      await writer.close(); first();
    },
    async (error) => {
      if (cut === null) throw error;
      await writer.write(line({ kind: "error", code: error instanceof CodedStatusError ? error.code : "snapshot_failed" }));
      await writer.close();
    },
  );
  const settled = run.then(() => undefined); // rejects when the source refuses before its first page
  settled.catch(() => undefined); // (the race below delivers it when it matters; after a page, the stream carries the error)
  await Promise.race([ready, settled]);
  return readable;
}

async function* linesOf(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let pending = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) pending += decoder.decode(value, { stream: true });
    for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
      const text = pending.slice(0, at);
      pending = pending.slice(at + 1);
      if (text.trim()) yield text;
    }
    if (pending.length > MAX_SNAPSHOT_LINE_BYTES) throw joinRefused("join_line_too_long", "a snapshot line is longer than a page can be", 413);
    if (done) break;
  }
  if (pending.trim()) yield pending;
}

/** The cut of the snapshot this database finished joining `workspaceId` from, or null when no join of it is done (none started, or one still running). Read
 *  from the join's own record (sync_join), so a device that stopped between its import and telling its centre finds the cut again after a restart.
 *    const cut = await joinedCut(link.workspaceId) */
export async function joinedCut(workspaceId: string): Promise<number | null> {
  const join = await joinProgress(workspaceId);
  return join?.state === "done" ? join.cutSeq : null;
}

/** Fill this database's empty workspace from a snapshot stream (see the top). Returns how many pages and rows were applied. */
export async function importSnapshotStream(actor: ActorCtx, body: ReadableStream<Uint8Array> | null): Promise<{ pages: number; rows: number }> {
  await requireSnapshotOwner(actor);
  if (!body) throw joinRefused("join_no_body", "the upload has no body", 400);
  const login = await joinLoginOf(actor.id);
  if (login === null) throw joinRefused(JOIN_NO_LOGIN.code, JOIN_NO_LOGIN.message, 409);
  let join: { workspaceId: string } | null = null;
  let done = false;
  let pages = 0;
  try {
    for await (const text of linesOf(body)) {
      let message: Message;
      try { message = JSON.parse(text) as Message; } catch { throw joinRefused("join_bad_line", "a line of the upload is not a message"); }
      if (message.kind === "hello") {
        if (join) throw joinRefused("join_bad_line", "a second hello");
        // The first line says which data shape the pages have; nothing is read or written before it is the one this node speaks.
        if (message.dataShape !== SYNC_DATA_SHAPE_VERSION) {
          throw joinRefused("join_data_shape", message.dataShape === undefined
            ? "the file does not say which data shape it has, so it was not made by a version that can be read here"
            : `the file has data shape ${String(message.dataShape)}, this node has ${SYNC_DATA_SHAPE_VERSION} (${mergeRulesOfShapes(message.dataShape)}): make the file again on a device with the same version`, 409);
        }
        // which sealed spaces the file holds (spine/spaceSealing.ts): none, or it is not taken; the key is there in every file of this data shape
        const sealing = outerSealingProblem(message);
        if (sealing === "absent" || sealing === "malformed") throw joinRefused("join_bad_line", "the first line does not say which sealed spaces the file holds");
        if (sealing === "sealed") throw joinRefused("join_sealed_space", "the file holds a sealed space, which this node cannot take yet", 422);
        await startJoin({ workspaceId: message.workspaceId, sourceNode: message.source, cutSeq: message.cut, personActorId: message.person, shellPersonId: actor.id, former: message.former, brought: message.brought });
        join = { workspaceId: message.workspaceId };
      } else if (message.kind === "page") {
        if (!join) throw joinRefused("join_bad_line", "a page before the hello");
        await applyJoinPage(message.page);
        pages += 1;
      } else if (message.kind === "manifest") {
        if (!join || done) throw joinRefused("join_bad_line", "a manifest out of place");
        await finishJoin({ workspaceId: join.workspaceId, pages: message.pages, digest: message.digest, localLogin: login });
        done = true;
      } else {
        throw joinRefused("join_source_failed", "the source stopped before the end of the snapshot");
      }
    }
    if (!done) throw joinRefused("join_incomplete", "the upload ended before the end of the snapshot");
    log.info("snapshot", "a snapshot filled this database's workspace", { workspaceId: join!.workspaceId, actorId: actor.id, pages });
    return { pages, rows: (await joinProgress(join!.workspaceId))?.rowsApplied ?? 0 };
  } catch (error) {
    if (join && !done) await abandonJoin(join.workspaceId).catch(() => undefined);
    throw error;
  }
}
