// Which paragraphs of a note a person is typing in right now: the one question an AI's direct write asks before it changes
// a paragraph (services/aiBesidePeople.ts; issue #3863). Two things know:
//
//   recent saves    every person's save that reached this server in the last RECENT_TYPING_MS, whatever page or app made it
//   live rooms      where a person's caret is, and what was typed and not stored yet (modules/collab registers itself)
//
// Both are this server process's memory and nothing else: after a restart, or for typing that has not reached this server (a
// device that has not synced, the first seconds before an editor's first save without a room), nobody is typing. The AI's write
// is then an ordinary three-way save, which keeps every word.

import { alignParagraphs, pairParagraphs, splitParagraphs } from "@onden/markdown";
import { afterCommit } from "../spine/txHooks.js";
import { onBeforePoolEnd } from "../dbClose.js";

/** A person who saved a change to a paragraph this recently is still at it (an editor saves at least every few seconds while typing). */
const RECENT_TYPING_MS = 30_000;
const SAVES_KEPT_PER_NOTE = 24;
/** Bodies held for all notes together; past it the oldest notes are forgotten. */
const CHARS_KEPT = 8_000_000;

/** A version of a note and the paragraphs of it (indexes into splitParagraphs(text)) that someone is typing in. `joinedAbove`: those whose
 *  paragraph now begins higher up, in words not stored yet: nothing may be put between. */
export type TypingAt = { text: string; paragraphs: readonly number[]; joinedAbove?: readonly number[] };
/** The same, of the note as it is now. */
export type BusyParagraphs = { typed: ReadonlySet<number>; joinedAbove: ReadonlySet<number> };
type Source = (workspaceId: string, noteId: string) => readonly TypingAt[];

const sources = new Set<Source>();
export function registerTypingSource(source: Source): void {
  sources.add(source);
}

/** The paragraphs of `after` that `before` does not have as they are: added or changed. */
export function paragraphsChanged(before: string, after: string): number[] {
  const newer = splitParagraphs(after);
  const index = new Map(newer.map((p, i) => [p, i]));
  return alignParagraphs(splitParagraphs(before), newer).flatMap((row) => (row.kind === "added" || row.kind === "changed" ? [index.get(row.new)!] : []));
}

type Save = { at: number; before: string; after: string; /** paragraphsChanged of the two, worked out when first asked. */ changed?: number[] };
const saves = new Map<string, Save[]>();
let held = 0;
const sizeOf = (s: Save) => s.before.length + s.after.length;

function forget(key: string): void {
  for (const s of saves.get(key) ?? []) held -= sizeOf(s);
  saves.delete(key);
}

function keep(key: string, save: Save): void {
  const list = saves.get(key) ?? [];
  list.push(save);
  held += sizeOf(save);
  while (list.length > SAVES_KEPT_PER_NOTE || (list.length > 1 && list.reduce((n, s) => n + sizeOf(s), 0) > CHARS_KEPT)) held -= sizeOf(list.shift()!);
  // (put back last: the map's order is how long ago each note was typed in)
  saves.delete(key);
  saves.set(key, list);
  while (held > CHARS_KEPT && saves.size > 1) forget(saves.keys().next().value!);
}

/** A person's save of a note. Call inside the write's transaction: it counts once that commits. */
export function personSaved(workspaceId: string, noteId: string, before: string | null, after: string): void {
  if (before === null || before === after) return;
  afterCommit(() => keep(`${workspaceId}/${noteId}`, { at: Date.now(), before, after }));
}

const recentSaves: Source = (workspaceId, noteId) => {
  const key = `${workspaceId}/${noteId}`;
  const recent = (saves.get(key) ?? []).filter((s) => Date.now() - s.at < RECENT_TYPING_MS);
  if (recent.length === 0) forget(key);
  return recent.map((s) => ({ text: s.after, paragraphs: (s.changed ??= paragraphsChanged(s.before, s.after)) }));
};
registerTypingSource(recentSaves);
// Memory only, nothing to finish: a database that closes takes what was typed into it along.
onBeforePoolEnd("typing-now", { pending: () => 0, drain: async () => { saves.clear(); held = 0; } });

/** The paragraphs of `markdown` (indexes into splitParagraphs) that a person is typing in. */
export function paragraphsBeingTyped(workspaceId: string, noteId: string, markdown: string): BusyParagraphs {
  const now = splitParagraphs(markdown);
  const typed = new Set<number>(), joinedAbove = new Set<number>();
  for (const source of sources) {
    for (const at of source(workspaceId, noteId)) {
      // Which paragraph of the note each is now (it may have moved since).
      const counterpart = pairParagraphs(splitParagraphs(at.text), now);
      for (const [from, into] of [[at.paragraphs, typed], [at.joinedAbove ?? [], joinedAbove]] as const) {
        for (const i of from) if ((counterpart[i] ?? -1) >= 0) into.add(counterpart[i]!);
      }
    }
  }
  return { typed, joinedAbove };
}
