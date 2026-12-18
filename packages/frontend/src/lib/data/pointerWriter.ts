// Shortcuts (note_pointers): a note also shown under another parent; its home
// stays its parent_id. Every surface that adds, removes or promotes one goes
// through here, so they agree on what counts as success and how a failure is
// reported (once, through reportWriteFailure).
import { ApiError } from "../api";
import { keyBetween } from "@onden/markdown/contract";
import { compareChildren } from "../childOrder";
import { sendWrite } from "./onlineWrite";
import { addToast, getAppState, getNode, setData } from "../appStore";
import { moveUnderAsLast } from "./noteStructure";
import { makeWriteLifecycle } from "./writeLifecycle";
import { queuedWriteMessage, reportWriteFailure } from "./writeErrors";

export type PinOutcome = "created" | "exists";

/** The server's code for a pin already at this (parent, target): 409 with
 *  this sentence as `error` (routes/pointers.ts). Any other 409 — a parent of
 *  the wrong kind (parent_kind_mismatch) — is a refusal, not an existing pin. */
const POINTER_EXISTS = "pointer already exists at this location";

/** Pin `targetId` under the note `parentId`. Always under a note: a pin at
 *  the top level is never shown (OverviewSidebar renders pointers under a
 *  parent row), so the parent comes from the pin picker (lib/data
 *  placementCandidates with `pin`). A pin already there (409, POINTER_EXISTS)
 *  is the state the caller asked for; any other refusal is reported once and
 *  rethrown. Not queued offline: a replayed 409 would land in recovery as a
 *  refused change. */
export async function pinPointer(targetId: string, parentId: string): Promise<PinOutcome> {
  // Last among the parent's shortcuts, as the server would place it; sent, so the row shown here has the server's key.
  const last = (getAppState().data.pointers ?? []).filter((p) => p.parent_id === parentId).sort(compareChildren).at(-1);
  const orderKey = keyBetween(last?.order_key ?? null, null);
  try {
    // One online write with an Idempotency-Key: a resent pin applies once.
    const created = await sendWrite<{ id: string }>("POST", "/api/pointers", { target_id: targetId, parent_id: parentId, order_key: orderKey });
    // Shown at once, after the server accepted it (the sync delta carries the same row).
    setData((data) => data.pointers?.some((p) => p.id === created.id) ? data
      : { ...data, pointers: [...(data.pointers ?? []), { id: created.id, parent_id: parentId, target_id: targetId, order_key: orderKey, display_prefix: null }] });
    return "created";
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && error.code === POINTER_EXISTS) return "exists";
    reportWriteFailure(error, addToast);
    throw error;
  }
}

const commit = makeWriteLifecycle({ get online() { return getAppState().online; }, addToast });

/** Remove a pin. The pin leaves the sidebar at once; a transport or 5xx failure
 *  queues the delete for the reconnect drain (saying so, so the person does not
 *  press again), and a refusal puts the pin back, is reported once and rethrown. */
export async function unpinPointer(pointerId: string): Promise<void> {
  const removed = getAppState().data.pointers?.find((pin) => pin.id === pointerId);
  if (removed) setData((data) => ({ ...data, pointers: data.pointers?.filter((pin) => pin.id !== pointerId) }));
  const result = await commit(`pointer:${pointerId}`, { method: "DELETE", path: `/api/pointers/${pointerId}`, body: null }, {
    rejected: () => {
      if (removed) setData((data) => data.pointers?.some((pin) => pin.id === removed.id) ? data : { ...data, pointers: [...(data.pointers ?? []), removed] });
    },
  });
  if (result.status === "queued") addToast(queuedWriteMessage(), "info");
}

/** 「改成主要」: the note's home becomes the parent of shortcut `pointerId`.
 *  Three writes, in this order, each its own server transaction:
 *    1. the ordinary move (last among the new parent's children);
 *    2. the old home keeps the note as a shortcut (none when it was the top
 *       level: a top-level shortcut is never shown);
 *    3. the shortcut at the new home goes.
 *  A refused move changes nothing (the note writer reported it and put the
 *  note back) and resolves "refused". A move only queued offline stops there:
 *  the shortcuts need the server (pins are not queued), so the caller offers
 *  this online only. A failure in step 2 or 3 is reported once and rethrown,
 *  with the note already in its new home. */
export async function makePointerPrimary(pointerId: string): Promise<"done" | "refused" | "queued"> {
  const pointer = getAppState().data.pointers?.find((p) => p.id === pointerId);
  const note = pointer ? getNode(pointer.target_id) : undefined;
  if (!pointer?.parent_id || !note) return "refused";
  const oldHome = note.parent_id ?? null;
  try {
    const moved = await moveUnderAsLast(pointer.parent_id, note.id);
    if (moved.status === "queued") return "queued";
  } catch {
    return "refused";
  }
  if (oldHome && oldHome !== pointer.parent_id) await pinPointer(note.id, oldHome);
  await unpinPointer(pointerId);
  return "done";
}
