// The server identity this account's local copy counts in, sent with every request whose answer or effect could reach
// that copy. A server restored from a backup refuses it (503 `server_restored`), so the queue, a direct save and a single
// read all wait until the whole bootstrap has landed: serverTruth.keepWordsTheRestoreLost runs in front of that, and
// only it moves this on. Kept in prefs so it is known before the local copy opens.
import { EXPECTED_SERVER_HEADER, isSyncPath } from "@onden/markdown/contract";
import { getPref, PREFS, setPref } from "./prefs";

export function rememberCopyServer(serverId: string | null | undefined): void {
  if (serverId) setPref(PREFS.copyServer, serverId);
}

/** Writes, single note reads and the membership reads. Not sign-in, and not the bootstrap or the sync delta: those carry
 *  the server's identity and are how the device learns of the restore. A caller that set the header itself keeps it. */
export function expectCopyServer(headers: Headers, path: string, method = "GET"): void {
  if (headers.has(EXPECTED_SERVER_HEADER) || /^\/api\/(auth|bootstrap)\b|^\/api\/sync(\?|$)/.test(path)) return;
  if (/^(GET|HEAD)$/i.test(method) && !isSyncPath(path) && !/^\/api\/nodes\/[^/?]+(\?|$)/.test(path)) return;
  const serverId = getPref(PREFS.copyServer);
  if (serverId) headers.set(EXPECTED_SERVER_HEADER, serverId);
}
