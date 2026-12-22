import { writeTargets, type TargetedWrite, type WriteTarget } from "../pendingWriteTargets";

/** The same test for a read's pending status and for taking a saved note's tasks.
 *  Tags, note attributes and graph positions leave task lines alone. Duplicating
 *  a note affects the new note (a separate target), not its source. Keep other
 *  operations, including a split that rewrites the body, on the safe side. */
function affectsTasks({ kind, part }: WriteTarget): boolean {
  return kind === "task" || (kind === "node" && part !== "position" && part !== "duplicate"
    && !part?.startsWith("tags/") && !part?.startsWith("attributes/"));
}

/** A task create names the note even before its task id is in the list. */
export function actsOnNoteTasks(noteId: string, taskIds: ReadonlySet<string>) {
  return (write: TargetedWrite): boolean => writeTargets(write).some(target =>
    affectsTasks(target) && (target.kind === "task" ? taskIds.has(target.id) : target.id === noteId));
}

export function actsOnAnyTasks(write: TargetedWrite): boolean {
  return writeTargets(write).some(affectsTasks);
}
