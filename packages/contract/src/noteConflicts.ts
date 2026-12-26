// Notes two of a person's devices changed without seeing each other: GET /api/sync/conflicts (backend services/noteConflicts.ts).
// Pure types: the app imports them with `import type`, so nothing here may run.

/** What part of a note the two versions differ in: its text (the body and where its paragraphs are), its title (with the address it gives the note), its place
 *  (parent, order, space), or something else. */
export type NoteConflictPart = "text" | "title" | "place" | "other";

/** An attribute in conflict: the value the note shows and the other versions' values ("" = no value). */
type NoteConflictField = { name: string; shown: string; others: string[] };

/** One readable live note that holds two versions nobody has chosen between.
 *  `shown`: which versions of the note's text this device held when it listed it; keeping sends it back, so a choice stands only for what was listed. */
export type NoteConflict = { note_id: string; title: string; parts: NoteConflictPart[]; shown: string; fields?: NoteConflictField[] };

/** One version of a note waiting beside what the note shows: how the note would read with it (`text`, `title`; null where it does not differ there).
 *  `id` names what the version holds, so it is the same while that is. `drops`: the paragraphs and frontmatter entries on screen (the shown text's and
 *  every version's) that taking this version leaves out. */
export type NoteOtherVersion = { id: string; title: string | null; text: string | null; drops: string[] };

/** GET /api/sync/conflicts/:id: what the note shows and the versions beside it. `keep_drops`, `both_drops`: as `drops`, for keeping what is shown and for
 *  the words of both. `fields`: the attributes in conflict. `versions` is empty when they differ only in parts no text shows (place,
 *  other details) or when there is nothing to choose (`parts` empty). `token` stands for exactly what this answer shows. */
export type NoteConflictView = {
  note_id: string; token: string; parts: NoteConflictPart[]; can_resolve: boolean;
  current: { title: string; text: string }; versions: NoteOtherVersion[];
  keep_drops: string[]; both_drops: string[]; fields?: NoteConflictField[];
};

/** What the person chooses: keep what the note shows, take one version, or have every version's paragraphs. */
export type NoteConflictChoice = "keep" | "both" | { use: string };

/** POST /api/sync/conflicts/:id/resolve. `undo_event_id` is the save that changed the text or title (POST /api/events/:id/restore takes it back);
 *  null when the choice left both as they were. */
export type NoteConflictResolved = { resolved: boolean; undo_event_id: string | null };
