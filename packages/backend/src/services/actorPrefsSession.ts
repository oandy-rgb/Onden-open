// Which of a person's preferences a temporary session may read (services/actorPrefs.ts readPref asks here). One table, so a new preference is decided
// once, where it is declared, and the session property test reads the same answer.
import type { PrefKey } from "./actorPrefs.js";

/** Whether a temporary session may read the person's value of each key. Every key must say (the type), so a new preference is decided when it is
 *  added. `false` = the value holds ids of notes, tags, feeds or articles of the workspace, which may sit in a space the session cannot reach: it
 *  reads as never set, the same answer as a person who never chose. */
const SESSION_MAY_READ_PREF: Record<PrefKey, boolean> = {
  nav: true, // destination ids of the app's own pages
  sidebarTags: false, // tag ids
  toolbarLayout: true, "toolbarLayout.phone": true, "toolbarLayout.desktop": true,
  recentBlocks: false, // note ids
  recentStickers: false, // sticker ids: a session has no stickers of its person to place
  hintsSeen: true, changesSeen: true,
  moveNotesSeen: true, // hashes, no ids
  dayNoteParent: false, dayNoteParentsBefore: false, captureDestination: false, // note ids
  rssShowCounts: true,
  rssFeedCounts: false, rssReadingPosition: false, // feed and article ids
  rssLastVisit: true,
  focusMinutes: true, focusCycle: true,
  timeZoneAsk: true, timeZoneAnswered: true,
  fonts: true, inkPalette: true, inkShape: true, inkAutoShape: true, inkShapeFill: true, inkPresets: true,
  reviewsPerDay: true, reviewGroupBy: true,
  reviewScope: false, // note and tag ids
  aiSkillsOff: true, // ids of the built-in skills
  aiAnswerer: false, // space and AI actor ids
  startElsewhere: false, // space ids
  hiddenFromTree: false, // note ids
  splitPane: false, "splitPane.phone": false, "splitPane.desktop": false, // "note:<id>"
};

/** Whether a temporary session may read the person's value of `key` (the one table above; readPref asks it, and tests derive what a session is not given from here). */
export function sessionMayReadPref(key: PrefKey): boolean {
  return SESSION_MAY_READ_PREF[key];
}
