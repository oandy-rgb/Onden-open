// Pictures of note pages already drawn (agentTools/notePagePicture.ts), kept on disk next to the media folder so the same page is
// not drawn twice. A picture is named by a hash of everything it is drawn from (the PDF file, the page number, the page's
// strokes, text boxes and pictures, and NOTE_PAGE_RENDER_VERSION), so a change to the page is a new name and an old picture is
// never served for it; nothing has to be invalidated.
//
// Bounded: after each write the oldest pictures (by when they were drawn) are removed until at most CACHE_MAX_FILES files and
// CACHE_MAX_BYTES bytes are left. Clearing it: delete the folder (`<store>/page-pictures`), with the server running or not —
// every picture in it can be drawn again, and nothing else reads it. A backup leaves it out (it is not under media/).

import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { MEDIA_TYPES } from "@onden/markdown";
import { MEDIA_DIR } from "./mediaStore.js";

const PAGE_PICTURE_CACHE_DIR = join(dirname(MEDIA_DIR), "page-pictures");
const CACHE_MAX_FILES = 2_000;
const CACHE_MAX_BYTES = 200 * 1024 * 1024;

/** The two formats a page picture is kept in (notePagePicture: PNG, or WebP when the PNG is too large). */
const KEPT_TYPES = [".png", ".webp"] as const;
const isKeptName = (name: string): boolean => KEPT_TYPES.some((ext) => name.endsWith(ext) && /^[0-9a-f]{64}$/.test(name.slice(0, -ext.length)));

/** The kept picture of `hash`, or null. */
export async function cachedPagePicture(hash: string, dir = PAGE_PICTURE_CACHE_DIR): Promise<{ bytes: Buffer; mime: string } | null> {
  for (const ext of KEPT_TYPES) {
    const file = join(dir, `${hash}${ext}`);
    try {
      return { bytes: await readFile(file), mime: MEDIA_TYPES[ext]!.mime };
    } catch { /* not kept */ }
  }
  return null;
}

/** Keep `bytes` as the picture of `hash`, then trim the folder to its limits. A failure to keep it is not the caller's
 *  failure (the picture was drawn): it is ignored. */
export async function keepPagePicture(hash: string, bytes: Buffer, mime: string, dir = PAGE_PICTURE_CACHE_DIR): Promise<void> {
  const ext = KEPT_TYPES.find((e) => MEDIA_TYPES[e]!.mime === mime) ?? KEPT_TYPES[0];
  try {
    await mkdir(dir, { recursive: true });
    const temporary = join(dir, `.${randomUUID()}.tmp`);
    await writeFile(temporary, bytes);
    await rename(temporary, join(dir, `${hash}${ext}`));
    await trimPagePictures(dir);
  } catch { /* the cache is an optimisation */ }
}

/** Remove the oldest pictures until the folder is within CACHE_MAX_FILES and CACHE_MAX_BYTES. */
async function trimPagePictures(dir = PAGE_PICTURE_CACHE_DIR, limits = { files: CACHE_MAX_FILES, bytes: CACHE_MAX_BYTES }): Promise<number> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter(isKeptName);
  const files = (await Promise.all(names.map(async (name) => {
    const info = await stat(join(dir, name)).catch(() => null);
    return info ? { name, size: info.size, drawn: info.mtimeMs } : null;
  }))).filter((f): f is { name: string; size: number; drawn: number } => f !== null).sort((a, b) => a.drawn - b.drawn);
  let bytes = files.reduce((sum, f) => sum + f.size, 0);
  let count = files.length;
  let removed = 0;
  for (const f of files) {
    if (count <= limits.files && bytes <= limits.bytes) break;
    await unlink(join(dir, f.name)).catch(() => undefined);
    count--; bytes -= f.size; removed++;
  }
  return removed;
}
