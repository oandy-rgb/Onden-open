// Notes two of a person's devices changed without seeing each other: GET /api/sync/conflicts (backend services/noteConflicts.ts).
// Pure types: the app imports them with `import type`, so nothing here may run.

/** What part of a note the two versions differ in: its text (the body and where its paragraphs are), its title (with the address it gives the note), its place
 *  (parent, order, space), or something else. */
export type NoteConflictPart = "text" | "title" | "place" | "other";

/** One readable live note that holds two versions nobody has chosen between. */
export type NoteConflict = { note_id: string; title: string; parts: NoteConflictPart[] };
