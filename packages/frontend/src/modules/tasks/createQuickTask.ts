// The one place quick-add turns a reading into a saved task: a line of a note.
// A task lives in a note — the note the person named with @, else (in the
// personal space) today's diary (the 日記 module on) or the 任務 note, else (in
// a shared space) that space's own 任務 note — and the server writes the line
// `- [ ] 15:00 title {task}` into it as it makes the task, in one request. A
// clock time given with the day is the time at the start of that line.

import { dayNotes, savedFor, taskWriter, type NewTaskFields } from "../../lib/data";

export type QuickTaskFields = {
  title: string;
  /** YYYY-MM-DD, or null. */
  when_date: string | null;
  /** HH:MM it starts, or null. */
  time: string | null;
  /** HH:MM it ends, later than `time`; absent or null: no end. */
  until?: string | null;
  evening: boolean;
  someday: boolean;
  deadline: string | null;
  /** `<n><d|w|m>` */
  recur: string | null;
  recur_mode: "fixed" | "after";
  /** An instant (ISO 8601), or null: an explicit 「提醒我」. */
  remind_at: string | null;
  /** The note to write the line into (named with @); null = today's diary. */
  note: { id: string; title: string } | null;
  /** The space the task goes to when no note is named (the sheet's 放在). Absent
   *  or the personal space: today's diary / the personal 任務 note. A shared
   *  space: that space's 任務 note (started with its first task). */
  spaceId?: string | null;
};

/** "saved" = it may be told as saved (lib/data savedFor: the server accepted it, or this device's backend did where the
 *  browser promised to keep it); "queued" = durably stored in the offline queue, sent when online; "notKept" = this device's
 *  backend took it in a browser that has not promised to keep it (writeErrors.notKeptMessage). */
export type QuickTaskSaved = "saved" | "queued" | "notKept";

/** The task's id (to change it afterwards), and where the line went: the note's title (empty for an untitled one). */
export type QuickTaskResult = { id: string; saved: QuickTaskSaved; noteTitle: string };

/** The note a task with no named note is written into (dayNotes.openTaskHome:
 *  personal space → today's diary or its 任務 note; a shared space → its 任務
 *  note). Starting it can be refused (the note writer has already said so
 *  once), and on a device that does not know the personal space yet it
 *  refuses with a plain sentence (PersonalSpaceUnknownError): the caller keeps
 *  the typed words. */
async function defaultNote(spaceId: string | null | undefined): Promise<{ id: string; title: string }> {
  const opened = await dayNotes.openTaskHome(spaceId);
  return { id: opened.node.id, title: opened.node.title };
}

/** A reading's fields as the task writer takes them. */
function writerFields(fields: QuickTaskFields): NewTaskFields {
  return {
    when: fields.when_date,
    time: fields.time,
    until: fields.until,
    evening: fields.evening,
    someday: fields.someday,
    deadline: fields.deadline,
    recur: fields.recur,
    recurMode: fields.recur ? fields.recur_mode : undefined,
    remindAt: fields.remind_at,
  };
}

/** A task added under the note `nodeId`: it hangs on that note, and no line is written into its text
 *  (`fields.note` and `fields.spaceId` say where a line goes, so they are not used here). */
export function createQuickTaskUnder(nodeId: string, fields: QuickTaskFields) {
  return taskWriter.create(nodeId, fields.title, writerFields(fields));
}

// The task writer reports a refusal itself, once (a quiet writer would mark the
// failure reported and leave the person without a word), so callers that keep
// their input for a retry need only keep it.
export async function createQuickTask(fields: QuickTaskFields): Promise<QuickTaskResult> {
  const note = fields.note ?? await defaultNote(fields.spaceId);
  const result = await taskWriter.createStandaloneTask(fields.title, { ...writerFields(fields), into: note.id });
  return { id: result.id, saved: savedFor(result) ? "saved" : result.status === "queued" ? "queued" : "notKept", noteTitle: note.title };
}
