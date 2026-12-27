// What a merge did not do as one side had it, told to everybody who reads the note (backend services/moveNotes.ts).
// Pure types: the app imports them with `import type`, so nothing here may run.

/** `moved_twice`: two sides dragged one block to different places, and it stands where the later one put it. `join_lost`: one side joined two paragraphs, the
 *  other had dragged one of them away, and they are not joined. `key` names it: worked out from the texts merged, so it is the same on every device and
 *  stays the same when the merge is saved. `preview`: how the paragraph starts. */
export type MoveNote = { key: string; kind: "moved_twice" | "join_lost"; preview: string };

/** The notes of one note, each once. */
export type NoteMoveNotes = { note_id: string; notes: MoveNote[] };
