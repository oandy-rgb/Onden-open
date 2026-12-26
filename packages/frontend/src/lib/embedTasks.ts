import { runBackgroundWrite, taskWriter } from "./data";

/** The checkbox of an embedded task (`![[task]]`), and of a task line in the editor (lib/editorCheckboxes.ts): the ordinary task write, so it
 *  queues offline like any other. */
export function setEmbeddedTaskDone(taskId: string, done: boolean): void {
  void taskWriter.patch(taskId, { status: done ? "done" : "todo" });
}

/** The box drawn on a task's note line (editor, preview, board card). Marked as such: the server does not let it finish a
 *  journal line's repeating task before its day, so pressing the same box twice finishes one occurrence only. */
export function setLineTaskDone(taskId: string, done: boolean): void {
  runBackgroundWrite(taskWriter.patch(taskId, { status: done ? "done" : "todo" }, undefined, { lineBox: true })); // a refusal is told to the person
}
