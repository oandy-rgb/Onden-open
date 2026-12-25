// Restoring a full backup the way Settings does it, through the assembled app and its middleware (app.ts): download the zip,
// upload it, preview, apply WITH an Idempotency-Key, poll the job. The test file mocks ../auth.js (the signed-in person) and
// getWorkspaceId (workspaceSwitch); `send` decides how a request reaches the app (straight, or through the browser app's queue).

import { randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import type { RestoreJob, RestoreMode } from "@onden/contract";
import { q } from "../../db.js";
import { MediaStorageFull, mediaFiles } from "../../services/mediaFiles.js";
import type { ActorCtx } from "../../types.js";
import { freshWorkspace } from "./roundTripWorld.js";
import { makeSpace } from "./spaceFixtures.js";
import { workspaceSwitch } from "./workspaceSwitch.js";

export const signedIn = { externalId: null as string | null };
export type Send = (path: string, init?: RequestInit) => Promise<Response>;

type Person = { ws: string; owner: ActorCtx; externalId: string; personal: string };

async function person(label: string): Promise<Person> {
  const { ws, actor } = await freshWorkspace(label);
  const externalId = `${label}-${randomUUID()}`;
  await q(`UPDATE actors SET external_id = $2 WHERE id = $1`, [actor.id, externalId]);
  const personal = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE owner_actor_id = $1 AND kind = 'personal'`, [actor.id])).rows[0]!.id;
  return { ws, owner: actor, externalId, personal };
}

function become(who: Person): void {
  workspaceSwitch.ws = who.ws;
  signedIn.externalId = who.externalId;
}

async function json<T>(res: Response, status: number[] = [200]): Promise<T> {
  const text = await res.text();
  expect(status, `${res.status} ${text}`).toContain(res.status);
  return JSON.parse(text) as T;
}

const post = (body: unknown, key: string): RequestInit => ({
  method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body),
});

const titlesIn = async (ws: string): Promise<string[]> => (await q<{ title: string }>(
  `SELECT title FROM content_nodes WHERE workspace_id = $1 AND deleted_at IS NULL AND title LIKE 'Kept %' ORDER BY title`, [ws])).rows.map((r) => r.title);

/** Two notes written in one workspace, as the zip a person downloads. */
export async function downloadedBackup(send: Send): Promise<Buffer> {
  const writer = await person("backup-writer");
  become(writer);
  for (const title of ["Kept one", "Kept two"]) {
    await json(await send("/api/nodes", post({ title, markdown: `text of ${title}`, space_id: writer.personal }, randomUUID())), [200, 201]);
  }
  const res = await send("/api/backup/full.zip");
  expect(res.status).toBe(200);
  return Buffer.from(await res.arrayBuffer());
}

/** A restore that fails before anything is committed (no room for the files), then asked again once there is room: the
 *  second try restores. The request that started the failed job must not have spent the job's key. */
export async function restoreAfterAFailure(send: Send, zip: Buffer): Promise<void> {
  const reader = await person("backup-reader-full");
  become(reader);
  const { upload_id } = await json<{ upload_id: string }>(
    await send("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) }));
  const restore = async (): Promise<RestoreJob> => {
    let { job } = await json<{ job: RestoreJob }>(
      await send(`/api/backup/restore/${upload_id}/apply`, post({ space_id: reader.personal, mode: "merge" }, randomUUID())), [200, 202]);
    for (let i = 0; job.status === "running" && i < 600; i++) {
      await new Promise((r) => setTimeout(r, 50));
      ({ job } = await json<{ job: RestoreJob }>(await send(`/api/backup/restore/jobs/${job.id}`)));
    }
    return job;
  };

  const full = vi.spyOn(mediaFiles(), "assertRoom").mockRejectedValueOnce(new MediaStorageFull());
  expect(await restore()).toMatchObject({ status: "failed", error: "insufficient_storage", event_id: null, retryable: true });
  full.mockRestore();
  expect(await titlesIn(reader.ws)).toEqual([]);

  const second = await restore();
  expect({ status: second.status, error: second.error }).toEqual({ status: "done", error: null });
  expect(await titlesIn(reader.ws)).toEqual(["Kept one", "Kept two"]);
}

/** Restore `zip` into a new workspace in `mode`, then ask again twice as a retry would, and check the notes came back once. */
export async function restoreAndRetry(send: Send, zip: Buffer, mode: RestoreMode): Promise<void> {
  const reader = await person(`backup-reader-${mode}`);
  const target = mode === "empty" ? await makeSpace(reader.ws, "Empty", [{ id: reader.owner.id, permission: "edit" }]) : reader.personal;
  become(reader);
  const { upload_id } = await json<{ upload_id: string }>(
    await send("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) }));
  await json(await send(`/api/backup/restore/${upload_id}/preview?space=${target}&mode=${mode}`));

  // A page installed before this fix sends the upload id as the key; it has to work too.
  const apply = (key: string) => send(`/api/backup/restore/${upload_id}/apply`, post({ space_id: target, mode }, key));
  let { job } = await json<{ job: RestoreJob }>(await apply(upload_id), [200, 202]);
  for (let i = 0; job.status === "running" && i < 600; i++) {
    await new Promise((r) => setTimeout(r, 50));
    ({ job } = await json<{ job: RestoreJob }>(await send(`/api/backup/restore/jobs/${job.id}`)));
  }
  expect({ status: job.status, error: job.error }).toEqual({ status: "done", error: null });
  expect(await titlesIn(reader.ws)).toEqual(["Kept one", "Kept two"]);

  // Pressing Restore again after a lost reply: the same key is acknowledged, a new one finds the same job. Neither restores again.
  expect((await apply(upload_id)).status).toBe(200);
  const again = await json<{ job: RestoreJob }>(await apply(randomUUID()));
  expect(again.job.id).toBe(job.id);
  expect(await titlesIn(reader.ws)).toEqual(["Kept one", "Kept two"]);
}
