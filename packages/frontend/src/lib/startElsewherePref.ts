// Which spaces offer 「在外部 App 開始」 and how each opens (Settings › AI), kept for the account (pref key
// "startElsewhere"). Per space, with the time it was set (lib/datedMarks): two devices setting up different spaces both
// keep theirs. `way: null` is the mark of a space turned off. A way this version does not know is kept as it is, so a
// newer device's choice survives a save from here. The server never gives it to a temporary session (it holds space ids).

import { useEffect } from "react";
import { isUuid } from "@onden/markdown";
import { START_VALUE_MAX, START_WAY_MAX } from "@onden/markdown/contract";
import { createAccountPref } from "./accountPrefStore";
import { PREFS } from "./prefs";
import { createDatedMarks, type DatedMarks } from "./datedMarks";

/** A space's choice: the way (a key of START_WAYS, or a newer one) and its value ("": none). */
export type StartSetting = { way: string; value: string };
type Entry = { way: string | null; value: string; at: number };
type Settings = DatedMarks<Entry>;

const marks = createDatedMarks<Entry>({
  isKey: isUuid,
  read: ({ way, value }, at) => {
    if (way === null) return { way: null, value: "", at };
    return typeof way === "string" && way.length <= START_WAY_MAX && typeof value === "string" && value.length <= START_VALUE_MAX
      ? { way, value, at } : null;
  },
  forgotten: (entry) => entry.way === null,
  tie: (entry) => `${entry.way ?? ""}|${entry.value}`,
});

export const startElsewherePref = createAccountPref<Settings>({
  serverKey: "startElsewhere",
  follows: "account", // about the person's apps and projects, not the screen
  copy: PREFS.startElsewhereCopy,
  parse: marks.parse,
  merge: marks.merge,
});

/** The account's choices, asked for again each time they are shown: they are set up once and often on another device,
 *  and a page that has read them does not ask again by itself. */
export function useStartSettings(): Settings | null {
  const { value } = startElsewherePref.useValue();
  useEffect(() => { void startElsewherePref.store.sync(); }, []);
  return value;
}

/** The space's choice; null: not set up there. */
export function settingFor(all: Settings | null, spaceId: string): StartSetting | null {
  const entry = all?.[spaceId];
  return entry && entry.way !== null ? { way: entry.way, value: entry.value } : null;
}

/** `all` with this space set up, or turned off (null). */
export const withSetting = (all: Settings | null, spaceId: string, setting: StartSetting | null): Settings =>
  marks.put(all, spaceId, setting ?? { way: null, value: "" });
