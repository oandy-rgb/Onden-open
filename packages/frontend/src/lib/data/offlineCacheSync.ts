// The engine decides when to start cache fills. Only a backup needs to wait
// for drawing coverage; on-demand reads never join these background passes.
// This file deliberately does not import syncEngine: the cache has no boot,
// cursor, membership, or display-gate responsibility.

import { applyPatch, isUuid, type TextPatch } from "@onden/markdown";
import { api, readWithDeadline } from "../api";
import { getAppState } from "../appStore";
import { backendReachable, prefersSavedData } from "../browserNetwork";
import { getNodeAttribute, missingBodyIds, markBodiesDownloaded, storeDownloadedBodies, fillAttributeRows, planDrawings, replaceStaleAttributeRows } from "../localDb";

import { onIdle } from "./syncIdle";
import { registerModuleState } from "../moduleState";

// Offline copy for large workspaces: a slim session keeps only opened bodies in
// memory, so notes never opened would be unreadable offline. While online and
// idle, download the missing bodies — most recently updated first — in batches
// into the LOCAL DATABASE only
// (storeDownloadedBodies never replaces newer text or queued notes); opening a
// note offline then reads it there (hydrateNode → getStoredBody). One pass at a
// time; it stops when offline or when nothing is missing, and resumes on the
// next boot/reconnect. A failed batch ends the pass quietly — this is a cache
// fill, not a save, so there is nothing for the user to retry.
const BODY_BATCH = 200;
let bodyDownload: Promise<void> | null = null;
export function downloadBodiesForOffline(): Promise<void> {
  if (bodyDownload) return bodyDownload;
  bodyDownload = (async () => {
    let cursor = "";
    for (;;) {
      if (!getAppState().online) return;
      const page = await missingBodyIds(cursor, BODY_BATCH);
      // The server refuses a batch with a non-UUID id (400): leave such a
      // (legacy, local-only) row out rather than stall the download on it.
      const ids = page.ids.filter((id) => isUuid(id));
      if (page.ids.length === 0) break;
      if (ids.length === 0) { if (page.next === null) break; cursor = page.next; continue; }
      const res = await readWithDeadline((signal) => api<{ bodies: Array<{ id: string; markdown: string }> }>("/api/sync/bodies", {
        method: "POST", body: JSON.stringify({ ids }), signal,
      }));
      await storeDownloadedBodies(res.bodies);
      if (page.next === null) break;
      cursor = page.next;
      await new Promise<void>((resolve) => onIdle(resolve));
    }
    // Every page was asked for: this device now holds all the text the server has for it. (A row that is not asked for, or that the
    // server sends no text for, stays empty for good; counting rows would call this device incomplete forever.) The search says so
    // offline (reads.notes.search: bodiesMayBeMissing); a slim bootstrap that brings rows without text takes the mark back.
    await markBodiesDownloaded(true);
  })().catch(() => {}).finally(() => { bodyDownload = null; });
  return bodyDownload;
}

// Offline copy of drawings. A lean bootstrap leaves drawing values out
// (backend services/sync/bootstrap.ts), so the notes never opened here would
// have none offline. When idle, online, visible and not on Save-Data, fetch
// what this device lacks: the index of readable notes holding one, with each
// value's hash (GET /api/sync/drawings), then the values in small batches
// (POST). A missing copy is stored without replacing anything; a copy whose
// hash differs from the server's (a missed delta, a migration with no event)
// is replaced only while it is unchanged and its note has no queued attribute
// write — the person's own strokes always win (localDbPersist
// planDrawingDownload). It stops when offline or hidden and resumes on the
// next boot or reconnect. Not a save: a failure ends the pass quietly.
// `force` (a backup or the folder export) also runs hidden or on Save-Data,
// and reports what it could not fetch so the export can say so.
const DRAWING_BATCH_IDS = 10;
const DRAWING_BATCH_BYTES = 512 * 1024;
type DrawingIndexRow = { node_id: string; key: string; size: number; hash?: string };
/** `missing`: drawings still not on this device (null = unknown: the server's
 *  list was never read). */
type DrawingDownloadResult = { complete: boolean; missing: number | null };
let drawingDownload: { forced: boolean; done: Promise<DrawingDownloadResult> } | null = null;
let drawingsComplete = false;
let lastDrawingIndex: DrawingIndexRow[] | null = null;
function backgroundFetchAllowed(force: boolean): boolean {
  if (!getAppState().online) return false;
  if (!backendReachable()) return false;
  if (force) return true;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
  return !prefersSavedData();
}
type DrawingRow = Parameters<typeof fillAttributeRows>[0][number];
type DrawingReply = Omit<DrawingRow, "value"> & ({ value: string } | { value_patch: TextPatch });

/** The drawings of `ids`, whole. A drawing this device already holds an older
 *  copy of is asked for as a change from that copy (`have`: its hash); the
 *  reply is then a patch, applied here to the copy (the same applyPatch the
 *  server's patch was made for, which checks the copy's hash). A patch that
 *  does not fit the copy as it is now is not used: those ids are asked again
 *  without `have`, and come whole. */
async function fetchDrawings(ids: string[], stale: Array<{ node_id: string; key: string; localHash: string }>): Promise<DrawingRow[]> {
  const asked = new Set(ids);
  const have = Object.fromEntries(stale.filter((s) => asked.has(s.node_id)).map((s) => [`${s.node_id}:${s.key}`, s.localHash]));
  const post = (body: object) => readWithDeadline((signal) => api<{ drawings: DrawingReply[] }>("/api/sync/drawings", { method: "POST", body: JSON.stringify(body), signal }));
  const reply = (await post(Object.keys(have).length ? { ids, have } : { ids })).drawings;
  const rows: DrawingRow[] = [];
  const again = new Set<string>();
  for (const row of reply) {
    if ("value" in row) { rows.push(row); continue; }
    const { value_patch, ...rest } = row;
    try {
      const local = await getNodeAttribute(row.node_id, row.key);
      if (local === null) throw new Error("no local copy");
      rows.push({ ...rest, value: applyPatch(local, value_patch) });
    } catch { again.add(row.node_id); }
  }
  if (again.size) rows.push(...(await post({ ids: [...again] })).drawings.filter((row): row is DrawingRow => "value" in row));
  return rows;
}

async function stillMissing(): Promise<number | null> {
  if (!lastDrawingIndex) return null;
  try { return (await planDrawings(lastDrawingIndex)).missing.length; } catch { return null; }
}
export async function downloadDrawingsForOffline({ force = false }: { force?: boolean } = {}): Promise<DrawingDownloadResult> {
  if (drawingsComplete) return { complete: true, missing: 0 };
  const running = drawingDownload;
  if (running) {
    // A background pass may stop early (hidden, Save-Data): a forced caller
    // waits for it, then makes sure with a pass of its own.
    const result = await running.done;
    if (!force || running.forced || result.complete) return result;
    return downloadDrawingsForOffline({ force });
  }
  if (!backgroundFetchAllowed(force)) return { complete: false, missing: force ? await stillMissing() : null };
  const done = (async (): Promise<DrawingDownloadResult> => {
    const index = await readWithDeadline((signal) => api<{ drawings: DrawingIndexRow[] }>("/api/sync/drawings", { signal }));
    lastDrawingIndex = index.drawings;
    const plan = await planDrawings(index.drawings);
    const expected = new Map(plan.stale.map((s) => [`${s.node_id}\u0000${s.key}`, s.localHash]));
    const size = new Map<string, number>();
    const sizeOf = new Map(index.drawings.map((d) => [`${d.node_id}\u0000${d.key}`, d.size]));
    for (const id of plan.missing) size.set(id, index.drawings.filter((d) => d.node_id === id).reduce((n, d) => n + d.size, 0));
    for (const s of plan.stale) size.set(s.node_id, (size.get(s.node_id) ?? 0) + (sizeOf.get(`${s.node_id}\u0000${s.key}`) ?? 0));
    const batches: string[][] = [];
    let batch: string[] = [], bytes = 0;
    for (const [id, n] of size) {
      if (batch.length && (batch.length >= DRAWING_BATCH_IDS || bytes + n > DRAWING_BATCH_BYTES)) { batches.push(batch); batch = []; bytes = 0; }
      batch.push(id); bytes += n;
    }
    if (batch.length) batches.push(batch);
    for (const ids of batches) {
      if (!force) await new Promise<void>((resolve) => onIdle(resolve));
      if (!backgroundFetchAllowed(force)) return { complete: false, missing: await stillMissing() };
      const res = await fetchDrawings(ids, plan.stale);
      const replace = res.flatMap((row) => {
        const hash = expected.get(`${row.node_id}\u0000${row.key}`);
        return hash ? [{ ...row, expected_hash: hash }] : [];
      });
      await fillAttributeRows(res.filter((row) => !expected.has(`${row.node_id}\u0000${row.key}`)));
      if (replace.length) await replaceStaleAttributeRows(replace);
    }
    drawingsComplete = true;
    return { complete: true, missing: 0 };
  })().catch(async () => ({ complete: false, missing: await stillMissing() }))
    .finally(() => { drawingDownload = null; });
  drawingDownload = { forced: force, done };
  return done;
}


function clearOfflineCacheSync(): void {
  bodyDownload = null;
  drawingDownload = null;
  drawingsComplete = false;
  lastDrawingIndex = null;
}

export function invalidateDrawingCoverage(): void {
  drawingsComplete = false;
}

registerModuleState({ name: "offlineCacheSync", scope: "page", clear: clearOfflineCacheSync });
