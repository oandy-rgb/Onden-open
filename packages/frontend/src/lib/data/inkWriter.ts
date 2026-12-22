import { isInkReadOnly, INK_DATA_ATTR, NOTE_INK_ATTR, encodeInk, mergeInk, type InkMergeConflict } from "@onden/markdown/ink";
import { getPendingWrites, upsertAttribute, type PendingWrite } from "../localDb";
import { isInkPageAttr } from "@onden/markdown";
import { announceDrawingChange } from "../drawingChanges";
import { randomUUID } from "../uuid";
import { domainContext } from "./domainWriters";
import { makeWriteLifecycle } from "./writeLifecycle";
import { runBackgroundWrite } from "./backgroundWrite";
import { replayWaiters } from "./writeQueue";
import { keepUnsentWrite, type KeptWrite } from "./keptWrites";
import { classifyWriteFailure } from "./writeErrors";
import { preserveDirectRejection } from "./writeRecovery";
import type { InkPageAttr } from "../ink/store";
import { notifyInkVersionNotKept } from "../inkVersionNotice";
import { hostCan } from "../hostCapabilities";
import { mergeDropsSent } from "./inkMergeLoss";
import type { InkDocument } from "../ink/types";
import type { InkMultiPageDoc } from "../pdf";
import type { NodeAttribute } from "../api";

const commit = makeWriteLifecycle(domainContext);

export type InkSaveDoc = InkDocument | InkMultiPageDoc;

/** What a save was made from, or is: a drawing, or the encoded text (the saver sends the value it merged, and names the
 *  text the server answered with as the base: lib/ink/surfaceSaver). */
export type InkSaveBase = InkSaveDoc | string;

export type InkSaveOptions = {
  /** Which attribute holds the page: the note's own handwriting (`ink_data`, the default) or its
   *  whiteboard's pen layer (`board_ink`). The write, the merge and the offline queue are the same. */
  attr?: InkPageAttr;
  /** The page is going away (pagehide, the app switched away): the save is
   *  remembered before anything is awaited and sent so that it outlives the
   *  page; one the page's own limit cannot carry is recovered on the next start. */
  keepalive?: boolean;
  /** The change's kept row (keepUnsentInk): the save is made under its key, its row now holding this request, so a copy
   *  the page left behind and this save are one write to the server. */
  kept?: KeptWrite;
};

/** The server took the save: `stored` is what it holds now (a merge may have added another device's strokes), `sent`
 *  the text this save sent as its value. */
type InkSynced = { status: "synced"; stored: string; sent: string };

/** What became of an ink save. Only `synced` means the server holds it, so only a synced save may be the drawing a
 *  later save is made "from" (lib/ink/surfaceSaver.ts): a save made from one the server never took reads that one's
 *  strokes as deleted by the other side.
 *  - `queued`: only the offline queue holds it, durably. `later` resolves when this tab's queue has sent it: `synced`,
 *    or `rejected` (its input is in recovery). It never resolves when another tab sends it.
 *  - `rejected`: the server refused it (its input is in recovery), or it was never sent (a drawing that needs a newer
 *    version to edit).
 *  - `storageFailed`: neither the server nor the queue took it (the shared write policy kept a recovery copy and said so). */
export type InkSaveResult =
  | InkSynced
  | { status: "queued"; later: Promise<InkSynced | { status: "rejected" }> }
  | { status: "rejected" }
  | { status: "storageFailed" };

/** Strokes drawn on pages whose PDF was replaced meanwhile (the strokes name pages, not files): the whole drawing goes to the recovery
 *  panel for the person to take back, and is not sent, queued or put in the local copy, so it never lands on the new file. */
export function keepReplacedPdfInk(nodeId: string, doc: InkDocument, reason: string): void {
  const body = JSON.stringify({ value: encodeInk(doc), value_type: "text", is_inheritable: false });
  runBackgroundWrite(preserveDirectRejection({ method: "PUT", path: `/api/nodes/${nodeId}/attributes/${NOTE_INK_ATTR}`, body, idemKey: randomUUID() }, reason));
}

/** Save a note's drawing — a handwriting/canvas page or a PDF's envelope
 *  (strokes and highlights together) — as its one `ink_data` attribute (`options.attr`: or `board_ink`): one
 *  write, one event. Call it with a settled document (the ink engine already
 *  debounced); offline it is mirrored and queued. Ink engines retain the
 *  user's strokes on rejection so they can be exported or retried; submission
 *  and storage errors follow the shared write policy.
 *
 *  `base` is the drawing this one was made from: what the surface loaded
 *  (null when the note had none) or, after that, what it saved last. It rides
 *  with the write, also in the offline queue, so the server merges the save
 *  into what another device stored meanwhile instead of overwriting it
 *  (@onden/markdown/ink mergeInk). Without a base the value is stored as sent.
 *  Sending only what changed against that base is writeQueue's job, and so is sending a queued save whose base is a
 *  refused save's value with that save's own base instead (writeRecovery.ts withoutRefusedBase).
 *
 *  The result tells "the server holds it" from "only the queue does" from "refused" from "not kept" (InkSaveResult).
 *  It never rejects.
 *
 *  `doc` may be the encoded text itself (the saver sends the value it merged: lib/ink/surfaceSaver).
 *  A drawing that needs a newer version to edit (isInkReadOnly) is never
 *  saved: this is a no-op for it, whichever host asks.
 *    const result = await saveInk(nodeId, drawing, base);
 *    if (result.status === "synced") base = result.stored;   // only then */
export function saveInk(nodeId: string, doc: InkSaveBase, base?: InkSaveBase | null, options: InkSaveOptions = {}): Promise<InkSaveResult> {
  if (typeof doc !== "string" && isInkReadOnly(doc)) return Promise.resolve({ status: "rejected" });
  const { attr, value, request } = inkRequest(nodeId, doc, base, options.attr);
  // Before this write's own record (same chain): the kept row becomes this request, under the key it is sent with.
  if (options.kept) void options.kept.rewrite(request, { asSave: true });
  // The server's answer, now or when the queue sends it. The merge kept another device's version of something this
  // save changed: say so once; the drawing on screen is not swapped (the version sent is in the conflict record, and
  // Revert in the inbox brings it back).
  const synced = (answer: unknown): InkSynced => {
    const stored = (answer as NodeAttribute | null)?.value;
    if (typeof stored !== "string") return { status: "synced", stored: value, sent: value };
    const conflicts = (answer as { conflict?: { ink_conflicts?: InkMergeConflict[] } }).conflict?.ink_conflicts;
    if (conflicts?.length && mergeDropsSent({ value: stored, conflicts }, value)) notifyInkVersionNotKept();
    return { status: "synced", stored, sent: value };
  };
  // Waited for before the write is made: the queue may send it the moment it is queued.
  const idemKey = options.kept?.idemKey ?? randomUUID();
  const later = new Promise<InkSynced | { status: "rejected" }>((resolve) => {
    replayWaiters.set(idemKey, (answer) => resolve(answer ? synced(answer.value) : { status: "rejected" }));
  });
  const notQueued = () => { replayWaiters.delete(idemKey); };
  // The local copy holds what the server stored once it answers: the merge
  // may have added another device's strokes.
  let mirrored = value;
  let answered: InkSynced | null = null;
  const write = commit<NodeAttribute>(`node:${nodeId}`, {
    ...request,
    idemKey,
    ...(options.keepalive ? { init: { keepalive: true } } : {}),
  }, {
    mirror: () => upsertAttribute(nodeId, attr, mirrored, "text", false, "ui"),
    accepted: (result) => {
      if (result.status !== "accepted") return;
      answered = synced(result.value);
      mirrored = answered.stored;
    },
  });
  runBackgroundWrite(write);
  // The write took its own share of the key's lock: the kept one goes once it has an outcome.
  // Its answer (accepted, or queued: its row is durable; or refused) leaves nothing for the copy taken at pen-up to keep.
  if (options.kept) {
    const kept = options.kept;
    void write.then(() => { kept.answered(); kept.release(); }, (error: unknown) => {
      if (classifyWriteFailure(error) === "rejected") kept.answered();
      kept.release();
    });
  }
  // Once, when the save has settled (the server has it, or it is queued and the local copy answers): pictures of this
  // drawing elsewhere read it again.
  const settled = () => { if (attr === INK_DATA_ATTR) announceDrawingChange(nodeId); };
  return write.then((result): InkSaveResult => {
    settled();
    if (result.status === "queued") return { status: "queued", later };
    notQueued();
    return answered ?? synced(result.value);
  }, (error: unknown): InkSaveResult => {
    settled();
    notQueued();
    return { status: classifyWriteFailure(error) === "rejected" ? "rejected" : "storageFailed" };
  });
}

/** Strokes the person added and that are not saved yet, kept on this device from now on (keptWrites.keepUnsentWrite):
 *  `doc` holds only them (lib/ink/additions) and goes as a save made from nothing (`base` null: the server adds them to
 *  what it holds and removes nothing), as a queue row under the key the save will use (`into`: the row kept since the last
 *  save, written again with everything added since). Hand the row to the save (`saveInk`'s `kept`), or `drop()` it when no
 *  save follows. The local copy is not touched: it holds whole drawings, and a read lays what is queued over it
 *  (lib/data/reads attributeValues). `written` is false when storage could not take it. */
export function keepUnsentInk(nodeId: string, doc: InkSaveBase, base: InkSaveBase | null | undefined, options: { attr?: InkPageAttr; into?: KeptWrite; holdOnly?: boolean } = {}): { kept: KeptWrite | null; written: Promise<boolean> } {
  if (typeof doc !== "string" && isInkReadOnly(doc)) return { kept: options.into ?? null, written: Promise.resolve(false) };
  // A page whose writes count on this device has no queue to keep a row in (writeQueue.recordWrite): nothing is kept at
  // pen-up there, the strokes go with the save.
  if (hostCan("deviceSync")) return { kept: null, written: Promise.resolve(false) };
  const { request } = inkRequest(nodeId, doc, base, options.attr);
  // `holdOnly`: a write into the row is on its way; only the synchronous copy now (KeptWrite.hold), the row after it.
  if (options.into && options.holdOnly) { options.into.hold(request); return { kept: options.into, written: Promise.resolve(true) }; }
  const kept = options.into ?? keepUnsentWrite(request);
  const written = options.into ? options.into.rewrite(request) : kept.recorded;
  return { kept, written };
}

/** The one request a drawing's save is: the whole value and its base (also in the queue); what goes over the wire is
 *  decided when it is sent (patchedBody.ts). */
function inkRequest(nodeId: string, doc: InkSaveBase, base: InkSaveBase | null | undefined, attrOption: InkPageAttr | undefined) {
  const attr = attrOption ?? INK_DATA_ATTR;
  const value = typeof doc === "string" ? doc : encodeInk(doc);
  const attribute = { value, value_type: "text", is_inheritable: false };
  const body = JSON.stringify(base === undefined ? attribute : { ...attribute, base_value: base === null ? "" : typeof base === "string" ? base : encodeInk(base) });
  return { attr, value, request: { method: "PUT" as const, path: `/api/nodes/${nodeId}/attributes/${attr}`, body } };
}

/** The copy's values (`readCopy`) with a drawing as this device will have it once its queued saves are sent: each queued
 *  save of it on this note laid over the copy's, in queue order, merged the way the server merges a save (mergeInk with its
 *  base; a save made from nothing — strokes kept at pen-up — adds them). What a page opened after a kill shows, so strokes
 *  that only the queue holds are on screen and not drawn again. The queue is read before the copy, so a save sent in
 *  between is in one of the two. A row that is not this writer's request is skipped. */
export async function withQueuedInk<V extends Record<string, string | null>>(nodeId: string, queued: (row: PendingWrite) => boolean, readCopy: () => Promise<V>): Promise<V> {
  const rows = (await getPendingWrites().catch(() => [])).filter(queued);
  const values: Record<string, string | null> = await readCopy();
  for (const attr of Object.keys(values).filter(isInkPageAttr)) {
    const path = `/api/nodes/${nodeId}/attributes/${attr}`;
    for (const row of rows) {
      if (row.method !== "PUT" || row.path !== path || !row.body) continue;
      let fields: { value?: unknown; base_value?: unknown };
      try { fields = JSON.parse(row.body) as typeof fields; } catch { continue; }
      if (typeof fields.value !== "string") continue;
      values[attr] = typeof fields.base_value === "string" ? mergeInk(fields.base_value, values[attr]!, fields.value).value : fields.value;
    }
  }
  return values as V;
}
