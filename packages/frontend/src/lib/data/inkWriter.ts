import { isInkReadOnly, INK_DATA_ATTR, encodeInk, type InkMergeConflict } from "@onden/markdown/ink";
import { upsertAttribute } from "../localDb";
import { announceDrawingChange } from "../drawingChanges";
import { randomUUID } from "../uuid";
import { domainContext } from "./domainWriters";
import { makeWriteLifecycle } from "./writeLifecycle";
import { runBackgroundWrite } from "./backgroundWrite";
import { replayWaiters } from "./writeQueue";
import { classifyWriteFailure } from "./writeErrors";
import type { InkPageAttr } from "../ink/store";
import { notifyInkVersionNotKept } from "../inkVersionNotice";
import { mergeDropsSent } from "./inkMergeLoss";
import type { InkDocument } from "../ink/types";
import type { InkMultiPageDoc } from "../pdf";
import type { NodeAttribute } from "@onden/contract";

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
  const attr = options.attr ?? INK_DATA_ATTR;
  const value = typeof doc === "string" ? doc : encodeInk(doc);
  const attribute = { value, value_type: "text", is_inheritable: false };
  // The whole value and its base are kept (also in the offline queue); what
  // goes over the wire is decided when it is sent (patchedBody.ts).
  const body = JSON.stringify(base === undefined ? attribute : { ...attribute, base_value: base === null ? "" : typeof base === "string" ? base : encodeInk(base) });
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
  const idemKey = randomUUID();
  const later = new Promise<InkSynced | { status: "rejected" }>((resolve) => {
    replayWaiters.set(idemKey, (answer) => resolve(answer ? synced(answer.value) : { status: "rejected" }));
  });
  const notQueued = () => { replayWaiters.delete(idemKey); };
  // The local copy holds what the server stored once it answers: the merge
  // may have added another device's strokes.
  let mirrored = value;
  let answered: InkSynced | null = null;
  const write = commit<NodeAttribute>(`node:${nodeId}`, {
    method: "PUT", path: `/api/nodes/${nodeId}/attributes/${attr}`, body, idemKey,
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
