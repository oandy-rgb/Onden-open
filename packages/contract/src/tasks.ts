// Task rows returned with a saved note, and focus sessions.
// Pure types: the app imports them with `import type`, so nothing here may run.

import type { NodeTask } from "./bootstrap.js";

/** Optional `saved_tasks` on a note POST or PATCH. All readable tasks for
 *  that note at this position, including an empty list after the last removal.
 *  The position does not advance the workspace sync cursor. */
export type SavedTasks = { head: string; server_id?: string; rows: NodeTask[] };

export type FocusSession = {
  id: string;
  task_id: string | null;
  started_at: string;
  /** null while it runs. */
  ended_at: string | null;
  note: string;
};
