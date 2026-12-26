import { registerModuleState } from "../moduleState";
import { parseFields } from "./patchedBody";

// Which version of a note's text the server says a text is (`body_version` on a note row, on a save's answer;
// docs/architecture/proposals/eg-walker-step1-2026-12-13.md §4 batch 2). A note save carries it with the text it started from
// (`based_on_version` beside `base_markdown`), so the server's edit log records the save on exactly that version, also when two
// versions hold the same text (a change undone). The server checks that the version holds that text and otherwise finds the version
// by the text, as it did before: a version we do not know, or know wrongly, costs nothing but the better answer.
//
// The text is kept with its version and a version is only read back for exactly that text, so a row shown over with newer typing
// (an optimistic edit, a queued text) can never lend its old version to another text.
//
//   rememberBodyVersion(id, row.markdown, row.body_version);        // a row or an answer from the server
//   bodyVersionOf(id, baseMarkdown)                                  // → the version of that text, or undefined (not sent)
//   withBaseVersion(request)                                         // a queued save's version, filled in when it is sent

/** Notes kept, oldest forgotten first: a text is held here only as long as it is one a save may start from. */
const KEPT_NOTES = 300;
/** Texts kept per note: the newest answer, and the one before it (a read can be answered after a save). */
const TEXTS_PER_NOTE = 2;

const known = new Map<string, Array<{ markdown: string; version: string }>>();
registerModuleState({ name: "bodyVersions", scope: "workspace", clear: () => known.clear() });

/** The server said `markdown` is the version `version` of the note (anything else, a slim row or an older server, says nothing and is not kept). */
export function rememberBodyVersion(noteId: string, markdown: unknown, version: unknown): void {
  if (typeof markdown !== "string" || typeof version !== "string" || version === "") return;
  const texts = [{ markdown, version }, ...(known.get(noteId) ?? []).filter((kept) => kept.markdown !== markdown)];
  while (texts.length > TEXTS_PER_NOTE) texts.pop();
  known.delete(noteId);
  known.set(noteId, texts);
  if (known.size > KEPT_NOTES) known.delete(known.keys().next().value!);
}

/** The version the server last said `markdown` is, for this note; undefined when it never did (or said the text is no version). */
export function bodyVersionOf(noteId: string, markdown: string): string | undefined {
  return known.get(noteId)?.find((kept) => kept.markdown === markdown)?.version;
}

/** Let go of the note's texts: its body left the page's memory (syncEngine's budget), and no save starts from it
 *  until it is read again, which says its version again. */
export function forgetBodyVersions(noteId: string): void {
  known.delete(noteId);
}

const NOTE_SAVE_PATH = /^\/api\/nodes\/([^/]+)$/;

/** A note save's answer (PATCH /api/nodes/:id): its text and the version that text is. */
export function rememberAnsweredBodyVersion(request: { method: string; path: string }, answer: unknown): void {
  const id = request.method === "PATCH" ? NOTE_SAVE_PATH.exec(request.path)?.[1] : undefined;
  const note = answer as { id?: unknown; markdown?: unknown; body_version?: unknown } | null;
  if (id !== undefined && note?.id === id) rememberBodyVersion(id, note.markdown, note.body_version);
}

/** A note save with its `based_on_version` filled in when it has none and the server told us the version of its `base_markdown`: a save queued behind
 *  another one is made on that one's text, whose version only its answer gives — so this is called where a request is sent, after the saves before it were
 *  answered (writeRecovery.ts withoutRefusedBase). A request that already names one, or whose base is no text we know a version of, is returned as it is. */
export function withBaseVersion<R extends { method: string; path: string; body: string | null }>(request: R): R {
  const id = request.method === "PATCH" ? NOTE_SAVE_PATH.exec(request.path)?.[1] : undefined;
  if (id === undefined || !known.has(id) || request.body === null || request.body.includes('"based_on_version"')) return request;
  const base = parseFields(request.body)?.base_markdown;
  const version = typeof base === "string" ? bodyVersionOf(id, base) : undefined;
  return version === undefined ? request : { ...request, body: JSON.stringify({ ...parseFields(request.body), based_on_version: version }) };
}
