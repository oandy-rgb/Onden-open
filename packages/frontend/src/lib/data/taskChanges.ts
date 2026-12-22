import { register } from "../liveInvalidation";
import type { LiveTick } from "../liveEvents";
import { syncForChange } from "./syncEngine";
import { registerModuleState } from "../moduleState";

// The one place a page learns that tasks changed. The database names the rows every committed statement touched (the server's
// migration 257 and services/rowsChanged.ts), whoever wrote them: this tab's save, another tab or device whose bundle was taken in, a
// background job. The server carries that on its event stream (the browser app's worker relays its own database's the same way), with only
// the notes this person may read; lib/liveInvalidation.ts hands it here as the "rows" topic. Screens never see where it came from:
//
//   const stop = subscribeTasksChanged((change) => touchesNote(change, noteId, taskIds));   // re-read when this returns true
//
// `useTasksRead` and `useWorkspaceTasksRead` (tasksRead.ts) are the subscribers; a screen reads tasks through them.

/** Which tasks may have changed: the notes named (a task's own id, or the note it is written in or added under), or all of them.
 *  `added`: a row a task is made of was inserted (its hidden note, its reference to the tasks function), so the named ids may hold a
 *  task no screen knows yet. */
export type TasksChange = { notes: ReadonlySet<string>; added: boolean } | { all: true };

/** The inserts that make a new task (the server's tasksStore.ts): a hidden note under the note it is written in, and its function reference. */
const TASK_ADDING_TABLES = new Set(["content_nodes", "function_refs"]);

/** The tables a task is made of (the server's tasksStore.ts: a hidden note, its `_task_*` attributes, its reference to the tasks
 *  function, and the line of the note it was written on). A change to any of them may change a task list. "*" is the server's
 *  "the listener was away, anything may have changed". */
const TASK_TABLES = new Set(["content_nodes", "node_attributes", "function_refs", "block_nodes", "*"]);

/** The tasks a row change may have changed; null when it cannot change any. */
function tasksChangeOf(tick: LiveTick): TasksChange | null {
  if (tick.kind !== "rows" || !TASK_TABLES.has(tick.table)) return null;
  return "all" in tick ? { all: true } : { notes: new Set(tick.ids), added: tick.op === "insert" && TASK_ADDING_TABLES.has(tick.table) };
}

/** Whether `change` may touch the tasks of note `noteId`, whose tasks known so far are `taskIds`: the same rule as `touchesAnyTask`,
 *  for one note. A new task names the note it is written in (its hidden note's parent), so naming the note matters only with `added`
 *  or when the note has tasks; otherwise every autosave of the open note would pull while the info panel is open on it. */
export function touchesNote(change: TasksChange, noteId: string, taskIds: Iterable<string>): boolean {
  if ("all" in change) return true;
  let known = false;
  for (const id of taskIds) {
    if (change.notes.has(id)) return true;
    known = true;
  }
  return change.notes.has(noteId) && (change.added || known);
}

/** Whether `change` may touch any of `tasks` (a screen that lists tasks across notes): a new task, or a change naming a task or the
 *  note one is in. Every autosave of a note names it, so "any change" would pull on each keystroke pause of a note without tasks;
 *  a change this misses (a trashed task's note restored, say) is still re-read by the "changed" tick after the echo window. */
export function touchesAnyTask(change: TasksChange, tasks: Iterable<{ id: string; node_id: string | null }>): boolean {
  if ("all" in change || change.added) return true;
  for (const task of tasks) if (change.notes.has(task.id) || (task.node_id !== null && change.notes.has(task.node_id))) return true;
  return false;
}

/** A screen's interest: whether a change touches what it shows. */
type Interest = (change: TasksChange) => boolean;
const interests = new Set<Interest>();
let unregister: (() => void) | null = null;

function hear(tick?: LiveTick): undefined {
  // Synchronous on purpose: liveInvalidation runs a registration single-flight, and a slow one would fold the next tick's ids away.
  const change = tick ? tasksChangeOf(tick) : null;
  if (!change) return undefined;
  let wanted = false;
  for (const interest of [...interests]) {
    try { wanted ||= interest(change); } catch { /* one screen's failure does not stop the others */ }
  }
  // One pull for every screen that wants it: they all show its result in the same render.
  if (wanted) syncForChange();
  return undefined;
}

/** Re-read the store's tasks whenever a change touches what `interest` says a screen shows (the stream opens with the first
 *  subscriber). Returns the unsubscribe. */
export function subscribeTasksChanged(interest: Interest): () => void {
  interests.add(interest);
  if (!unregister) {
    // Register cleanup with the stream, so importing the data barrel does not pull task subscriptions into boot.
    registerModuleState({ name: "taskChanges", scope: "page", clear: () => { interests.clear(); unregister?.(); unregister = null; } });
    unregister = register("rows", hear, { onReconnect: false });
  }
  return () => {
    interests.delete(interest);
    if (interests.size === 0 && unregister) { unregister(); unregister = null; }
  };
}
