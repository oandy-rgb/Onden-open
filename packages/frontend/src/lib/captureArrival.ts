import { boundAccountId, verifiedAccountFor } from "./accountStorage";
import { getApiBase } from "./api";
import { readUrlParams, stripUrlParams } from "./pageUrl";
import { SESSION_KEYS, readSession, removeSession, writeSession } from "./sessionPrefs";
import { onSignOutElsewhere } from "./sessionStore";
import { parseSharePayload, type RawShare } from "./share";

// Web Share Target, the GET form an older installed manifest still uses: a
// mobile share lands on "/?capture=1&title=…&text=…&url=…" (per the W3C GET
// algorithm the params may REPLACE the action's own query, so a bare
// title/text/url arrival counts too). The current manifest POSTs to
// /share-target instead (images too); lib/share/shareInbox.ts picks that up.
// Consumed ONCE, synchronously at first render — it must run before
// BuilderWorkspace mounts because useUrlSync canonicalizes the search string to
// `?view=…` on its first effect and would silently eat the payload. The params
// are stripped via replaceState immediately so the canonicalizer can't race us
// for them. What was shared is kept in sessionStorage for this tab, so a reload
// before the capture box has it (a file that did not arrive reloads the page by
// itself) reads it again; the box drops it once its draft holds the words
// (forgetSharedArrival), and so does a sign-out. A session can also end without
// one, so the words carry the account they arrived under (arrivalForThisAccount).
// `?capture=1` is also a link in its own right (a home-screen shortcut): the
// capture box opens, empty when nothing was shared (`open`).
export type CaptureArrival = { share: ArrivedShare | null; open: boolean };
/** `account`: whose words these are; absent while nobody has been signed in since they arrived. */
type ArrivedShare = RawShare & { account?: string };

export function consumeCaptureArrival(): CaptureArrival {
  if (typeof window === "undefined") return { share: null, open: false };
  const params = readUrlParams();
  const arrived =
    params.get("capture") === "1" || params.has("title") || params.has("text") || params.has("url");
  // `?capture=1` alone is also where the service worker sends a POSTed share
  // (public/sw.js): its payload waits in the share inbox, not the URL.
  const fromUrl: RawShare = { title: params.get("title"), text: params.get("text"), url: params.get("url") };
  if (arrived) stripUrlParams(["capture", "title", "text", "url"]);
  // The box's own rule for "there is something to put in": a blank share never reaches it, so would stay kept.
  if (parseSharePayload(fromUrl).draft) {
    const account = verifiedAccountFor(getApiBase());
    const share = account ? { ...fromUrl, account } : fromUrl;
    keep(share);
    return { share, open: true };
  }
  const kept = keptArrival();
  return { share: kept, open: arrived || kept !== null };
}

function keep(share: ArrivedShare): void {
  // Not kept when storage is blocked: this page still has it.
  writeSession(SESSION_KEYS.sharedArrival, JSON.stringify(share));
}

function keptArrival(): ArrivedShare | null {
  try { return JSON.parse(readSession(SESSION_KEYS.sharedArrival) ?? "null") as ArrivedShare | null; } catch { return null; }
}

/** The arrived words, for the account this page is signed in to: another account's are dropped, and words that
 *  arrived while nobody was signed in become this one's. */
export function arrivalForThisAccount(share: ArrivedShare | null): RawShare | null {
  const account = boundAccountId();
  if (!share || !account || share.account === account) return share;
  if (share.account) { forgetSharedArrival(); return null; }
  keep({ ...share, account });
  return share;
}

/** The capture box has the shared words in its draft, or their account signed out or was replaced. */
export function forgetSharedArrival(): void {
  removeSession(SESSION_KEYS.sharedArrival);
}

onSignOutElsewhere(forgetSharedArrival);
