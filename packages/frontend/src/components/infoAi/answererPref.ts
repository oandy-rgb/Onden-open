// Who the AI panel's 「誰來回答」 picker was last set to, kept for the account (lib/accountPrefStore, pref key
// "aiAnswerer") and per space: the AIs one space offers are not the ones another does, so a choice made in a
// space is only ever applied there. Switching notes, closing the panel, reloading and signing in on another
// device all keep it; a different account never reads it (the local copy is the account's own).
//
// The stored choice is only a wish. What answers is still picked from the AIs this very note lists as usable
// (handToAi.chooseTarget): an AI that is listed but cannot answer right now (switched off, its limit reached, no
// token) is skipped for the moment and the wish stays, so it is back as soon as it can answer. Only an AI the note's
// list no longer has at all (deleted, not in this space) is forgotten, and only once the account's own value has been
// read (useNoteChat), so an older copy never overwrites a newer choice made on another device.
//
// One entry per space with the time it was set, merged entry by entry (lib/datedMarks); a forgotten choice is the
// mark `roleId: null`.

import { isUuid } from "@onden/markdown";
import { createAccountPref } from "../../lib/accountPrefStore";
import { PREFS } from "../../lib/prefs";
import { createDatedMarks, type DatedMarks } from "../../lib/datedMarks";
import { usableRoles, type HandOptions, type HandPick } from "../../lib/handToAi";

type Entry = { roleId: string | null; runtime?: "api" | "mcp"; at: number };
/** Space id → that space's choice. */
type AnswererPicks = DatedMarks<Entry>;
/** A note outside any space (none today) shares one key. */
const NO_SPACE = "-";

const marks = createDatedMarks<Entry>({
  isKey: (key) => key === NO_SPACE || isUuid(key),
  read: (e, at) => {
    if (e.roleId === null) return { roleId: null, at };
    if (typeof e.roleId !== "string" || !isUuid(e.roleId)) return null;
    return e.runtime === "api" || e.runtime === "mcp" ? { roleId: e.roleId, runtime: e.runtime, at } : { roleId: e.roleId, at };
  },
  forgotten: (entry) => entry.roleId === null,
  tie: (entry) => `${entry.roleId ?? ""}|${entry.runtime ?? ""}`,
});

export const answererPref = createAccountPref<AnswererPicks>({
  serverKey: "aiAnswerer",
  follows: "account", // who the person likes to ask: about their AIs, not the screen; the same on every device
  copy: PREFS.aiAnswererCopy,
  parse: marks.parse,
  merge: marks.merge,
});

export const spaceKeyOf = (spaceId: string | null | undefined): string => spaceId || NO_SPACE;

/** What the person chose in this space; nothing chosen (or forgotten) is the empty pick: the first usable AI answers. */
export function pickIn(picks: AnswererPicks | null, space: string): HandPick {
  const entry = picks?.[space];
  if (!entry?.roleId) return {};
  return entry.runtime ? { roleId: entry.roleId, runtime: entry.runtime } : { roleId: entry.roleId };
}

/** `picks` with this space's choice set (an empty pick forgets it, leaving a dated mark); only this space's entry changes. */
export function withPick(picks: AnswererPicks | null, space: string, pick: HandPick, now = Date.now()): AnswererPicks | null {
  if (!pick.roleId && !picks?.[space]?.roleId) return picks;
  const way = pick.runtime === "api" || pick.runtime === "mcp" ? (pick.runtime as "api" | "mcp") : undefined;
  const entry = !pick.roleId ? { roleId: null } : way ? { roleId: pick.roleId, runtime: way } : { roleId: pick.roleId };
  const next = marks.put(picks, space, entry, now);
  return Object.keys(next).length === 0 ? null : next;
}

/** Whether the AI chosen is gone from the note's list altogether (deleted, not in this space). A listed AI that cannot
 *  answer right now is not gone, and an empty list says nothing about who is gone. */
export const isGone = (options: HandOptions, pick: HandPick): boolean =>
  !!pick.roleId && options.roles.length > 0 && !options.roles.some((role) => role.actor_id === pick.roleId);

/** What `chooseTarget` is given: the remembered choice only while that AI can answer in this note now. Otherwise the first
 *  usable AI answers with its own default way, never the way that was chosen for the AI that cannot. */
export const wishFor = (options: HandOptions | null, pick: HandPick): HandPick =>
  pick.roleId && usableRoles(options).some((role) => role.actor_id === pick.roleId) ? pick : {};
