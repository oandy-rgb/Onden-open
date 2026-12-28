// Following a [[link]] from a screen that does not own navigation (a note's history): the workspace provides
// its one follow (hooks/useOverviewMode openWikilink), so a link means the same there as in the note.

import { createContext } from "react";
import type { useOverviewMode } from "./useOverviewMode";

/** Without a provider a press throws: doing nothing would look like a dead link. */
export const FollowWikilink = createContext<ReturnType<typeof useOverviewMode>["openWikilink"]>(() => {
  throw new Error("A [[link]] was pressed outside <FollowWikilink>: the workspace provides it.");
});

/** Under this, a [[link]] to no note is drawn as words that cannot be pressed: reading there never makes a note. */
export const OpenOnlyLinks = createContext(false);
