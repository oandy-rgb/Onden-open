// The one list of what a person can create from the UI, and how each kind is
// made. The sidebar "+" menu, a note's 「在裡面新增」 submenu and the command
// palette read it; `create` in hooks/useNodeCreation runs it:
//
//   create("upload", { parentId })   // a note from a chosen file under `parentId` (null/absent: top level)
//   create("note", { start: "handwriting" })   // a note that opens on its 「手寫」 tab
//
// A note is one kind with three ways to start (`NOTE_STARTS`: 文字 · 手寫 · 白板), each surface drawing them from
// `kind.starts` as buttons of one row; the empty note pane draws them too (components/NewNoteChoices). All three go
// through the note kind's one `run`, which takes the start as its only parameter.
//
// A built-in kind that belongs to a module (the board) names it in `module`
// and is listed only while that module is imported. A `named` kind (a tag) needs
// its name before it exists, goes under a tag, and is the owner's; only the
// create sheet (components/CreateSheet) lists it.
import { makeNoteFromFile, NEW_NOTE_ACCEPT } from "./fileIntake";
import { FileText, LayoutDashboard, Hash, ListChecks, Pencil, Upload, type LucideIcon } from "lucide-react";
import type { ContentNode } from "./api";
import type { CreateNote } from "./data";
import { dictionariesReady, t } from "./i18n";
import type { ModuleFilter } from "../modules";
// Loading the registry is what supplies the shell features read below
// (shellFeatureModule); a type-only import is erased by the build.
import "../modules";
import { shellFeatureModule } from "./shellFeatures";

/** What a kind's `run` may use; `parentId` is already applied by `createNote`. */
export type CreateEnv = {
  parentId: string | null;
  /** A plain note named 「未命名」; null when the writer refused (reported). */
  createPlainNote: () => Promise<ContentNode | null>;
  createNote: (input: CreateNote) => Promise<string>;
  /** Null when the person cancels the picker: nothing is uploaded or created. */
  pickAndUpload: (accept: string, afterUpload: (file: File, upload: () => Promise<string>) => Promise<string>) => Promise<string | null>;
  /** A plain message to the person (a toast). */
  notify: (message: string) => void;
  /** For a note the server made on its own: file it under `parentId`. */
  placeUnderParent: (id: string) => Promise<void>;
  /** A tag named by the caller, under `parentId` (a tag); null when refused (reported). */
  createTag: () => Promise<string | null>;
  /** A new untitled board (a note of its own), made on this device first; its id. */
  createCanvas: () => Promise<string>;
  openNote: (id: string) => void;
  /** Opens the quick-add task sheet (the open note and its space are where it starts); nothing is made here. */
  openQuickAddTask: () => void;
};

/** How a new note starts: on its text, on a handwriting page (its 「手寫」 tab), or as a board. */
export type NoteStart = "text" | "handwriting" | "canvas";

type NoteStartChoice = {
  start: NoteStart;
  /** An i18n key. */
  label: string;
  Icon: LucideIcon;
  /** Listed only while this module is imported. */
  module?: string;
};

/** The note kind's starts, in the order every surface shows them. */
const NOTE_STARTS: readonly NoteStartChoice[] = [
  { start: "text", label: "Text", Icon: FileText },
  { start: "handwriting", label: "Handwriting", Icon: Pencil },
  { start: "canvas", label: "Canvas", Icon: LayoutDashboard, module: shellFeatureModule("whiteboard") },
];

export type CreateKind = {
  id: string;
  /** An i18n key. */
  label: string;
  Icon: LucideIcon;
  /** Everything but a plain note uploads or fetches; offline it is disabled. */
  needsServer: boolean;
  /** Listed only while this module is imported. */
  module?: string;
  /** Can be made under another note (false: a tag). */
  placeable: boolean;
  /** Named before it is made, and made under a tag: the sheet asks for the
   *  name, the owner only (a tag is workspace-wide). */
  named?: boolean;
  /** Offered where there is no note to show (components/NewNoteChoices: the empty note pane, an empty notes list). */
  inEmptyState?: true;
  /** The ways this kind starts (the note kind: 文字 · 手寫 · 白板), shown as buttons of one row; `run` takes the one chosen. */
  starts?: readonly NoteStartChoice[];
  /** Where the result is: the new note's id, or null (cancelled, refused, or
   *  a dialog that opens the note itself). `start`: one of `starts` (absent: the first). */
  run: (env: CreateEnv, start?: NoteStart) => Promise<string | null>;
};

/** A new note that is handwriting, to hand to the note writer: @onden/markdown's pagedNoteShape with one blank page, its key
 *  minted (never the older notebook's `page`), the tab named in the creator's language (as the tab row's 「＋」 names a 手寫 tab),
 *  「內容」 hidden until the person adds it back. No `ink_data`: the older notebook shape is only read, never made. */
export async function handwrittenNote(title: string): Promise<Pick<CreateNote, "title" | "markdown" | "attributes" | "views">> {
  // The page-list code loads on use, not with the app's first screen (lib/offlineWarmup keeps it for offline). Names are in
  // the dictionary that loads after boot, so a note made right after opening the app waits for it too.
  const [{ insertBlankPage, pagedNoteShape }] = await Promise.all([import("@onden/markdown/note-pages"), dictionariesReady().catch(() => {})]);
  const { pages } = insertBlankPage({ version: 1, runs: [] }, "end")!;
  const { attributes, tabs } = pagedNoteShape({ tabName: t("Handwriting"), pages, showContent: false });
  return { title, markdown: "", attributes, views: tabs };
}

/** A new note that starts on `start`. Every start is made on this device first and queued offline like a plain note:
 *  a handwritten note is `handwrittenNote` (its pages and tabs in the one create request); a board is the canvas writer's board
 *  note. */
async function createNoteStartingOn(env: CreateEnv, start: NoteStart): Promise<string | null> {
  if (start === "handwriting") {
    await dictionariesReady().catch(() => {});
    return env.createNote(await handwrittenNote(t("Handwritten note")));
  }
  if (start === "canvas") {
    const id = await env.createCanvas();
    await env.placeUnderParent(id);
    return id;
  }
  return (await env.createPlainNote())?.id ?? null;
}

export const BUILTIN_CREATE_KINDS: readonly CreateKind[] = [
  {
    // Starting as handwriting or a board is the same note kind (NOTE_STARTS), not a kind of its own.
    id: "note", label: "Note", Icon: FileText, needsServer: false, placeable: true, starts: NOTE_STARTS, inEmptyState: true,
    run: (env, start = "text") => createNoteStartingOn(env, start),
  },
  {
    // Named first: tag names are unique under a parent, so there is no 未命名 tag.
    id: "tag", label: "Tag", Icon: Hash, needsServer: false, placeable: false, named: true,
    run: (env) => env.createTag(),
  },
  {
    // A task is made in the quick-add sheet (one line, read as it is typed), not in a form here.
    id: "task", label: "Task", Icon: ListChecks, needsServer: false, placeable: false, module: shellFeatureModule("tasks"),
    run: async (env) => { env.openQuickAddTask(); return null; },
  },
  {
    // One picker for what the server takes as a file; what is made follows the
    // chosen file's kind. A PDF becomes a note whose pages are the file, opening
    // on its 「PDF」 tab (lib/pdf/pdfNote). An image, audio or video page is titled by the file name and its
    // body is the media address (the renderers draw it inline, as a player for
    // audio/video), to annotate below.
    id: "upload", label: "Upload a file", Icon: Upload, needsServer: true, placeable: true, inEmptyState: true,
    run: (env) => env.pickAndUpload(NEW_NOTE_ACCEPT, (file, upload) =>
      // lib/fileIntake: what each kind of file becomes is defined there, for every entry.
      makeNoteFromFile(file, { upload, create: env.createNote, notify: env.notify })),
  },
];

/** Every kind the person can create now: the built-in ones whose module (if
 *  any) is imported, each with the starts whose module is imported (the board's
 *  button is gone while the whiteboard is off). A module's own add dialogs are
 *  not here: they open from its tag page and the palette (modules `dialogEntry`). */
export function createKindsFor(isImported: ModuleFilter): CreateKind[] {
  const on = (item: { module?: string }) => !item.module || isImported(item.module);
  return BUILTIN_CREATE_KINDS.filter(on).map((kind) => (kind.starts ? { ...kind, starts: kind.starts.filter(on) } : kind));
}
