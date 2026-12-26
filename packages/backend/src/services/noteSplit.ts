// 「拆成幾則」: a very large note cut into child notes, as ONE operation
// (docs/architecture/proposals/split-large-note-2026-12-05.md). The note's own save is the root event; each child
// note is created inside that event's transaction as its cascade — the same shape as 「變成子筆記」
// (services/blockChildNote.ts), whose pieces this reuses (the locked note the actor may write, a child title no
// other note answers to). So the whole split commits or rolls back together, shows in the note's history as one
// save, and restoring that event (cascade) puts the one note back and trashes the children.
//
// Where the cuts fall and what each text becomes is @onden/markdown noteSplit.ts, the same rule the app's
// preview shows. What this file adds: who may do it, that the note is still the text the person previewed, and
// what a split would break. This first version does not rewrite references: when something points into a place
// of the note (a link to a heading, paragraph or part; a paragraph with its own tags, task or review card; pages
// or a drawing kept beside the text), it refuses with what is in the way (`split_blocked`) and writes nothing.

import { noteNamer, clampNoteTitle } from "@onden/markdown";
import {
  brokenOwnLinks, linksIntoNote, movedParts, noteSplitParts, noteSplitText, splitBlocked, type NoteSplitBy, type NoteSplitKeep, type SplitBlockers,
} from "@onden/markdown/note-split";
import type { ActorCtx } from "../types.js";
import { sha256Hex } from "../utils.js";
import { madeUuid } from "./madeIds.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { updateNode, writtenSave } from "./nodeUpdate.js";
import { createNote } from "./noteCreate.js";
import { BlockChildError, asNames, candidateNotes, freeTitle, standingBlockCount, unwritableDetail, writableNote } from "./blockChildNote.js";
import { keepsEditorStorage } from "./systemAttributes.js";


type SplitInput = {
  workspaceId: string; actor: ActorCtx; noteId: string;
  by: NoteSplitBy; keep: NoteSplitKeep;
  /** SHA-256 (hex) of the text the person previewed: a note that changed since is not cut on a guess. */
  bodyHash: string;
  /** The title of a part without a heading, `{n}` its number: the caller's words (「第 {n} 段」). */
  numberedTitle?: string;
};

type SplitPreview = { parts: Array<{ title: string; lines: number }>; blockers: SplitBlockers };
type SplitResult = {
  /** The note as saved: its contents list (and first part). */
  note: Record<string, unknown>;
  /** The new child notes, in order. */
  childIds: string[];
  /** The root event: restoring it with cascade undoes the split. */
  eventId: string;
};

/** Cut the note as `by` and `keep` say, in one event. Refusals (nothing written) are BlockChildError:
 *  `note_changed` (409) the text is not the one previewed, `nothing_to_split` (422) fewer than two parts,
 *  `split_blocked` (409, with SplitBlockers) something points into a place that would move.
 *
 *  splitNote({ workspaceId, actor, noteId, by: { kind: "heading", level: 2 }, keep: "toc", bodyHash }) */
export function splitNote(input: SplitInput): Promise<SplitResult> {
  return withEventTransaction(input.workspaceId, async () => {
    const plan = await planSplit(input);
    if (splitBlocked(plan.blockers)) throw new BlockChildError("split_blocked", 409, plan.blockers);
    const { actor, note, parts } = plan;
    const moved = movedParts(parts, input.keep);

    // Each child's title: the heading's words or 「第 N 段」, and one that no note the parent can link to answers to
    // (nor an earlier child of this split), so its `[[title]]` in the contents list opens it.
    const titles: string[] = [];
    const taken = new Set<string>();
    for (const [i, part] of moved.entries()) {
      const base = part.title || numbered(input.numberedTitle, i + 1 + (input.keep === "first" ? 1 : 0));
      let title = await freeTitle(input.workspaceId, note, base);
      for (let n = 2; taken.has(title.toLowerCase()); n++) title = await freeTitle(input.workspaceId, note, `${base} (${n})`);
      taken.add(title.toLowerCase());
      titles.push(title);
    }
    const text = noteSplitText(note.markdown, parts, input.keep, titles);

    const childIds: string[] = [];
    const txMeta = { split: { by: input.by, keep: input.keep, parts: moved.length } };
    const saved = writtenSave(await updateNode(input.workspaceId, input.noteId, { markdown: text.parent }, {
      actor, baseMarkdown: note.markdown,
      event: { uiContext: "note.split", txMeta, cascadeLabel: "note.split.cascade", backupPrefix: "NODE_UPDATED" },
      within: async () => {
        // In order, each last among the note's children: the sidebar lists them as the contents list does.
        // A child of a note kept off the site starts kept off too (createNote: siteDefault.ts).
        for (const child of text.children) {
          const created = await createNote({
            id: madeUuid(), actor, workspaceId: input.workspaceId, title: child.title, markdown: child.body, parentId: input.noteId,
            event: { uiContext: "note.split.child", txMeta },
          });
          childIds.push(String(created.node.id));
        }
      },
    }));
    return { note: saved.node, childIds, eventId: saved.eventId };
  });
}

/** What splitNote would do, without writing: the parts and what stands in the way. The same checks, so the preview
 *  and the split cannot disagree about the same text. */
export function previewSplit(input: SplitInput): Promise<SplitPreview> {
  return withEventTransaction(input.workspaceId, async () => {
    const { parts, blockers } = await planSplit(input);
    return { parts: parts.map((p, i) => ({ title: p.title || numbered(input.numberedTitle, i + 1), lines: p.lines })), blockers };
  });
}

function numbered(template: string | undefined, n: number): string {
  const words = (template ?? "Part {n}").replace(/[[\]|#^\\\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return clampNoteTitle(words.includes("{n}") ? words.replace("{n}", String(n)) : `${words} ${n}`, 100);
}

/** The note under the event lock (the actor may write it, it is the previewed text), its parts, and the blockers. */
async function planSplit(input: SplitInput) {
  const { workspaceId, noteId } = input;
  const { actor, note } = await writableNote(input.actor, workspaceId, noteId);
  if (sha256Hex(note.markdown) !== input.bodyHash) throw new BlockChildError("note_changed", 409);
  const parts = noteSplitParts(note.markdown, input.by);
  if (parts.length < 2 || movedParts(parts, input.keep).length === 0) throw new BlockChildError("nothing_to_split", 422);

  const isNote = noteNamer(asNames(note));
  const kept = input.keep === "first" ? parts[0]!.headings : [];
  const names = [note.title, note.slug, ...note.aliases, `onden://node/${note.id}`].filter((n) => n.trim() !== "");
  const linking = (await candidateNotes(workspaceId, note.space_id, [noteId], names))
    .filter((c) => linksIntoNote(c.markdown, isNote, kept) > 0);

  const blockers: SplitBlockers = {
    links: await unwritableDetail(actor, linking),
    own_links: brokenOwnLinks(note.markdown, parts, isNote, input.keep),
    paragraphs: await standingBlockCount(workspaceId, noteId),
    pages: await keepsEditorStorage(noteId),
  };
  return { actor, note, parts, blockers };
}
