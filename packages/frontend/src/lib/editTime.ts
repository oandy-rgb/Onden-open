// When the edit being saved was begun. A field box sends what was typed some time after the typing began, and what the
// person had seen of the field is from that earlier moment: dated from then, the server records a value another device
// stored since as a conflict instead of letting this write replace it silently (backend services/attributeWrites.ts).
//
// The date goes with the save call rather than through every component between the box and the writer. It holds only
// while `save` runs synchronously, so a save calls the writer before its first await.

import { registerModuleState } from "./moduleState";

let begun: string | undefined;
registerModuleState({ name: "editTime", scope: "page", clear: () => { begun = undefined; } });

/** Run `save` as an edit begun at `at` (ISO; undefined: now). */
export function datedFrom<T>(at: string | undefined, save: () => T): T {
  const before = begun;
  begun = at;
  try { return save(); }
  finally { begun = before; }
}

/** The date a writer gives the edit it is sending. */
export const editedAt = (): string => begun ?? new Date().toISOString();
