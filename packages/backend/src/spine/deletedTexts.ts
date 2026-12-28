// Which connection puts a text into `blobs`. A text is put on a connection of its own, committed at once (services/blobs.ts putBlob says why). The one
// exception: the open transaction itself deleted that text (a permanent delete taken in a bundle that also brings another note's version of the same
// words). Another connection would wait for this transaction to end while this transaction waits for it, until the statement timeout, and the bundle would be
// refused each time it is offered. The deleted row is this transaction's until it ends in any case, so putting the text back in it holds nothing more.
//
//   textsDeletedHere(hashes)   the open unit of work deleted these texts; forgotten if that unit is rolled back
//   textWriter(hash)           runs the statement that puts the text `hash`
import { q, queryOnSeparateConnection } from "../db.js";
import { unitHolds, unitNowHolds } from "./txHooks.js";

const keyOf = (hash: string) => `deleted text ${hash}`;

export function textsDeletedHere(hashes: readonly string[]): void {
  for (const hash of hashes) unitNowHolds(keyOf(hash));
}

export const textWriter = (hash: string): typeof q => (unitHolds(keyOf(hash)) ? q : queryOnSeparateConnection);
