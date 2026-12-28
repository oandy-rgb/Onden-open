// The app's one [[link]] follow (useOverviewMode openWikilink), provided as the workspace provides it, for screens
// rendered without the workspace around them.
import type { ReactNode } from "react";
import { FollowWikilink } from "../../hooks/followWikilink";
import { useOverviewMode } from "../../hooks/useOverviewMode";

export default function RealWikilinkFollow({ children }: { children: ReactNode }) {
  const overview = useOverviewMode({ setMode: () => {}, setNotesView: () => {} });
  return <FollowWikilink value={overview.openWikilink}>{children}</FollowWikilink>;
}
