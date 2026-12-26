// Which attachments a workspace references, and whether the bytes of one are the bytes another side holds. The
// own-device media rail (services/mediaReplication.ts on the device, routes/peer.ts on the centre) asks only these
// questions and never reads a note table or hashes a file itself.
//
//   referencedMedia(ws)                  every attachment name the workspace refers to
//   referencedAmong(ws, names)           which of `names` it refers to (one name: a GET or PUT of that file)
//   manifestFor(ws, names)               those of them this side stores (with digest) and those it lacks
//   digestOf(name)                       size and SHA-256 of the stored file, null when none
//   keepIfAbsent(name, bytes)            store a file only when none of that name exists
//
// What "refers to" means: the name is in a note body, a page design or an attribute (live or in the trash), or it has
// an upload or import record that no permanent delete released and the server did not draw itself. It does not look at
// who may read the note: the own-device rail serves the owner's whole workspace, as the note exchange does.
//
// The cost is kept here and nowhere else. The body/attribute scan runs once per change of the workspace, not once per
// request: its answer is kept under the workspace's event head and its note count (a joined snapshot appends no event,
// every other write does), so a request that finds the same head and count reads nothing but those two numbers. Both
// failures of that rule are bounded: a name whose last reference was just removed is still listed until the next
// event, which only means its bytes may be copied once more; a reference made without an event is listed after the
// next event or note, which only means its bytes follow one exchange later. Neither deletes or replaces anything. The
// digest of a file is kept under its size and modification time and read again when either changes.
//
// A file is never replaced. Names are random, not content hashes, so two different byte strings under one name can
// not be told apart as "newer" and "older": `keepIfAbsent` answers "same" or "differs" and leaves the file alone.

import { isMediaId } from "@onden/markdown";
import { db } from "../dbKysely.js";
import { sha256Hex } from "../utils.js";
import { mediaFiles } from "./mediaFiles.js";
import { countNotes, scanMediaNames } from "./mediaOwners.js";
import { isGeneratedMedia } from "./mediaStore.js";
import { workspaceHead } from "./sync/index.js";

type MediaDigest = { size: number; sha256: string };
export type MediaManifestEntry = MediaDigest & { name: string };

const SCANS_KEPT = 8;
const DIGESTS_KEPT = 20_000;

type Scan = { key: string; names: ReadonlySet<string> };
const scans = new Map<string, Scan>();
const scanning = new Map<string, { key: string; run: Promise<Scan> }>();

async function scanKey(workspaceId: string): Promise<string> {
  return `${await workspaceHead(workspaceId)}:${await countNotes(workspaceId)}`;
}

async function readNames(workspaceId: string, key: string): Promise<Scan> {
  const scan = { key, names: new Set(await scanMediaNames(workspaceId)) };
  if (!scans.has(workspaceId) && scans.size >= SCANS_KEPT) scans.delete(scans.keys().next().value!);
  scans.set(workspaceId, scan);
  return scan;
}

async function contentNames(workspaceId: string): Promise<ReadonlySet<string>> {
  const key = await scanKey(workspaceId);
  const kept = scans.get(workspaceId);
  if (kept?.key === key) return kept.names;
  const running = scanning.get(workspaceId);
  if (running?.key === key) return (await running.run).names;
  const run = readNames(workspaceId, key).finally(() => { if (scanning.get(workspaceId)?.run === run) scanning.delete(workspaceId); });
  scanning.set(workspaceId, { key, run });
  return (await run).names;
}

const recorded = (filename: string): boolean => isMediaId(filename) && !isGeneratedMedia(filename);

/** Every attachment name `workspaceId` refers to, sorted. */
export async function referencedMedia(workspaceId: string): Promise<string[]> {
  const names = new Set(await contentNames(workspaceId));
  const uploaded = await db.selectFrom("media_files").select("filename").where("workspace_id", "=", workspaceId).where("released_at", "is", null).where("origin", "in", ["upload", "restore"]).execute();
  const imported = await db.selectFrom("imported_media").select("filename").where("workspace_id", "=", workspaceId).execute();
  for (const row of [...uploaded, ...imported]) if (recorded(row.filename)) names.add(row.filename);
  return [...names].sort();
}

/** The names among `names` that `workspaceId` refers to. A name that is not a media id is never among them. */
export async function referencedAmong(workspaceId: string, names: readonly string[]): Promise<Set<string>> {
  const asked = [...new Set(names.filter(isMediaId))];
  if (asked.length === 0) return new Set();
  const inContent = await contentNames(workspaceId);
  const found = new Set(asked.filter((name) => inContent.has(name)));
  const rest = asked.filter((name) => !found.has(name) && !isGeneratedMedia(name));
  if (rest.length > 0) {
    const uploaded = await db.selectFrom("media_files").select("filename").where("workspace_id", "=", workspaceId).where("released_at", "is", null).where("origin", "in", ["upload", "restore"]).where("filename", "in", rest).execute();
    const imported = await db.selectFrom("imported_media").select("filename").where("workspace_id", "=", workspaceId).where("filename", "in", rest).execute();
    for (const row of [...uploaded, ...imported]) found.add(row.filename);
  }
  return found;
}

const digests = new Map<string, { size: number; modifiedMs: number; sha256: string }>();

/** Size and SHA-256 of the stored file `name`; null when no file of that name is stored. The file is read only when its
 *  size or modification time is not the one the kept digest was taken at. */
export async function digestOf(name: string): Promise<MediaDigest | null> {
  const info = await mediaFiles().info(name);
  if (!info) { digests.delete(name); return null; }
  const kept = digests.get(name);
  if (kept && kept.size === info.size && kept.modifiedMs === info.modifiedMs) return { size: kept.size, sha256: kept.sha256 };
  const bytes = await mediaFiles().read(name);
  if (!bytes) { digests.delete(name); return null; }
  if (digests.size >= DIGESTS_KEPT) digests.clear();
  const sha256 = sha256Hex(bytes);
  digests.set(name, { size: bytes.byteLength, modifiedMs: info.modifiedMs, sha256 });
  return { size: bytes.byteLength, sha256 };
}

/** What the workspace refers to among `names`, split by whether this side stores it: `files` with size and SHA-256, `missing` without. */
export async function manifestFor(workspaceId: string, names: readonly string[]): Promise<{ files: MediaManifestEntry[]; missing: string[] }> {
  const files: MediaManifestEntry[] = [];
  const missing: string[] = [];
  for (const name of [...await referencedAmong(workspaceId, names)].sort()) {
    const digest = await digestOf(name);
    if (digest) files.push({ name, ...digest }); else missing.push(name);
  }
  return { files, missing };
}

/** A second try is for a file removed between the store's "taken" and our look at it; the third is spare. */
const KEEP_TRIES = 3;

/** Store `bytes` as `name` when no file of that name is stored: "stored". A file already there is left as it is, whatever
 *  the bytes: "same" when they are equal, "differs" when not (the caller reports it; neither side is overwritten).
 *  Holds across processes sharing the storage (MediaFiles.writeIfAbsent). A full storage throws MediaStorageFull and
 *  nothing is stored. A name that stays taken without holding a file (a link to a missing file, a folder) throws. */
export async function keepIfAbsent(name: string, bytes: Uint8Array): Promise<"stored" | "same" | "differs"> {
  for (let tries = 0; tries < KEEP_TRIES; tries++) {
    const held = await digestOf(name);
    if (held) return held.size === bytes.byteLength && held.sha256 === sha256Hex(bytes) ? "same" : "differs";
    await mediaFiles().assertRoom(bytes.byteLength);
    if (await mediaFiles().writeIfAbsent(name, bytes)) return "stored";
    // Someone else stored it meanwhile: compare with theirs (or store after all, if it is already gone again).
  }
  throw new Error(`could not store ${name}: the name is taken but holds no file`);
}
