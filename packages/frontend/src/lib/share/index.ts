// 「分享 → Onden」: shares from the phone's share sheet into quick capture.
// sharePayload.ts parses a share, shareSources.ts reads where it waits (the
// PWA service worker's stash, the Android plugin), shareArrivals.ts and shareInbox.ts hand it to
// QuickCapture. What the page was opened with (`?capture=1`) is lib/captureArrival.ts.
export { useIncomingShare, type IncomingShare } from "./shareInbox";
/** For lib/offlineWarmup: the code a share is taken with. */
export const loadShareArrivals = () => import("./shareArrivals");
export { bareHttpUrl, parseSharePayload, type RawShare, type SharedCapture } from "./sharePayload";
