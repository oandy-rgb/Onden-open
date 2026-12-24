// A new note's place on the site (`_published`, the inherited mark). The device draws a prediction from the parent it
// knows (noteWriter.create); the server decides from the parent it has. A mark the server never stored produces no
// change for a sync to bring, so whoever gets the create's answer settles the drawing on it: the page that sent it
// (noteWriter), or the queue sending it later, often after a reload (writeQueue).

import { KEPT_OFF_BY_PARENT_ATTR_KEY, PUBLISHED_ATTR_KEY } from "@onden/markdown";
import { api, readWithDeadline } from "../api";
import { getAppState, setData } from "../appStore";
import { catchUpWithOtherTabs, getPendingWrites, removeAttribute, upsertAttribute } from "../localDb";
import { nodeIndexOf } from "../nodeIndex";
import { dropNodeAttr, setNodeAttr } from "./storeOps";
import type { DataCtx } from "./types";

const KEYS = [PUBLISHED_ATTR_KEY, KEPT_OFF_BY_PARENT_ATTR_KEY];

// The server has accepted the create: a local-copy failure here does not undo that, and the daily refresh repairs it.
const quietly = (write: Promise<unknown>) => { void Promise.resolve(write).catch(() => {}); };

/** Make the note's two marks what the server says (`stored`), drawn and mirrored. `mirrorMayHoldMore`: the screen may
 *  not have read the copy's attributes yet (a page just opened), so an absent mark is removed from the copy anyway. */
export function settleSiteMarks(ctx: Pick<DataCtx, "data" | "setData">, id: string, stored: Record<string, string>, { mirrorMayHoldMore = false } = {}): void {
  for (const key of KEYS) {
    const current = nodeIndexOf(ctx.data.nodes).get(id)?.attrs?.[key];
    const value = stored[key];
    if (value === undefined) {
      if (current !== undefined) ctx.setData((state) => dropNodeAttr(state, id, key));
      else if (!mirrorMayHoldMore) continue;
      quietly(removeAttribute(id, key));
    } else {
      if (current !== value) ctx.setData((state) => setNodeAttr(state, id, key, value));
      quietly(upsertAttribute(id, key, value, "text", false, "derived")); // as the server stores it
    }
  }
}

/** For a create the queue sent: its answer carries the marks, except when the server had already applied that request
 *  (`deduped`, the first answer was lost): then they are read. Not read (offline again): the daily refresh corrects it.
 *  Called while the create's row is still queued, so what the person changes meanwhile queues behind it and is seen here. */
export async function settleReplayedSiteMarks(id: string, answer: unknown): Promise<void> {
  const reply = answer as { attrs?: Record<string, string>; deduped?: boolean } | null;
  let stored = reply?.attrs;
  if (!stored && reply?.deduped) {
    const rows = await readWithDeadline((signal) => api<Array<{ key: string; value: string }>>(`/api/nodes/${id}/attributes?keys=${KEYS.join(",")}`, { signal })).catch(() => null);
    if (rows) stored = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  }
  if (!stored) return;
  // Asked after the read, so a choice made while it was out counts: it is newer than the answer and stays as drawn.
  // Only the inherited mark goes, which the server drops on any write of `_published`.
  await catchUpWithOtherTabs().catch(() => {});
  const chosen = (await getPendingWrites().catch(() => [])).some((write) => write.path === `/api/nodes/${id}/attributes/${PUBLISHED_ATTR_KEY}`);
  const ctx = { get data() { return getAppState().data; }, setData };
  if (chosen) {
    const own = nodeIndexOf(ctx.data.nodes).get(id)?.attrs?.[PUBLISHED_ATTR_KEY];
    stored = own === undefined ? {} : { [PUBLISHED_ATTR_KEY]: own };
  }
  settleSiteMarks(ctx, id, stored, { mirrorMayHoldMore: !chosen });
  if (chosen) quietly(removeAttribute(id, KEPT_OFF_BY_PARENT_ATTR_KEY));
}
