// The link a scanned QR code opens on the owner's phone: `<server>/?pair=<request id>` (backend services/peerJoin.ts makes it on the computer that asks
// to be added). Read ONCE at boot, before the URL canonicaliser rewrites the search string, kept for this tab until the owner answers it, and taken
// off the address bar (a reload or a screenshot does not carry it on). The id alone grants nothing: the server shows the request only to the owner,
// and the computer that asked collects its access only with a secret that never leaves it.
import { isUuid } from "@onden/markdown";
import { readUrlParams, stripUrlParams } from "./pageUrl";
import { SESSION_KEYS, readSession, removeSession, writeSession } from "./sessionPrefs";

let memo: string | null = null;

/** Take `?pair=` from the address bar (once), and answer the request still waiting in this tab, if any. */
export function capturePairLinkFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const fromUrl = readUrlParams().get("pair")?.trim();
  if (fromUrl && isUuid(fromUrl)) {
    writeSession(SESSION_KEYS.pairRequest, fromUrl);
    memo = fromUrl;
  }
  if (fromUrl !== undefined) stripUrlParams(["pair"]);
  return pendingPairRequest();
}

/** The request to add a device this tab still has to answer. */
function pendingPairRequest(): string | null {
  return readSession(SESSION_KEYS.pairRequest) ?? memo;
}

/** The owner answered it (added the device, or closed the question). */
export function forgetPairRequest(): void {
  memo = null;
  removeSession(SESSION_KEYS.pairRequest);
}
