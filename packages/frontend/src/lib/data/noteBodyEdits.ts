// Small edits at a known place of a note's text, made from outside its editor: add a block at the end, or take one block
// out. Every excerpt is written here (appendExcerpt: an RSS passage, a passage of a PDF page in the note), and every
// block appended from a reading or page view (appendToNote: a quote's embed, a quoted area of a page). The format is
// @onden/markdown excerpt.ts; the write is the normal note writer — optimistic, mirrored, sent or durably queued offline.
//
// Nothing here overwrites: the write carries the body as it was read (`baseMarkdown`), so the server's three-way merge
// keeps edits made elsewhere meanwhile (docs/architecture/note-writes.md). Each result's `undo` puts back exactly what
// was changed — again through the merge — and nothing else; it is one undo step.
//
// Loaded on first use (lib/data index: noteBodyEdits); lib/offlineWarmup keeps it for offline.

import { appendedBody, excerptBlock, type ExcerptSource } from "@onden/markdown";
import { getNode } from "../appStore";
import { t } from "../i18n";
import { untitledTitle } from "../noteLabel";
import { noteWriter } from "./domainWriters";
import { reads } from "./reads";
import { nodeNeedsBody } from "./slimRow";
import { WriteActionError } from "./writeErrors";

/** `status`: "accepted" by the server (or this device's backend), "queued" durably saved on this device (it syncs later). `undo` puts the
 *  text back: true when it did, false when what was changed is no longer there to undo (edited away). */
export type BodyEditResult = { status: "accepted" | "queued"; undo: () => Promise<boolean> };

/** A note's current body: the store's copy, or the server's when the store holds a slim row without one. */
async function bodyOf(noteId: string): Promise<string> {
  const node = getNode(noteId);
  if (!node) throw new WriteActionError(t("This note is no longer available. Keep your draft and reopen the note."));
  if (!nodeNeedsBody(node)) return node.markdown ?? "";
  try {
    return (await reads.notes.full(noteId)).markdown ?? "";
  } catch {
    // Changing a body this device does not have could overwrite it.
    throw new WriteActionError(t("Connect to add to this note: its text is not on this device yet."));
  }
}

const statusOf = (res: { status: string }): BodyEditResult["status"] => (res.status === "queued" ? "queued" : "accepted");

/** Append `block` to the end of note `noteId` (`block` may be made from the body being appended to). Throws (already
 *  reported by the writer, or a WriteActionError for the caller to show) when refused. */
export async function appendToNote(noteId: string, block: string | ((base: string) => string)): Promise<BodyEditResult> {
  const base = await bodyOf(noteId);
  const next = appendedBody(base, typeof block === "string" ? block : block(base));
  // What the append put after the note's last text, and the trailing whitespace it replaced (undo puts that back, so
  // the body is as before).
  const kept = base.replace(/\s+$/, "");
  const added = next.slice(kept.length);
  const tail = base.slice(kept.length);
  const res = await noteWriter.patch(noteId, { markdown: next }, { baseMarkdown: base });
  return {
    status: statusOf(res),
    undo: async () => {
      const now = await bodyOf(noteId);
      const at = now.lastIndexOf(added);
      if (at < 0) return false;
      await noteWriter.patch(noteId, { markdown: now.slice(0, at) + tail + now.slice(at + added.length) }, { baseMarkdown: now });
      return true;
    },
  };
}

/** A passage written as an excerpt (a quote with its source link: @onden/markdown excerptBlock), appended to note
 *  `noteId`. The one writer of excerpts in the app (test/guards/excerpts.guard.test.ts). */
export function appendExcerpt(noteId: string, quote: { exact: string; prefix?: string; suffix?: string }, source: ExcerptSource): Promise<BodyEditResult> {
  return appendToNote(noteId, excerptBlock(quote, source, untitledTitle()));
}

/** Take the block `text` that was at `[from, to)` of note `noteId`'s body (as the caller read it) out of the note, with
 *  the blank line that separated it. Where the text moved since (an edit above it), it is found again; when it is no
 *  longer there, a WriteActionError says so and nothing is written. */
export async function cutFromNote(noteId: string, block: { from: number; to: number; text: string }): Promise<BodyEditResult> {
  const base = await bodyOf(noteId);
  const at = base.slice(block.from, block.to) === block.text ? block.from : base.indexOf(block.text);
  if (at < 0 || !block.text) throw new WriteActionError(t("That part has changed since. Look at the note and try again."));
  // The block and the line break(s) after it; at the end of the note, the ones before it.
  let from = at, to = at + block.text.length;
  const after = /^\n*/.exec(base.slice(to))![0];
  if (to + after.length < base.length) to += after.length;
  else from -= /\n*$/.exec(base.slice(0, from))![0].length;
  const removed = base.slice(from, to);
  const res = await noteWriter.patch(noteId, { markdown: base.slice(0, from) + base.slice(to) }, { baseMarkdown: base });
  return {
    status: statusOf(res),
    undo: async () => {
      const now = await bodyOf(noteId);
      // Back where it was, unless the text around it changed: then at the end of the note.
      const place = now.slice(0, from) === base.slice(0, from) ? from : now.length;
      await noteWriter.patch(noteId, { markdown: now.slice(0, place) + removed + now.slice(place) }, { baseMarkdown: now });
      return true;
    },
  };
}
