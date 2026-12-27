// A pane whose address names a note this workspace does not have gives the place back to the notes list, and one line
// above that list says why (components/MissingNoteNotice). Only the server can say "deleted": it answers that for a note
// in the trash that this person may still read. Everything else gets the line that claims nothing.
import { useEffect, useSyncExternalStore } from "react";
import { ApiError } from "../api";
import { subscribeSelectedId } from "../appStore";
import { registerModuleState } from "../moduleState";
import { dataSync } from "./sync";
import { reads } from "./reads";

type MissingNote = {
  id: string;
  /** In the trash and readable: it can be brought back. */
  deleted: boolean;
  /** Show the note again in the pane it was in. */
  reopen: () => void;
};

let notice: MissingNote | null = null;
let stopWatching: (() => void) | undefined;
const listeners = new Set<() => void>();

function set(next: MissingNote | null): void {
  notice = next;
  for (const listener of listeners) listener();
}
export function dismissMissingNote(): void {
  stopWatching?.();
  stopWatching = undefined;
  set(null);
}
// Another workspace or account: the line was about the one left.
registerModuleState({ name: "missingNote", scope: "workspace", clear: dismissMissingNote });
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useMissingNote = (): MissingNote | null => useSyncExternalStore(subscribe, () => notice, () => notice);

/** "here": the server has it, so this device only has not received it yet. */
async function askAfter(id: string): Promise<"here" | "deleted" | "unknown"> {
  try {
    await reads.notes.full(id);
    return "here";
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) return "unknown";
  }
  return reads.history.deletedBody(id).then(() => "deleted" as const, () => "unknown" as const);
}

/** `id`: the note a pane names that the loaded and checked workspace does not have (lib/appStore isNoteGone), else null.
 *  `leave` puts the list in its place; it is not called when the note turns out to be on its way. */
export function useLeaveMissingNote(id: string | null, leave: () => void, reopen: () => void): void {
  useEffect(() => {
    if (!id) return;
    let current = true;
    const settle = async () => {
      let answer = await askAfter(id);
      if (current && answer === "here") {
        // Its row arriving ends this (`id` turns null). Asked once more, in case it was deleted before it got here.
        await dataSync.refresh();
        if (current) answer = await askAfter(id);
      }
      if (!current || answer === "here") return;
      leave();
      dismissMissingNote();
      // Opening a note ends the line.
      stopWatching = subscribeSelectedId((selected) => { if (selected) dismissMissingNote(); });
      set({ id, deleted: answer === "deleted", reopen });
    };
    void settle();
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per missing address, not per render of its pane
  }, [id]);
}
