// A note's body was committed: the one notice for whoever keeps a live copy of the text. applyBodyChange sends it after the
// transaction commits, for every path of THIS server that rewrites a body (edit, AI, ticked task, restore, import). A text taken from
// another node (a change bundle, services/receivedDerivation.ts) does not pass applyBodyChange and is NOT announced here: whoever keeps a
// live copy hears it through the content hook (modules/collab/index.ts reads the note again). With nobody listening it costs nothing.
//
// A listener must not write: it runs after commit, outside the transaction, and a thrown error is only logged.

import type { EditorBodyChange } from "./blockAnchors/index.js";
import { afterCommit } from "../spine/txHooks.js";
import { onBeforePoolEnd } from "../dbClose.js";

export type BodyCommit = {
  workspaceId: string;
  nodeId: string;
  /** The body this write replaced, or null when the writer did not have it. */
  previousMarkdown: string | null;
  markdown: string;
  /** The domain event that wrote it. Event ids grow in commit order, so a listener can tell which of two notices is newer. */
  eventId: string;
  /** The AI that wrote it, when one did: a live room shows it (modules/collab). */
  byAi?: { actorId: string; name: string };
  /** The editor's own ChangeSet, when the writer sent one (unverified, see blockAnchors/changes.ts). */
  bodyChange?: EditorBodyChange;
};

const listeners = new Set<(commit: BodyCommit) => void>();

/** Listen for committed body changes. Returns the function that stops listening. */
export function onBodyCommitted(listener: (commit: BodyCommit) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Call inside the write transaction; the listeners run once it commits (never if it rolls back). */
export function announceBodyCommitted(commit: BodyCommit): void {
  if (listeners.size === 0) return;
  afterCommit(() => { for (const listener of [...listeners]) listener(commit); });
}

/** Closing the database (dbClose.ts): from here on nobody hears of a save; a listener could otherwise start work on a pool that is going away. */
onBeforePoolEnd("body-commit-listeners", {
  pending: () => listeners.size,
  drain: async () => { listeners.clear(); },
});
