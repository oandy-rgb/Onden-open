// The rescue list of 「最近刪除」 and its actions (backend services/noteRescues.ts): a note deleted for good while another device was still writing it keeps
// those later writes; 「存成新筆記」 makes a note of them, 「不要了」 sets them aside on every device, and on a row that is one of the person's day notes
// 「放回 <那一天> 的日記」 puts its lines back into that day's note (the server reads them; the request names only the row). Online only, never queued, like a
// purge: each acts on what the person was shown, and none can be undone. One idempotency key per row and action, so a retry after a lost response is the
// same request.

import { randomUUID } from "../uuid";
import { sendWrite } from "./onlineWrite";
import { reads } from "./reads";
import { registerModuleState } from "../moduleState";
import type { RescueRow } from "@onden/contract";

const keys = new Map<string, string>();
// the keys are of one workspace's rows: another workspace or account starts without them
registerModuleState({ name: "noteRescueKeys", scope: "workspace", clear: () => keys.clear() });
async function act<T>(id: string, action: "save" | "dismiss" | "put-back-into-day", body: object = {}): Promise<T | { deduped: true }> {
  const k = `${action}:${id}`;
  const key = keys.get(k) ?? randomUUID();
  keys.set(k, key);
  const result = await sendWrite<T | { deduped: true }>("POST", `/api/history/rescues/${encodeURIComponent(id)}/${action}`, body, key);
  keys.delete(k);
  return result;
}

export const noteRescues = {
  list: async (): Promise<RescueRow[]> => (await reads.history.rescues<{ rows: RescueRow[] }>()).rows,
  /** 「存成新筆記」: `defaultTitle` is the (translated) title of a rescue that kept none; the new note's id, or null for a retry the server had already taken. */
  save: async (id: string, defaultTitle: string): Promise<string | null> => { const r = await act<{ note_id: string }>(id, "save", { default_title: defaultTitle }); return "note_id" in r ? r.note_id : null; },
  /** 「不要了」. */
  dismiss: async (id: string): Promise<void> => { await act<{ set_aside: number }>(id, "dismiss"); },
  /** 「放回 <那一天> 的日記」 on a row with a `day`. */
  putBackIntoDay: async (id: string): Promise<void> => { await act<{ day: string }>(id, "put-back-into-day"); },
};
