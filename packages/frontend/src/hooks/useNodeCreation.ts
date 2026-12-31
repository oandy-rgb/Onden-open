import { randomUUID } from "../lib/uuid";
import { boardSpaceId } from "../lib/whiteboardNote";
import { markdownExportUrl, nodeNeedsBody, type Bootstrap, type Canvas, type ContentNode } from "../lib/api";
import { canvasWriter, dayNotes, nodeActions, noteWriter, propertyWriter, drafts, resolveTagPaths, tagWriter, uploadMedia, writeErrors, pins, recovery, PersonalSpaceUnknownError, writeAckMessage } from "../lib/data";
import type { CreateNote, DayNoteSeed } from "../lib/data";
import { addToast, getNode, getSelectedId, getTags, getWorkspaceModules, isOnline } from "../lib/appStore";
import { t } from "../lib/i18n";
import { requestNoteBodyFocus, requestNoteTitleFocus } from "../lib/cardTitleFocus";
import { afterText, holdTyping, lineOf } from "../lib/typingHold";
import { dailyNotesEnabled } from "../lib/dayNode";
import type { CreateEnv, NoteStart } from "../lib/createKinds";
import { moduleFilterFor, openQuickAddTask } from "../modules";
import type { AppMode } from "./useUiMode";
import { untitledTitle } from "../lib/noteLabel";

// Quick-create rail: every flow creates through the note writer, so the note is
// in the store and local mirror at once (no refresh), uses a client id that is
// also its Idempotency-Key, and is reported once by the writer on failure. A
// typed note (handwriting, PDF) is created WITH the attribute that gives it its
// kind — one request, so it can never exist as a plain note.
async function createNote(input: CreateNote): Promise<string> {
  const { node } = await noteWriter.create({ id: randomUUID(), ...input });
  return node.id;
}
const reportFailure = (error: unknown) => writeErrors.report(error, addToast);

/** Where the words typed before a new note opened go when its place on screen cannot take them (lib/typingHold). */
function keepWords(words: string, why: "refused" | "left"): () => void {
  const copy = recovery.keepNewNoteWords(lineOf(words), why);
  copy.saved.catch(reportFailure);
  return () => { void copy.drop().catch(reportFailure); };
}
const typedTitle = {
  save: (id: string, words: string) => { void noteWriter.patch(id, { title: lineOf(words) }).catch(() => {}); }, // the writer reports
  keep: keepWords,
};
const typedBody = {
  save: (id: string, words: string) => {
    void drafts.beginSession(id).edit((body) => body + afterText(body, words)).then((result) => {
      if (result === "missing") keepWords(words, "left"); // "refused": the writer has reported and kept it
    });
  },
  keep: keepWords,
};

// The create list (lib/createKinds) is not in the boot JS: it starts loading when this file does, right after the first
// screen, and lib/offlineWarmup keeps it for offline. Once here, `create` runs a kind without waiting, so a kind that opens the
// file picker opens it inside the click (a browser may refuse a picker opened after a wait); only a create in the moment
// before it has arrived waits for it.
let createList: typeof import("../lib/createKinds") | null = null;
const loadCreateList = () => import("../lib/createKinds").then((list) => (createList = list));
void loadCreateList().catch(() => {});
/** Nothing written in it yet (a slim row whose body is not loaded is not blank). */
const isBlankNote = (node: ContentNode) => !nodeNeedsBody(node) && !(node.markdown ?? "").trim();

// A1 of the BuilderApp decomposition: the node-creation / quick-create / upload
// / pointer handlers, lifted out of the BuilderApp god-component verbatim. Pure
// behaviour move — no logic change. BuilderApp threads its data/dialog/selection
// state in; the hook returns the handlers it used to define inline.

type Params = {
  data: Bootstrap;
  /** The raw create from useAppData (BuilderApp's `_createNode`). */
  createNodeRaw: (title: string, kind: "markdown", count: number, parentId?: string | null, spaceId?: string | null) => Promise<ContentNode | null>;
  refresh: () => Promise<void> | void;

  // useCreateDialog state
  draftTitle: string;
  setCreateOpen: (open: boolean) => void;

  // canvas + selection (addToActiveCanvas moves to useCanvasActions in A2)
  activeCanvas: Canvas | null;
  /** Puts a NEW note made in the open board's space on it (no audience reminder: everybody who
   *  sees the board sees the note). Never called with a note from another space. */
  addToActiveCanvas: (nodeId: string) => Promise<void>;
  setSelectedId: (id: string | null) => void;
  setMode: (mode: AppMode) => void;
  /** Opens a note from navigation (also leaves a board that is not it). */
  openNote: (id: string) => void;
  /** Opens a tag just created (its page, like the tag panel's ＋). */
  openNewTag: (id: string) => void;
};

/** `parentId`: file the new note (or tag) under it (absent/null: top level).
 *  `spaceId`: the space a top-level note goes in (absent: the personal space);
 *  ignored under a parent, which keeps its own space, and for a tag.
 *  `templateId`: with kind "template", which note template to stamp.
 *  `name`: with a `named` kind (tag), the name it is made with.
 *  `start`: with the note kind, how it starts (lib/createKinds NOTE_STARTS; absent: its text). */
export type CreateOptions = { parentId?: string | null; spaceId?: string | null; templateId?: string; name?: string; start?: NoteStart };
export type CreateFn = (kind: string, options?: CreateOptions) => Promise<string | null>;

export function useNodeCreation({
  data,
  createNodeRaw,
  refresh,
  draftTitle,
  setCreateOpen,
  activeCanvas,
  addToActiveCanvas,
  setSelectedId,
  setMode,
  openNote,
  openNewTag,
}: Params) {
  async function createNode() {
    await createNodeRaw(draftTitle, "markdown", data.nodes.length);
    setCreateOpen(false);
  }

  /** The palette's 「建立筆記：…」: the name is the title, so what is typed before the note opens goes to its body.
   *  Resolves the new note's id (the caller opens it), or null when it was refused (already reported). */
  async function createNamed(title: string): Promise<string | null> {
    const typing = holdTyping(typedBody);
    const node = await createNodeRaw(title, "markdown", data.nodes.length);
    if (!node) { typing.notCreated(); return null; }
    if (typing.created(node.id)) requestNoteBodyFocus(node.id);
    return node.id;
  }

  // The one create entry (lib/createKinds lists the kinds): every "new …" in
  // the sidebar, a note's 「在裡面新增」 menu, the palette and the welcome page
  // comes here. Resolves the new note's id, or null when nothing was made
  // (cancelled picker/prompt, a refusal — already reported — or a module
  // dialog that opens its note itself). The new note is selected; a plain
  // note also takes its title. A top-level note made in the open board's space joins the board.
  async function create(kind: string, { parentId = null, spaceId: requestedSpaceId = null, templateId, name, start }: CreateOptions = {}): Promise<string | null> {
    // A top-level note made while a board is open is made in the board's space, so everybody who sees
    // the board sees its card (a note placed on it from elsewhere is lib/boardCardAudience's reminder).
    const boardSpace = boardSpaceId(data.nodes, activeCanvas?.id);
    const spaceId = parentId || kind === "tag" ? null : requestedSpaceId ?? boardSpace;
    // An entry that names another space (a space's ＋ in the sidebar, the create sheet's 放在) makes the
    // note there, and it is not put on the board: a card is a pointer that the board's own people
    // would get from a space they may not share. The person stays on the board; the notice opens the note.
    // A tag's board has no space (its cards are the tag's members from any space): it takes every new note.
    const joinsBoard = !parentId && !!activeCanvas && (boardSpace === null || spaceId === boardSpace);
    // A board and a bookmark are made by endpoints that take a space, not a parent: under a parent they
    // are made in the parent's space and then filed (placeUnderParent), since a note and its parent share
    // a space. Made in the default space instead, the filing is refused whenever the parent is elsewhere.
    const placedSpaceId = parentId ? getNode(parentId)?.space_id ?? null : spaceId;
    const env: CreateEnv = {
      parentId,
      createPlainNote: () => createNodeRaw(untitledTitle(), "markdown", data.nodes.length, parentId, spaceId),
      createNote: (input) => createNote(parentId ? { ...input, parent_id: parentId } : spaceId ? { ...input, space_id: spaceId } : input),
      pickAndUpload,
      notify: (message) => addToast(message, "info"),
      placeUnderParent: async (id) => {
        if (!parentId) return;
        await refresh();
        await nodeActions.assignToGroup(id, parentId);
      },
      createTag: async () => {
        const tagName = name?.trim();
        if (!tagName) return null;
        const { id, queued } = await tagWriter.create(tagName, { parentId });
        if (queued) addToast(writeErrors.queuedMessage(), "info");
        return id;
      },
      createCanvas: async () => (await canvasWriter.create(t("Untitled canvas"), placedSpaceId ? { spaceId: placedSpaceId } : {})).id,
      openNote,
      openQuickAddTask: () => {
        const open = getNode(getSelectedId());
        openQuickAddTask(open ? { id: open.id, title: open.title, spaceId: open.space_id } : undefined);
      },
    };
    // What is typed until the new note is there is held for it (not for a note that stays on the board): a text note's
    // title, or the body of a note made from a template.
    const textNote = kind === "note" && (start ?? "text") === "text";
    const typing = (textNote || kind === "template") && (!activeCanvas || parentId)
      ? holdTyping(textNote ? typedTitle : typedBody) : null;
    const openForTyping = (noteId: string) => {
      if (textNote) requestNoteTitleFocus(noteId);
      else if (kind === "template") requestNoteBodyFocus(noteId);
    };
    try {
      let id: string | null;
      if (kind === "template") {
        // The day template may only open today's note (it has text already): that note is the one typed into.
        id = templateId ? await createTemplateNote(templateId, parentId, spaceId, (todayId) => {
          if (typing?.created(todayId)) requestNoteBodyFocus(todayId);
        }) : null;
      } else {
        const { createKindsFor } = createList ?? await loadCreateList();
        const entry = createKindsFor(moduleFilterFor(getWorkspaceModules())).find((k) => k.id === kind);
        id = entry ? await entry.run(env, start) : null;
      }
      if (!id) { typing?.notCreated(); return null; }
      if (kind === "tag") { openNewTag(id); return id; }
      if (joinsBoard) await addToActiveCanvas(id);
      // A newer creation has the screen: this note is made, and its words are saved as its title, without opening it.
      if (typing && !typing.created(id)) return id;
      openForTyping(id);
      // openNote also moves a phone or narrow tablet from the list into the
      // note; a note that joined the open board stays on the board.
      if (joinsBoard) { setSelectedId(id); setMode("notes"); }
      else if (activeCanvas && !parentId) {
        addToast(t("This note is in another space than the board, so it was not put on the board."), "info", { label: t("Open the new note"), onClick: () => openNote(id) });
      } else openNote(id);
      return id;
    } catch (error) {
      typing?.notCreated();
      reportFailure(error);
      return null;
    }
  }

  // Opens (or starts) today's day note (lib/data/dayNotes.ts — one note per
  // person and date, offline too) and focuses it. Returns the node id so
  // callers (e.g. the home mood picker) can act on today's note without a
  // second lookup; returns null only when starting it failed (already reported).
  // With daily notes off (日記 not imported) it does nothing: ⌘⇧D, the
  // palette and the landing all come through here.
  // `announce: false` is for the app opening on its own (useLandingNote): the person did nothing,
  // so a 「已建立」 note would be noise. Anything they pressed announces.
  // `stillWanted`: asked once today's note is found or started, which can take a while (starting it
  // may wait for the spaces list); false leaves the screen as it is and resolves null. The landing
  // passes it so that a note the person (or a link) opened meanwhile is not taken over.
  async function openDailyNote(options?: { announce?: boolean; stillWanted?: () => boolean }): Promise<string | null> {
    if (!dailyNotesEnabled()) return null;
    // A refusal was already reported by the note writer; a device that does not know the person's own
    // space yet says so here (even on the app's own landing): nothing was started.
    const opened = await dayNotes.openToday().catch((error: unknown) => {
      if (error instanceof PersonalSpaceUnknownError) writeErrors.report(error, addToast);
      return null;
    });
    if (!opened || options?.stillWanted?.() === false) return null;
    if (opened.created && options?.announce !== false) {
      const title = opened.node.title;
      addToast(writeAckMessage(opened, t('"{title}" created', { title }), t('"{title}" saved locally', { title })));
    }
    setSelectedId(opened.node.id);
    setMode("notes");
    return opened.node.id;
  }

  // Markdown export — backend streams every non-hidden node into a single
  // zip. We trigger the download via a hidden anchor so the browser's
  // native progress UI handles large workspaces.
  function exportMarkdown() {
    const url = markdownExportUrl();
    const a = document.createElement("a");
    a.href = url;
    a.download = "onden-export.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // Opens a file picker for the given MIME group, uploads the chosen file to
  // /api/media, then runs `afterUpload` (which creates the note). A cancelled
  // picker (the `cancel` event, or a change with no file) creates nothing.
  // Resolves the id `afterUpload` made, or null.
  function pickAndUpload(
    accept: string,
    afterUpload: (file: File, upload: () => Promise<string>) => Promise<string>,
  ): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = accept;
      input.style.display = "none";
      document.body.appendChild(input);
      const done = (id: string | null) => { input.remove(); resolve(id); };
      input.addEventListener("cancel", () => done(null));
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) { done(null); return; }
        try {
          done(await afterUpload(file, () => uploadMedia(file)));
        } catch (error) {
          reportFailure(error);
          done(null);
        }
      };
      input.click();
    });
  }
  // Symlink-style pointer clone — adds a /api/pointers row that makes
  // the target note appear under another parent in the sidebar tree. The
  // parent comes from the pin picker (ContextMenu → MoveToDialog "pin",
  // lib/data placementCandidates): always a note, never the top level.
  async function createPointer(targetId: string, parentId: string) {
    try {
      await pins.pin(targetId, parentId);
      await refresh();
    } catch {
      // pins.pin reported it.
    }
  }

  async function deletePointer(pointerId: string) {
    try {
      await pins.unpin(pointerId);
      await refresh();
    } catch {
      // pins.unpin reported it.
    }
  }

  // The day template's scaffold on today's note: started with it when there is
  // none, or stamped onto it when it is still empty (one write per part, each
  // through its writer; a refusal stops and is reported, nothing is retried).
  async function stampToday(seed: DayNoteSeed): Promise<string> {
    const opened = await dayNotes.openToday({ create: seed });
    const { node } = opened!;
    if (!opened!.created && isBlankNote(node)) {
      // Based on the blank body just checked: a line someone wrote meanwhile
      // (another device) merges in instead of being stamped over (D87).
      await noteWriter.patch(node.id, { markdown: seed.markdown }, { baseMarkdown: node.markdown ?? "" });
      for (const tagId of seed.tagIds ?? []) await tagWriter.apply(node.id, tagId);
      for (const a of seed.attributes ?? []) await propertyWriter.set(node.id, a.key, a.value);
    }
    return node.id;
  }

  // Palette / slash → "New from template": stamp a scaffold into a fresh node.
  // Default tags are resolved first (/api/tags/resolve-path is find-or-create,
  // so the first use of e.g. #meeting mints the tag; offline, an existing tag is
  // found in the local catalog — lib/data/tagPaths.ts); the note is then
  // created WITH its tags and default attributes in one request (queued
  // offline), so a refusal leaves no half-stamped note. A tag that cannot be
  // resolved (offline and not yet created, or refused) is never dropped: it is
  // kept in the body as #text and named.
  // Title/body/attribute placeholders ({date}/{datetime}) are resolved by
  // instantiateTemplate; fitTemplateToTags then leaves the scaffold to a tag
  // that stamps its own (template children) and fills the tags' fields.
  // A day template (the "Daily note") does not mint a note: it opens today's
  // note (lib/data/dayNotes.ts) and stamps its scaffold only onto an empty
  // one — today's note may already hold a capture or an agenda task, and a
  // second note titled with today's date is never made.
  async function createTemplateNote(templateId: string, parentId: string | null, spaceId: string | null, openedToday: (noteId: string) => void): Promise<string | null> {
    // The template catalog loads on the first template note (the palette and the editor use it too).
    const { fitTemplateToTags, getNoteTemplate, instantiateTemplate } = await import("../lib/noteTemplates");
    const tpl = getNoteTemplate(templateId);
    if (!tpl) return null;
    const inst = instantiateTemplate(tpl);
    const { title, tags } = inst;
    // The day template is not offered while daily notes are off; a stale
    // palette entry does nothing.
    if (tpl.day && !dailyNotesEnabled()) return null;
    if (tpl.day) {
      // Today's note already has content: open it as it is (no scaffold, and
      // no tag minted for a scaffold that is not applied).
      const today = await dayNotes.openToday({ create: false });
      if (today && !isBlankNote(today.node)) {
        setSelectedId(today.node.id);
        setMode("notes");
        openedToday(today.node.id);
        return null;
      }
    }
    const { resolved, unresolved } = await resolveTagPaths(tags, { tags: data.tags, online: isOnline() });
    // A tag that stamps its own scaffold (template children) gets the body's
    // place; its declared fields take the template's values (D69).
    // The live catalog: resolving may have refetched it.
    const catalog = getTags();
    const { body, attributes } = fitTemplateToTags(inst, catalog.filter((tag) => resolved.some((r) => r.id === tag.id)));
    const kept = unresolved.map((path) => `#${path}`).join(" ");
    const markdown = kept ? `${body.trimEnd()}${body.trim() ? "\n\n" : ""}${kept}\n` : body;
    const seed = { markdown, tagIds: resolved.map((r) => r.id), attributes: attributes.map((a) => ({ key: a.key, value: a.value })) };
    // Today's note is the day template's one note: it is never filed elsewhere.
    const id = tpl.day ? await stampToday(seed) : await createNote({ title, ...seed, ...(parentId ? { parent_id: parentId } : spaceId ? { space_id: spaceId } : {}) });
    if (kept) {
      addToast(t("Created from the template. These tags could not be applied yet and were kept in the note as text: {items}", { items: kept }), "error");
    }
    return id;
  }

  return {
    createNode,
    createNamed,
    create,
    openDailyNote,
    exportMarkdown,
    createPointer,
    deletePointer,
  };
}
