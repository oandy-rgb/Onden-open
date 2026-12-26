// The page's half of the on-device search. The worker says which notes match and hands over their text; cutting the
// snippet is display logic and stays out of the worker (its size budget: scripts/check-worker-bundle.mjs).

import type { Snippet } from "@onden/markdown/snippet";

/** What a result's snippet is cut from, and the words to highlight in it. */
export type LocalSearchHit = { id: string; text: string | null; terms: string[] };

/** The worker's hits as the server's contract (D76): plain text and highlight ranges from the shared snippetAround,
 *  which is loaded when first searched (lib/offlineWarmup has it for offline). */
export async function snippetsOf(hits: LocalSearchHit[]): Promise<Array<{ id: string; snippet: Snippet | null }>> {
  const { snippetAround } = await import("@onden/markdown/snippet");
  return hits.map(({ id, text, terms }) => ({ id, snippet: text ? snippetAround(text, terms) : null }));
}
