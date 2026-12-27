// An upload the storage has no room for (the browser app's quota; a full disk): the person is told (507
// insufficient_storage), nothing is kept — no file, no uploader record — and the notes are not touched.
// SAFETY: only runs against a *_test database; skips otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import sharp from "sharp";
import { apiOnError } from "../httpError.js";
import { getWorkspaceId, q } from "../db.js";
import mediaRouter from "../routes/media.js";
import { diskMediaFiles, FREE_SPACE_MARGIN_BYTES, MediaStorageFull, useMediaFiles, type MediaFiles } from "../services/mediaFiles.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { uploadCount } from "./helpers/mediaRecords.js";

registerShippedModules();

let actor: ActorCtx = { id: "", name: "Uploader", type: "human", role: "editor" };
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/api/media", mediaRouter);

const full: MediaFiles = {
  ...diskMediaFiles(),
  write: () => Promise.reject(new MediaStorageFull()),
  writeIfAbsent: () => Promise.reject(new MediaStorageFull()),
};

describe.skipIf(!isTestDatabase())("POST /api/media when the storage is full", () => {
  beforeAll(async () => { actor = await persistActor(await getWorkspaceId(), actor); });
  afterAll(() => useMediaFiles(diskMediaFiles()));

  const upload = async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#369" } }).png().toBuffer();
    const form = new FormData();
    form.append("file", new File([new Uint8Array(png)], "photo.png"));
    return app.request("/api/media", { method: "POST", body: form });
  };

  // The disk keeps FREE_SPACE_MARGIN_BYTES for the database and everything else: uploads cannot fill it to the last byte (#2053).
  it("refuses an upload that would leave the disk less than its margin, and takes it when there is room", async () => {
    const dir = mkdtempSync(join(tmpdir(), "onden-upload-room-"));
    try {
      useMediaFiles(diskMediaFiles(dir, async () => FREE_SPACE_MARGIN_BYTES - 1));
      const res = await upload();
      expect(res.status).toBe(507);
      expect(((await res.json()) as { error: string }).error).toBe("insufficient_storage");
      expect(readdirSync(dir)).toEqual([]);
      useMediaFiles(diskMediaFiles(dir, async () => FREE_SPACE_MARGIN_BYTES * 2));
      expect((await upload()).status).toBe(200);
      expect(readdirSync(dir)).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.each([["ONDEN_BROWSER_APP", "1"], ["ONDEN_DESKTOP_DATA_DIR", "/nowhere"]])("one's own computer (%s) keeps no margin back from its person", async (name, value) => {
    const dir = mkdtempSync(join(tmpdir(), "onden-upload-own-"));
    vi.stubEnv(name, value);
    try {
      useMediaFiles(diskMediaFiles(dir, async () => FREE_SPACE_MARGIN_BYTES - 1));
      expect((await upload()).status).toBe(200);
    } finally { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); }
  });

  it("answers 507 insufficient_storage and keeps neither a file nor an uploader record", async () => {
    useMediaFiles(full);
    const before = await uploadCount();
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#369" } }).png().toBuffer();
    const form = new FormData();
    form.append("file", new File([new Uint8Array(png)], "photo.png"));
    const res = await app.request("/api/media", { method: "POST", body: form });
    expect(res.status).toBe(507);
    expect(((await res.json()) as { error: string }).error).toBe("insufficient_storage");
    expect(await uploadCount()).toBe(before);
  });
});
