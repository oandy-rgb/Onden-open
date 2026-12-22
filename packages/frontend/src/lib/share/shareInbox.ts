// Where 「分享 → Onden」 shares wait until the workspace can take them.
//
// A share can arrive before anyone is signed in (a cold start from the share
// sheet lands on the server/login gates first), so each source keeps it until
// the workspace — mounted only after LoginGate — takes it:
//   • PWA: the service worker answers the share_target POST, stashes the form
//     in the INBOX_CACHE Cache Storage bucket and redirects to `/?capture=1`
//     (public/sw.js). takeWebShares() reads and removes the stash.
//   • Android: the ShareIntent plugin (android/app/src/main/java/com/onden/
//     app/ShareIntentPlugin.java) holds the intent's text and images until
//     take(); a share while the app is open fires "shareReceived".
//   • an old GET share_target (`?capture=1&title=&text=&url=`) is read from
//     the URL by BuilderApp before the URL sync rewrites it.
// The sources are read in shareSources.ts; shareArrivals.ts turns what they
// hold into one SharedCapture, which useIncomingShare() hands to QuickCapture.

import { useEffect, useRef, useState } from "react";
import type { RawShare, SharedCapture } from "./sharePayload";

/** A share for quick capture, with an id per arrival so the same share is
 *  never inserted twice, and the draft with the page's real title once the
 *  server has fetched it. */
export type IncomingShare = SharedCapture & { id: number; titledDraft?: string };

const loadShareArrivals = () => import("./shareArrivals");

/** Shares arriving now (`initial`: the GET share BuilderApp read from the URL)
 *  or later, while the workspace is open. */
export function useIncomingShare(initial: RawShare | null, online: boolean): IncomingShare | null {
  const [share, setShare] = useState<IncomingShare | null>(null);
  const onlineRef = useRef(online);
  useEffect(() => { onlineRef.current = online; }, [online]);

  useEffect(() => {
    let alive = true;
    let stop: (() => void) | null = null;
    // Not fetched (no connection and never kept): the share stays where it waits, for the next start.
    void loadShareArrivals().then((m) => { if (alive) stop = m.watchShares(initial, () => onlineRef.current, setShare); }).catch(() => {});
    return () => { alive = false; stop?.(); };
    // `initial` is read once, at mount: it is the URL the page opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return share;
}
