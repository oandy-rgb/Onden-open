// What ticking the box on a note line may finish, asked by both ways a tick arrives: the note's text saved with the box
// ticked (blockTasks.ts) and the drawn box, which writes the task itself (update.ts, `line_box`).
import { dayNoteDate } from "@onden/markdown";
import { shownTaskTimes } from "@onden/markdown/task-spans";
import { spanNow } from "../../localDay.js";

/** Finishing a repeating task moves its line to the next occurrence, whose box is empty again, on a day still to come.
 *  In a journal (an old one gets reread) that box does not finish it, so ticking the same box twice finishes one only. */
export function awaitsItsDay(
  note: { title?: string | null; slug?: string | null }, task: { recur: string | null; when_date: string | null; times?: string | null }, today: string,
): boolean {
  const when = task.times ? shownTaskTimes({ when: task.when_date, time: null, until: null, times: task.times }, spanNow()).when : task.when_date;
  return dayNoteDate({ title: note.title ?? undefined, slug: note.slug ?? undefined }) !== null
    && task.recur !== null && when !== null && when > today;
}
