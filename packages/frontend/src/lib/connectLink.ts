// The consent page's link: `<server>/?connect=<request id>` (backend services/aiSignIn.ts sends an AI program's browser there), or
// `?connect=code` for a program with no browser, whose short code the owner types. Read ONCE at boot like the pairing link
// (lib/pairLink.ts) and kept for this tab, so it is still here after signing in. The id alone grants nothing: only the owner is shown it.
import { isUuid } from "@onden/markdown";
import { registerModuleState } from "./moduleState";
import { readUrlParams, stripUrlParams } from "./pageUrl";
import { SESSION_KEYS, readSession, removeSession, writeSession } from "./sessionPrefs";

let memo: string | null = null;
registerModuleState({ name: "connectLink", scope: "page", clear: () => { memo = null; } });

/** Take `?connect=` from the address bar (once), and answer the request still waiting in this tab, if any. */
export function captureConnectLinkFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const fromUrl = readUrlParams().get("connect")?.trim();
  if (fromUrl && (fromUrl === "code" || isUuid(fromUrl))) {
    writeSession(SESSION_KEYS.connectRequest, fromUrl);
    memo = fromUrl;
  }
  if (fromUrl !== undefined) stripUrlParams(["connect"]);
  return readSession(SESSION_KEYS.connectRequest) ?? memo;
}

/** The owner answered it, or left the page. */
export function forgetConnectRequest(): void {
  memo = null;
  removeSession(SESSION_KEYS.connectRequest);
}
