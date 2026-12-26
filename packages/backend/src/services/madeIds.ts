// The ids the backend makes up while it runs a request, for rows the request cannot name: the anchor of a paragraph (a save
// makes any number of them), the notes a split makes. Random, except inside withIdSeed: the browser app runs a logged request
// again after a reload (browser/journal.ts), and the page goes on using the ids the first run answered with, so both runs
// draw from the seed logged with the entry, in the same order, on the same data.
import { randomUUID } from "node:crypto";
import { newBlockId } from "@onden/markdown";
import { uuidV5 } from "../utils.js";

/** One value for the whole process: only the browser app sets it, and it runs one request at a time (browser/queue.ts). */
let seeded: { seed: string; drawn: number } | null = null;

/** Run `run` with its ids drawn from `seed` (a UUID); without one they are random. Never around two runs at once.
 *    await withIdSeed(entry.seed, () => app.fetch(request)); */
export async function withIdSeed<T>(seed: string | undefined, run: () => Promise<T>): Promise<T> {
  const before = seeded;
  seeded = seed ? { seed, drawn: 0 } : null;
  try { return await run(); } finally { seeded = before; }
}

/** A new row id. */
export function madeUuid(): string {
  return seeded ? uuidV5(seeded.seed, String(seeded.drawn++)) : randomUUID();
}

/** A new block id (@onden/markdown newBlockId: 12 hex characters). */
export function madeBlockId(): string {
  // a UUID's last group is 12 hex characters
  return seeded ? madeUuid().split("-")[4]! : newBlockId();
}
