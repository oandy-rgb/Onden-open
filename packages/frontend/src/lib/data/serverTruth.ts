// The one way a device takes the server's answer about a note's place back
// after its own optimistic change was refused, or was answered differently
// than it was drawn (a move to a note's own descendant, a delete of a note the
// server already deleted, a parent the server read as "top level").
//
// Why a read and not "put back what I remember": the device drew the change
// before the server answered, the sync cursor has moved on, and no later delta
// repairs a row whose server value did not change. The server's current row
// (or its absence) is the only value that is right whatever happened meanwhile.
// Callers: the note writer when a write is refused (noteWriter.ts) and the
// queue when a replayed write is refused or answered differently (writeQueue.ts).

import type { SavedTasks } from "@onden/contract";
import { noteSizeProblem } from "@onden/markdown";
import { EXPECTED_SERVER_HEADER, READ_HEAD_HEADER, READ_SERVER_HEADER } from "@onden/markdown/contract";
import { api, ApiError, readWithDeadline, type Bootstrap, type ContentNode, type NodeAttribute } from "../api";
import { applySync, getPendingWrites, type AppliedSyncDelta, forgetBody, forgetCopyWatermark, getStoredBody, getWatermark, loadBootstrapList, persistRemoteNode, removeNode, upsertAttribute, removeAttribute, type AnswerRefusal } from "../localDb";
import { addToast, getNode } from "../appStore";
import { dictionariesReady, t } from "../i18n";
import { askedNow, forgetWatermark, holdWrites, takeAnswer, type AnswerOutcome } from "./writePositions";
import type { AdoptBody } from "./syncEngine";
import { later, readAgain } from "./serverTruthLoad";
import { ASK_AGAIN_AT_MOST } from "../answerPositions";
import { runsWithoutLocalCopy } from "../localCopyState";
import { applySyncDelta, dropNode, dropNodeAttr, patchNode, serverCopyOver, setNodeAttr } from "./storeOps";

import { pendingCreateIds, writeTargets, type TargetedWrite } from "../pendingWriteTargets";
import { parseFields } from "./patchedBody";
import { actsOnNoteTasks } from "./taskWriteTargets";
import { typingDueNote } from "./typingDue";
import { nodeIndexOf, nodeOf } from "../nodeIndex";
import type { DataCtx } from "./types";
import { pendingFields } from "./optimisticFields";
import { getRecoveryWrites, preserveDirectRejection } from "./writeRecovery";
import { nameBasedUUID } from "../uuid";

/** A host rename leaves the saved task lines unchanged (backend modules/tasks/blockTasks.ts).
 *  Only the full queued request can prove that. A summary without the body still counts as pending. */
function onlyRenamesHost(write: TargetedWrite, id: string): boolean {
  if (write.method !== "PATCH" || !write.body?.startsWith('{"title":')) return false;
  const targets = writeTargets(write);
  const [target] = targets;
  if (targets.length !== 1 || target?.kind !== "node" || target.id !== id || target.part !== undefined) return false;
  const title = parseFields(write.body)?.title;
  // Match the exact request written by noteWriter.patch. Extra or duplicate fields stay guarded.
  return typeof title === "string" && title.trim() !== "" && !noteSizeProblem({ title }) && write.body === JSON.stringify({ title });
}

/** A body's confirmed tasks are a projection for this note alone. The ordinary
 * delta still follows: the copy takes max(cursor, 0), never the answer's head.
 * If another edit or a new session got here first, leave reconciliation to sync. */
export async function takeSavedTasks(ctx: Pick<DataCtx, "data" | "setData">, id: string, before: Bootstrap, saved: SavedTasks): Promise<void> {
  if (!/^\d+$/.test(saved.head) || saved.rows.some(row => row.node_id !== id)) return;
  const previous = before.tasks.filter(row => row.node_id === id);
  if (!previous.length && !saved.rows.length) return;
  const present = new Set(saved.rows.map(row => row.id));
  const affected = new Set([...present, ...previous.map(row => row.id)]);
  // Two notes can start saving together. Only a change to this note's rows
  // or an id now owned elsewhere makes this particular answer unsafe.
  const current = (state: Bootstrap) => {
    if (state.workspace.id !== before.workspace.id || state.actor_id !== before.actor_id
      || !nodeOf(state, id) || pendingFields(`node:${id}`).has("markdown")) return false;
    const rows = state.tasks.filter(row => row.node_id === id || affected.has(row.id));
    return rows.length === previous.length && rows.every((row, index) => row === previous[index]);
  };
  if (!current(ctx.data)) return;
  const waiting = [...await getPendingWrites(), ...getRecoveryWrites().filter(write => !write.rejection)];
  const affects = actsOnNoteTasks(id, affected);
  // (a row saying a note has typing to send changes nothing by itself: it is the row the answer in hand was asked for)
  if (!current(ctx.data) || waiting.some(write => affects(write) && typingDueNote(write) === null && !onlyRenamesHost(write, id))) return;
  const delta: AppliedSyncDelta = {
    last_event_id: 0, head_event_id: saved.head, server_id: saved.server_id,
    tasks: { upsert: saved.rows, delete: previous.filter(row => !present.has(row.id)).map(row => row.id) },
    nodes: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] }, workspace: null,
  };
  const outcome = await takeAnswer({
    head: saved.head, serverId: saved.server_id,
    toCopy: async () => {
      const applied = runsWithoutLocalCopy() ? delta : await applySync(delta);
      return { value: applied, stale: applied.stale, changed: applied.serverChanged, copy: applied };
    },
    toStore: applied => ctx.setData(state => current(state) ? applySyncDelta(state, applied) : state),
  });
  if (outcome === "changed") later.again();
}

type SetData = (update: (state: Bootstrap) => Bootstrap) => void;

/** True when the server's row (or the note's absence) is now what the screen
 *  and the local copy show; false when the server could not be asked (offline,
 *  a server error), so the caller keeps whatever it has. */
export async function settleNodeToServer(id: string, setData: SetData): Promise<boolean> {
  let outcome: AnswerOutcome;
  try {
    outcome = await readServerNode(id, (taken) => {
      // Where the note is (not its text).
      setData((state) => patchNode(state, id, { parent_id: taken.parent_id ?? null, order_key: taken.order_key, order_stamp: taken.order_stamp, ...(taken.hidden === undefined ? {} : { hidden: taken.hidden }) }));
    }, { holdsWriteLane: true });
  } catch (error) {
    // The server answered that the note is not there for this person (gone, or not readable).
    if (error instanceof ApiError && [403, 404, 410].includes(error.status)) {
      setData((state) => dropNode(state, id));
      await removeNode(id).catch(() => null);
      return true;
    }
    return false;
  }
  // A read taken before a write this device was told about is asked again (readServerNode); still refused, sync() reads
  // the note again later (syncEngine readAgain).
  return outcome === "taken";
}

/** Put one field of note `id` back to what the server holds, on screen and in the local copy, after a queued write of it
 *  was refused (nothing else says the value was not taken). False when the server could not be asked. */
export async function settleFieldToServer(id: string, key: string, setData: SetData): Promise<boolean> {
  let rows: NodeAttribute[];
  try {
    rows = await readWithDeadline((signal) => api<NodeAttribute[]>(`/api/nodes/${id}/attributes`, { signal }));
  } catch (error) {
    return error instanceof ApiError && [403, 404, 410].includes(error.status); // gone or unreadable: nothing to show
  }
  // A newer write of it waits for its answer: that answer settles what is shown.
  if (pendingFields(`attribute:${id}`).has(key)) return true;
  const row = rows.find((r) => r.key === key);
  setData((state) => row ? setNodeAttr(state, id, key, row.value) : dropNodeAttr(state, id, key));
  await (row ? upsertAttribute(id, key, row.value, row.value_type, row.is_inheritable, row.source) : removeAttribute(id, key)).catch(() => null);
  return true;
}

/** The one way a single note read from the server (GET /api/nodes/:id) reaches the local copy and the store: judged by
 *  where it was read (READ_HEAD_HEADER, lib/data/writePositions.ts takeAnswer). The local copy stores it (the worker
 *  projects text a person still has queued onto it); `toStore` puts it on the screen. Errors are the request's
 *  (ApiError for an answer that refuses). A read taken before an acknowledged write is asked again while new writes wait
 *  (holdWrites), ASK_AGAIN_AT_MOST times at most; still refused, or an ask again that did not come back, a sync a little
 *  later reads the note again (syncEngine readAgain). Read below what this device knew when it was asked for ("lost":
 *  the server went back), the sync is asked for at once: it judges by its own answer and rebuilds.
 *  `holdsWriteLane`: the caller is inside a write's turn (a refusal being settled), so the first ask has the read
 *  deadline too; a request that never answers would otherwise stop every write behind it. */
async function readServerNode(id: string, toStore: (row: ContentNode) => void, { holdsWriteLane = false } = {}): Promise<AnswerOutcome> {
  let release: (() => void) | undefined;
  try {
    for (let attempt = 1; ; attempt++) {
      let head: string | undefined;
      const asked = askedNow();
      let serverId: string | undefined;
      const read = (signal?: AbortSignal) => api<ContentNode>(`/api/nodes/${id}`, { ...(signal ? { signal } : {}), onHeaders: (headers) => {
        head = headers.get(READ_HEAD_HEADER) ?? undefined;
        serverId = headers.get(READ_SERVER_HEADER) ?? undefined;
      } });
      // An ask again holds every new write (holdWrites below): it has the read deadline, so a stuck GET cannot hold them.
      const value = attempt === 1 && !holdsWriteLane ? await read() : await readWithDeadline(read);
      const outcome = await takeAnswer({
        head, serverId, asked,
        toCopy: async () => {
          const stored: ContentNode & AnswerRefusal = await persistRemoteNode(value, head, serverId).catch(() => value);
          return { value: stored, stale: stored.answer_stale === true, copy: stored };
        },
        toStore: (stored) => toStore(stored),
      });
      // The proof is kept (the rebuild owed, the person told, a pass asked for: serverLostItsWrites): by the time a later
      // sync runs the head may be past every position this device knows, and nothing would find it again.
      if (outcome === "lost") { await serverLostItsWrites(); readAgain.add(id); return outcome; }
      // Another identity: no word to the person; the pass asked for now rebuilds first (the copy counts in the old log).
      if (outcome === "changed") { readAgain.add(id); later.again(); return outcome; }
      if (outcome !== "stale") { refusedRounds.delete(id); return outcome; }
      if (attempt >= ASK_AGAIN_AT_MOST) {
        // Read again in a sync a little later (this device's own write sends no change tick that would start one), later
        // each round, and not after READ_AGAIN_ROUNDS: then the note waits for its next change or for being opened again.
        const round = (refusedRounds.get(id) ?? 0) + 1;
        refusedRounds.set(id, round);
        if (round <= READ_AGAIN_ROUNDS) {
          readAgain.add(id);
          const timer = setTimeout(() => { askLater.delete(timer); later.sync(); }, 2_000 * 2 ** (round - 1));
          askLater.add(timer);
        }
        return outcome;
      }
      release ??= holdWrites();
    }
  } catch (error) {
    // The server's answer that the note is not there for this person ends its rounds; an ask again that did not come
    // back (the read deadline, the network) leaves the note for a later sync.
    if (error instanceof ApiError && [403, 404, 410].includes(error.status)) refusedRounds.delete(id);
    else if (release) readAgain.add(id);
    throw error;
  } finally { release?.(); }
}

/** How many times in a row a note's reads were all refused (readServerNode), and how many such rounds are asked again. */
const refusedRounds = new Map<string, number>();
const READ_AGAIN_ROUNDS = 4;
/** The syncs those rounds asked for and that have not run yet. */
const askLater = new Set<ReturnType<typeof setTimeout>>();
later.forgetRounds = () => {
  refusedRounds.clear();
  for (const timer of askLater) clearTimeout(timer);
  askLater.clear();
};

/** syncEngine.hydrateNode's read of the server's row, after it showed the body this device stored (`stored`, or null).
 *  Only a row nothing else changed since this read began is replaced (its text is still `before`, or the stored body):
 *  a save made meanwhile is newer than a response that may have been read before it. */
export async function readNoteFromServer(id: string, before: string | undefined, stored: string | null, adoptBody: AdoptBody): Promise<void> {
  try {
    await readServerNode(id, (full) => {
      // Nor a field with an edit still waiting for its answer (storeOps.serverCopyOver): kept, and the note read again
      // once that edit has its answer (syncEngine.readAgainWhenAnswered, the same as a delta's or a bootstrap's row).
      const copy = serverCopyOver(full, getNode(id));
      if (copy.held) later.readWhenAnswered(id);
      adoptBody(id, (row) => row.markdown === before || (stored !== null && row.markdown === stored), copy.row);
    });
  } catch (error) {
    // A refusal (no access, gone) is the server's answer: take back a local copy shown from this device, in memory and
    // in the offline mirror, rather than keep displaying a note the server no longer serves. A 401 is the session, not
    // the note: the sign-in gate handles it and the copy stays. Offline / unreachable: the stored body (or slim row) stays.
    if (stored !== null && error instanceof ApiError && [403, 404, 410].includes(error.status)) {
      adoptBody(id, (row) => row.markdown === stored, { markdown: "" }, (stored.length || 1));
      void forgetBody(id).catch(() => null);
    }
  }
}

/** The `nameBasedUUID` namespace of the recovery cards made after a restore. */
const RESTORE_CARDS = "3f0d8c1a-6b42-4f0e-9a57-1c2e8d94b7a6";

/** The same server, restored from a backup (`former_servers` names the identity this copy counts in): the notes
 *  saved here after that backup (its `through`) whose words the server does not hold go to the recovery panel before
 *  `next` replaces the copy, and the person is told. The server's own save time says nothing here: a write queued during
 *  the outage is sent first and makes the restored row the newer one. A note last saved before the backup and no longer
 *  listed (deleted or revoked) is not kept. Nothing is sent back: what to do with old words is theirs to say. A throw
 *  leaves the copy as it was, so the next pass does this again. */
export async function keepWordsTheRestoreLost(next: Bootstrap): Promise<void> {
  const known = (await getWatermark()).server;
  const former = next.former_servers?.find((f) => f.server_id === known);
  if (!known || known === next.server_id || !former) return;
  const local = (await loadBootstrapList())?.nodes ?? [];
  const restored = nodeIndexOf(next.nodes);
  const creating = pendingCreateIds(await getPendingWrites()); // the queue creates these
  const through = Date.parse(former.through ?? "");
  await dictionariesReady().catch(() => {});
  let kept = 0;
  for (const note of local) {
    const there = restored.get(note.id);
    if (note.node_type !== "content" || (!there && creating.has(note.id))) continue;
    if (Date.parse(note.updated_at ?? "") <= through) continue;
    const markdown = await getStoredBody(note.id);
    if (there && there.title === note.title && (markdown === null || markdown === await restoredBody(there, next.server_id))) continue;
    if (!there && !markdown && !note.title) continue;
    const body = JSON.stringify({ title: note.title, ...(markdown === null ? {} : { markdown }) });
    // Kept again (the bootstrap did not land, another tab), the same words are the same card. The text is in the key
    // because the copy refuses one key with two bodies, and words edited in between need a card of their own.
    await preserveDirectRejection(
      { method: "PATCH", path: `/api/nodes/${note.id}`, body, idemKey: nameBasedUUID(RESTORE_CARDS, `${known}\n${note.id}\n${body}`) },
      t("The server was restored from a backup and does not have this. It was not sent back."));
    kept++;
  }
  addToast(t(kept
    ? "The server was restored from a backup. Newer words from this device are in the recovery panel; nothing was sent back."
    : "The server was restored from a backup: check your recent notes."), "warning");
}

/** A note's body as the restored server holds it: the bootstrap's, or read when that one came without bodies. */
async function restoredBody(node: ContentNode, serverId: string | undefined): Promise<string> {
  if (node.markdown !== "" || node.body_len === 0) return node.markdown;
  return (await readWithDeadline((signal) =>
    api<ContentNode>(`/api/nodes/${node.id}`, { signal, headers: { [EXPECTED_SERVER_HEADER]: serverId ?? "" } }))).markdown;
}

/** The one path after the server went back (lib/data/writePositions.ts serverWentBack; syncEngine's sync loop and
 *  takeBootstrap, which then rebuild from a whole bootstrap): the copy's watermark starts over and the copy owes a
 *  rebuild until a whole bootstrap is stored, so a reload or a failed bootstrap still owes it (each sync pass starts
 *  with it). A failure throws (the pass fails; the next finds the same evidence), and the page keeps its own watermark:
 *  a page that started over while the copy did not would have every bootstrap refused. Then the page's starts over,
 *  and the person is told that something saved recently may be
 *  missing on the server, once per going back: the copy says whether it owed one already (with no copy, every pass is a
 *  whole bootstrap, so each going back is found once). */
export async function serverLostItsWrites(askForPass = true): Promise<void> {
  // A join whose copy could not forget its old log (databaseReplaced) is found here as a going back: the same starting
  // over, with nothing lost to tell.
  const onPurpose = replacedCopyOwesForget;
  const told = !runsWithoutLocalCopy() && (await forgetCopyWatermark()).alreadyOwed;
  replacedCopyOwesForget = false;
  forgetWatermark();
  // The rebuild and the membership check behind the gate start now, not at whatever sync comes next (a bootstrap or a
  // single read found it outside the loop, or a pass already past its start). The sync loop rebuilds there and then.
  if (askForPass) later.again();
  if (told || onPurpose) return;
  await dictionariesReady().catch(() => {});
  addToast(t("The server's copy is older than this device's last save: check your recent notes."), "warning");
}

/** Set while a replaced database's copy still remembers the old log (its forget failed): the next pass's copy refuses the
 *  new log's answers as a going back, and serverLostItsWrites then forgets it without telling anyone. Page memory only: a
 *  reload before that pass loses it, and the person sees the going-back warning once (nothing is lost either way). */
let replacedCopyOwesForget = false;

/** This device's database was replaced on purpose (joining the owner's server: the snapshot is the new whole state, its log
 *  ends wherever the server's did): what the page and the copy remember of the old log is not a position in this one. The
 *  same starting over as serverLostItsWrites, with nothing lost to tell: the copy owes a rebuild (this snapshot), a pass
 *  is asked for. Called by the one door that replaces the database (peerPairing.join), never by an answer that merely reads low.
 *  Never throws: the server already holds the join, so a copy that cannot be saved now is left for the next pass, which
 *  finds its old watermark and starts over there (replacedCopyOwesForget). */
export async function databaseReplaced(): Promise<void> {
  if (!runsWithoutLocalCopy()) {
    replacedCopyOwesForget = true;
    try { await forgetCopyWatermark(); replacedCopyOwesForget = false; } catch { /* left for the next pass, see above */ }
  }
  forgetWatermark();
  later.again();
}
