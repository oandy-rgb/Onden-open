import { useEffect, useState } from "react";
import type { SaveStatus } from "./appStore";

/** How long a note may stay unsaved/saving (online) before the editor says so. */
export const SLOW_SAVE_MS = 5000;

/** What the editor header shows about saving. "none" takes no space.
 *  - queued: offline, the edit is durable in the outbox but not on the server.
 *  - rejected: the server refused the save; the user can retry.
 *  - held: what was typed in a shared note is on this device but not in its note yet (no server to take it).
 *  - slow: unsaved/saving for over SLOW_SAVE_MS while online; clears on its own. */
export type SaveNotice = "none" | "queued" | "rejected" | "held" | "slow";

/** Quiet save feedback: routine autosave (unsaved → saving → saved) shows
 *  nothing; only a problem or a stall does. Autosave sends at a pause in typing
 *  or at the latest SAVE_MAX_WAIT_MS after the first unsent edit, so the stall
 *  clock counts from the last edit (`edit` changes on every keystroke): a save
 *  that is simply the next one due is not a stall. The timer also restarts
 *  when the note or the busy state changes, and is cleared on unmount.
 *  State is set only for a stall (and to take it back), never per keystroke: an
 *  update from an effect after every key stays pending while keys keep coming,
 *  and React ends a long run of those as "Maximum update depth exceeded". */
export function useSaveNotice(saveStatus: SaveStatus, online: boolean, noteId: string, edit: unknown): SaveNotice {
  const busy = (saveStatus === "unsaved" || saveStatus === "saving") && online;
  const [slowFor, setSlowFor] = useState<string | null>(null);
  useEffect(() => {
    if (!busy) return;
    let stalled = false;
    const timer = setTimeout(() => { stalled = true; setSlowFor(noteId); }, SLOW_SAVE_MS);
    return () => {
      clearTimeout(timer);
      if (stalled) setSlowFor(null);
    };
  }, [busy, noteId, edit]);
  if (saveStatus === "queued") return "queued";
  if (saveStatus === "rejected") return "rejected";
  if (saveStatus === "held") return "held";
  // slowFor is compared with noteId so a note switch never shows the old note's stall.
  return busy && slowFor === noteId ? "slow" : "none";
}
