/** The small, authenticated media rail that runs after a normal own-device exchange.
 *
 * Note and history data remain the source of truth. This rail only copies bytes for
 * media ids already referenced by the workspace. A peer never gets a directory
 * listing and a failed attachment copy never rolls back a successful note exchange.
 *
 * A file that is already stored is never replaced, on either side: names are random, so
 * two byte strings under one name cannot be ranked. Such a file is counted as `differing`
 * and left alone; a file that failed to travel is counted as `pending` and tried again at
 * the next exchange. What each count promises is on MediaSyncStatus.
 */
import { callHub } from "./hubCall.js";
import { sha256Hex } from "../utils.js";
import { digestOf, keepIfAbsent, referencedMedia, type MediaManifestEntry } from "./workspaceMedia.js";
import { mediaFiles } from "./mediaFiles.js";
import { log } from "../logger.js";
import { CodedStatusError } from "../statusError.js";

/** The state after the last media round of one workspace (this process, since it started).
 *  - `pending`: referenced files that failed to copy in that round and are tried again at the next exchange. When the
 *    whole round failed before the files were listed, the count of the round before is kept and `lastError` says so.
 *  - `differing`: referenced files the two sides both hold with different bytes. Neither was changed and a retry
 *    does not change that; the owner decides which one is right.
 *  - `lastError`: why the whole round failed, null when it ran to its end. */
type MediaSyncStatus = { pending: number; differing: number; lastError: string | null; checkedAt: string | null };

const NONE: MediaSyncStatus = { pending: 0, differing: 0, lastError: null, checkedAt: null };
const statuses = new Map<string, MediaSyncStatus>();
export const mediaSyncStatus = (workspaceId: string): MediaSyncStatus => statuses.get(workspaceId) ?? NONE;

/** The centre refused the attachments the way it refuses the notes (a `peer_*` code: routes/peer.ts assertMediaMayTravel): the round stops, and the code is what the screen says. */
class MediaRefused extends CodedStatusError {}
async function refusal(response: Response, what: string): Promise<{ code: unknown; error: Error }> {
  const code = ((await response.json().catch(() => null)) as { error?: unknown } | null)?.error;
  return { code, error: typeof code === "string" && code.startsWith("peer_") ? new MediaRefused(409, code, `the server refused the attachments: ${code}`) : new Error(`${what} ${response.status}`) };
}

/** The centre's answer lists at most this many names per question (routes/peer.ts). */
const NAMES_PER_ASK = 4_000;

/** Copy referenced media in both directions. The peer endpoint is deliberately
 * byte based, so this also works for browser OPFS/IndexedDB MediaFiles. */
export async function syncMediaWithHub(workspaceId: string, hubUrl: string, credential: string): Promise<MediaSyncStatus> {
  const names = await referencedMedia(workspaceId);
  const remote: MediaManifestEntry[] = [];
  const hubLacks: string[] = [];
  for (let at = 0; at < names.length; at += NAMES_PER_ASK) {
    const response = await callHub(hubUrl, "/api/peer/media/manifest", {
      method: "POST", credential, json: { names: names.slice(at, at + NAMES_PER_ASK) }, timeoutMs: 30_000,
    });
    if (!response.ok) throw (await refusal(response, "media manifest")).error;
    const answer = await response.json() as { files?: MediaManifestEntry[]; missing?: string[] };
    remote.push(...answer.files ?? []);
    hubLacks.push(...answer.missing ?? []);
  }
  let pending = 0;
  let differing = 0;
  const failed = (name: string, error: unknown) => { pending++; log.warn("peer", "an attachment could not be copied; it is tried again at the next exchange", { name, err: error }); };

  // Pull files the centre holds and this device does not.
  for (const item of remote) {
    try {
      const held = await digestOf(item.name);
      if (held) { if (held.size !== item.size || held.sha256 !== item.sha256) differing++; continue; }
      const downloaded = await callHub(hubUrl, `/api/peer/media/${encodeURIComponent(item.name)}`, { method: "GET", credential, timeoutMs: 120_000 });
      if (!downloaded.ok) throw (await refusal(downloaded, "media download")).error;
      const bytes = new Uint8Array(await downloaded.arrayBuffer());
      if (bytes.byteLength !== item.size || sha256Hex(bytes) !== item.sha256) throw new Error("media checksum");
      if (await keepIfAbsent(item.name, bytes) === "differs") differing++;
    } catch (error) { if (error instanceof MediaRefused) throw error; failed(item.name, error); }
  }

  // Push files this device holds and the centre does not. A name neither side holds has nothing to copy and is not counted.
  for (const name of hubLacks) {
    try {
      const bytes = await mediaFiles().read(name);
      if (!bytes) continue;
      const uploaded = await callHub(hubUrl, `/api/peer/media/${encodeURIComponent(name)}`, {
        method: "PUT", credential, body: new Uint8Array(bytes) as unknown as BodyInit,
        headers: { "content-type": "application/octet-stream", "x-onden-media-size": String(bytes.byteLength), "x-onden-media-sha256": sha256Hex(bytes) }, timeoutMs: 120_000,
      });
      if (uploaded.ok) continue;
      const { code, error } = await refusal(uploaded, "media upload");
      if (code !== "media_differs") throw error;
      differing++;
    } catch (error) { if (error instanceof MediaRefused) throw error; failed(name, error); }
  }
  const status = { pending, differing, lastError: null, checkedAt: new Date().toISOString() };
  statuses.set(workspaceId, status);
  return status;
}

/** The round could not list the files at all (the centre did not answer, or refused). */
export function noteMediaSyncFailure(workspaceId: string, error: unknown): MediaSyncStatus {
  const status = { ...mediaSyncStatus(workspaceId), lastError: error instanceof MediaRefused ? error.code : error instanceof Error ? error.message : String(error), checkedAt: new Date().toISOString() };
  statuses.set(workspaceId, status);
  return status;
}
