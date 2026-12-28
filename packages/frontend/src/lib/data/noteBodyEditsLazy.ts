// noteBodyEdits.ts, loaded the first time one of its edits is asked for (loadedOnFirstUse): no view that appends to a note
// from outside its editor is on the boot path. lib/offlineWarmup fetches it ahead (loadNoteBodyEdits), so a first edit made
// offline still queues.
import { loadedOnFirstUse } from "../loadedOnFirstUse";

type NoteBodyEdits = typeof import("./noteBodyEdits");
const load = () => import("./noteBodyEdits");

export const noteBodyEdits = loadedOnFirstUse<Pick<NoteBodyEdits, "appendToNote" | "appendExcerpt" | "cutFromNote">>(load, ["appendToNote", "appendExcerpt", "cutFromNote"]);
export const loadNoteBodyEdits = (): Promise<unknown> => load();
