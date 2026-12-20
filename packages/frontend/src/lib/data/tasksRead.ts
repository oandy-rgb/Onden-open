import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useBootstrapped, useTaskRows } from "../appStore";
import type { NodeTask } from "@onden/contract";
import { writeTargets, type TargetedWrite, type WriteTarget } from "../pendingWriteTargets";
import { getRecoveryWrites, subscribeRecovery } from "./writeRecovery";
import { readStatusOf, type Read } from "./readStatus";
import { useWaitingFacts } from "./waitingFacts";
import { subscribeTasksChanged, touchesAnyTask, touchesNote, type TasksChange } from "./taskChanges";

/** The oldest of the unconfirmed writes' times and the time since when changes not sent at all have waited (ms); null with neither. */
function oldest(sinces: readonly number[], everywhereSince: number | null): number | null {
  const all = everywhereSince === null ? sinces : [...sinces, everywhereSince];
  return all.length ? Math.min(...all) : null;
}

/** Whether a write can change the tasks of note `noteId`: a write on the note itself (its text carries the checkbox
 *  and `{task}` lines the server turns into tasks), one on its tasks (a task create written into it included, so a
 *  refused one still counts after its row has left the list), or one on a task row the note already has.
 *  It may over-report (a title change also acts on the note); it never under-reports, which is the safe side for a
 *  line that says "not on the server yet". */
function actsOnNoteTasks(noteId: string, taskIds: ReadonlySet<string>) {
  const hits = (target: WriteTarget): boolean =>
    (target.kind === "node" && target.id === noteId && (target.part === undefined || target.part === "tasks" || target.part.startsWith("tasks/")))
    || (target.kind === "task" && taskIds.has(target.id));
  return (write: TargetedWrite): boolean => writeTargets(write).some(hits);
}

/** Whether a write can change any task: one on a task row, or one on a note's text or tasks (a `{task}` line, a task added under it). */
function actsOnAnyTasks(write: TargetedWrite): boolean {
  return writeTargets(write).some((target) => target.kind === "task"
    || (target.kind === "node" && (target.part === undefined || target.part === "tasks" || target.part.startsWith("tasks/"))));
}

const NO_TASKS: readonly NodeTask[] = Object.freeze([]);

/** Re-read the tasks when the database says the ones `wanted` names changed: at the commit of the write, this tab's own included, not
 *  after the echo window of the "changed" broadcast. `wanted` rides in a ref so a new list does not re-subscribe. */
function useRereadOnTaskChange(wanted: ((change: TasksChange) => boolean) | null): void {
  const ref = useRef(wanted);
  ref.current = wanted;
  const listening = wanted !== null;
  useEffect(() => {
    if (!listening) return undefined;
    return subscribeTasksChanged((change) => ref.current?.(change) ?? false);
  }, [listening]);
}

/** The tasks written in or added under note `noteId`, and how far to trust that list: `loading` until the workspace
 *  has loaded, then `current`, `pending` (a write on this note or its tasks is not confirmed yet), `offline` (the same
 *  while the connection is down) or `failed` (the server refused one; the input is kept in recovery and the list is
 *  not rolled back). The value is the store's list: a task this device makes is put there before it is sent
 *  (taskWriter), so it shows at once while the status says it is not confirmed, and leaves it if refused. Tasks that
 *  only an unsaved or unconfirmed text would create (the server derives those) are not in it: the status says so.
 *
 *  ```ts
 *  const { value: tasks, status } = useTasksRead({ noteId: node.id });
 *  ```
 *
 *  The status is worked out each render from the unconfirmed and refused writes (readStatus.ts), not stored. When a
 *  phone keeps its own database, only the source of those two lists changes; callers do not. */
export function useTasksRead({ noteId }: { noteId: string | null }): Read<readonly NodeTask[]> {
  const all = useTaskRows();
  const loaded = useBootstrapped();
  const { online, waiting, waitingEverywhere, everywhereSince } = useWaitingFacts();
  const held = useSyncExternalStore(subscribeRecovery, getRecoveryWrites, getRecoveryWrites);

  const value = useMemo(() => (noteId && all ? all.filter((task) => task.node_id === noteId) : NO_TASKS), [all, noteId]);
  useRereadOnTaskChange(noteId ? (change) => touchesNote(change, noteId, value.map((task) => task.id)) : null);
  return useMemo(() => {
    if (!noteId) return { value, status: "current" as const, unconfirmedSince: null };
    const affects = actsOnNoteTasks(noteId, new Set(value.map((task) => task.id)));
    const status = readStatusOf({ loaded, online, waiting, waitingEverywhere, refused: held.filter((write) => write.rejection), affects });
    return { value, status, unconfirmedSince: oldest(waiting.filter(affects).map((write) => write.since), everywhereSince) };
  }, [noteId, value, loaded, online, waiting, waitingEverywhere, everywhereSince, held]);
}

/** Every task of the workspace, for the screens that list tasks across notes (the Tasks page, the day and week views, Next up), from the
 *  same store and re-read on the same notice as `useTasksRead`: after a save, all of them show the same tasks in the same render. It
 *  re-reads at once for a new task or a change to a note that has tasks (taskChanges.ts touchesAnyTask), not for every note's autosave.
 *  The status covers any unconfirmed or refused write that can change a task (the same rule as `useTasksRead`, for every note).
 *
 *  ```ts
 *  const { value: tasks } = useWorkspaceTasksRead();
 *  ```
 */
export function useWorkspaceTasksRead(): Read<readonly NodeTask[]> {
  const all = useTaskRows();
  const loaded = useBootstrapped();
  const { online, waiting, waitingEverywhere, everywhereSince } = useWaitingFacts();
  const held = useSyncExternalStore(subscribeRecovery, getRecoveryWrites, getRecoveryWrites);
  useRereadOnTaskChange((change) => touchesAnyTask(change, all ?? NO_TASKS));
  return useMemo(() => {
    const value = all ?? NO_TASKS;
    const status = readStatusOf({ loaded, online, waiting, waitingEverywhere, refused: held.filter((write) => write.rejection), affects: actsOnAnyTasks });
    return { value, status, unconfirmedSince: oldest(waiting.filter(actsOnAnyTasks).map((write) => write.since), everywhereSince) };
  }, [all, loaded, online, waiting, waitingEverywhere, everywhereSince, held]);
}
