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
// One entry per space with the time it was set, merged entry by entry (`merge`): two devices choosing in different
// spaces both keep theirs, and for one space the later choice wins. A forgotten entry stays as a dated mark
// (`roleId: null`) for a month, otherwise the merge would bring the other device's older copy of it back.

import { isUuid } from "@onden/markdown";
import { createAccountPref } from "../../lib/accountPrefStore";
import { PREFS } from "../../lib/prefs";
import { usableRoles, type HandOptions, type HandPick } from "../../lib/handToAi";

type Entry = { roleId: string | null; runtime?: "api" | "mcp"; at: number };
/** Space id → that space's choice. The server refuses more than MAX_SPACES (services/actorPrefs.ts). */
type AnswererPicks = Record<string, Entry>;
const MAX_SPACES = 200;
const MARK_MS = 30 * 24 * 3600 * 1000;
/** A time further ahead than this is a clock that runs fast (or a damaged value): it counts as now, so one device can never win for good. */
const CLOCK_SLACK_MS = 5 * 60 * 1000;
/** A note outside any space (none today) shares one key. */
const NO_SPACE = "-";

const isSpaceKey = (key: string): boolean => key === NO_SPACE || isUuid(key);

function parseAnswererPicks(value: unknown): AnswererPicks | null {
  const now = Date.now();
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: AnswererPicks = {};
  for (const [space, entry] of Object.entries(value)) {
    const e = entry as { roleId?: unknown; runtime?: unknown; at?: unknown } | null;
    if (!isSpaceKey(space) || !e || typeof e.at !== "number" || !Number.isSafeInteger(e.at) || e.at <= 0) continue;
    if (e.roleId !== null && !(typeof e.roleId === "string" && isUuid(e.roleId))) continue;
    const at = e.at > now + CLOCK_SLACK_MS ? now : e.at;
    out[space] = e.roleId === null ? { roleId: null, at }
      : e.runtime === "api" || e.runtime === "mcp" ? { roleId: e.roleId as string, runtime: e.runtime, at } : { roleId: e.roleId as string, at };
  }
  return out;
}

/** Old forgotten marks go, and past MAX_SPACES the oldest entries do. */
function compact(picks: AnswererPicks, now: number): AnswererPicks {
  const kept = Object.entries(picks).filter(([, e]) => e.roleId !== null || now - e.at < MARK_MS);
  kept.sort(([ka, a], [kb, b]) => b.at - a.at || (ka < kb ? -1 : ka > kb ? 1 : 0));
  return Object.fromEntries(kept.filter((_, i) => i < MAX_SPACES));
}

/** Which of two entries for one space stands: the later one; at the same time the one that sorts higher (the AI's id, then
 *  the way), so merging gives the same answer whichever device saves first. */
const stands = (a: Entry, b: Entry): boolean => {
  if (a.at !== b.at) return a.at > b.at;
  const key = (e: Entry) => `${e.roleId ?? ""}|${e.runtime ?? ""}`;
  return key(a) >= key(b);
};

/** Per space, the entry that stands; times ahead of now are taken as now (parse), so a fast clock does not win for good. */
function mergePicks(theirs: AnswererPicks | null, mine: AnswererPicks): AnswererPicks {
  const merged: AnswererPicks = { ...theirs };
  const now = Date.now();
  for (const [space, entry] of Object.entries(mine)) {
    const fixed = entry.at > now + CLOCK_SLACK_MS ? { ...entry, at: now } : entry;
    const other = merged[space];
    if (!other || stands(fixed, other)) merged[space] = fixed;
  }
  return compact(merged, now);
}

export const answererPref = createAccountPref<AnswererPicks>({
  serverKey: "aiAnswerer",
  follows: "account", // who the person likes to ask: about their AIs, not the screen; the same on every device
  copy: PREFS.aiAnswererCopy,
  parse: parseAnswererPicks,
  merge: mergePicks,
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
  const before = picks?.[space];
  if (!pick.roleId && !before?.roleId) return picks;
  const at = Math.max(now, (before?.at ?? 0) + 1); // later than what it replaces, even if the clock stood still
  const way = pick.runtime === "api" || pick.runtime === "mcp" ? (pick.runtime as "api" | "mcp") : undefined;
  const entry: Entry = !pick.roleId ? { roleId: null, at } : way ? { roleId: pick.roleId, runtime: way, at } : { roleId: pick.roleId, at };
  const next = compact({ ...picks, [space]: entry }, now);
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
