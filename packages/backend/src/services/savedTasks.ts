import type { SavedTasks } from "@onden/contract";
import type { ActorCtx } from "../types.js";
import { readStandpoint } from "./sync/index.js";
import { tasksForSavedNote } from "./tasksStore.js";

/** Read after the note's task lines settle, still under the save's event lock.
 *  The position dates these visible rows only, never the whole workspace. */
export async function savedTasksForNote(actor: ActorCtx, workspaceId: string, id: string): Promise<SavedTasks> {
  return { ...await readStandpoint(workspaceId), rows: await tasksForSavedNote(actor, workspaceId, id) };
}
