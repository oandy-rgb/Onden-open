// Sending the write sweep's requests to the assembled app as a workspace's owner, and waiting for what each one started
// (idempotentRetrySweep, properties/writeFault.property). The test file mocks `auth.js` and the workspace id; `session` is the object
// its auth mock reads the signed-in user from.

import { q } from "../../db.js";
import { awaitAllDispatchers, inflightNodeIds } from "../../services/dispatcherQueue.js";
import { awaitOutboxDrains } from "../../services/outbox.js";
import { getRestoreJob } from "../../services/backupRestoreJobs.js";
import { freshWorkspace } from "./roundTripWorld.js";
import { setModulesOn } from "./setModulesOn.js";
import { workspaceSwitch } from "./workspaceSwitch.js";
import { fillPath } from "./sweepFillPath.js";
import { snapshot, diffSnapshots } from "./workspaceSnapshot.js";
import type { SweepSide } from "./sweepWriteWorld.js";
import type { SweepRequest } from "./sweepWriteBodies.js";

export type Sent = { status: number; text: string };

export function sweepSender(app: { request: (path: string, init: RequestInit) => Response | Promise<Response> }, session: { externalId: string | null }, stamp: string) {
  async function sideOf(label: string): Promise<SweepSide> {
    const w = await freshWorkspace(label);
    await setModulesOn(w.ws, null);
    const ext = `retry-${label}-${stamp}`;
    await q(`UPDATE actors SET external_id = $2 WHERE id = $1`, [w.actor.id, ext]);
    return { ws: w.ws, owner: w.actor, ownerExternalId: ext };
  }

  /** `around` wraps the app's own answering of the request only: the work it leaves running (and this helper's waiting for
   *  it) is outside, as a fault aimed at the request must be. */
  async function send(who: SweepSide, method: string, route: string, req: SweepRequest, key?: string,
    around: (answer: () => Promise<Response>) => Promise<Response> = (answer) => answer()): Promise<Sent> {
    workspaceSwitch.ws = who.ws;
    session.externalId = who.ownerExternalId;
    const qs = req.query ? `?${new URLSearchParams(req.query).toString()}` : "";
    const headers: Record<string, string> = { ...req.headers, ...(key ? { "idempotency-key": key } : {}) };
    let body: BodyInit | undefined;
    if (req.raw) { headers["content-type"] = req.raw.contentType; body = req.raw.bytes as unknown as BodyInit; }
    else if (req.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(req.json); }
    try {
      const res = await Promise.race([
        around(async () => app.request(fillPath(route, req.params) + qs, { method, headers, body })),
        new Promise<Response>((_, reject) => setTimeout(() => reject(new Error(`${method} ${route} did not answer within 15s`)), 15_000)),
      ]);
      const text = await res.text();
      if (res.status === 202) await waitForRestoreJob(who, text);
      await backgroundSettled();
      return { status: res.status, text };
    } finally {
      session.externalId = null;
    }
  }

  /** A restore runs as a job after the request answered 202; it must end before the rows are compared. */
  async function waitForRestoreJob(who: SweepSide, text: string): Promise<void> {
    let job: { id: string } | undefined;
    try { job = (JSON.parse(text) as { job?: { id: string } }).job; } catch { return; }
    if (!job) return;
    for (let waited = 0; waited < 60_000; waited += 50) {
      const now = await getRestoreJob(who.owner.id, job.id);
      if (!now || now.status !== "running") return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("the restore job did not finish within 60s");
  }

  /** A publish names the preview it publishes: ask for it once, without a key, so both sends carry the same request. */
  async function settled(who: SweepSide, method: string, route: string, req: SweepRequest): Promise<SweepRequest> {
    if (method !== "POST" || route !== "/api/publish" || !req.json || typeof req.json !== "object" || "preview_hash" in req.json) return req;
    const preview = await send(who, "POST", "/api/publish/preview", { json: req.json });
    const hash = preview.status === 200 ? (JSON.parse(preview.text) as { hash?: string }).hash : undefined;
    return hash ? { ...req, json: { ...req.json, preview_hash: hash } } : req;
  }

  /** Work a request started and did not wait for: its cascades, and the outbox drains a route kicks after answering
   *  (an approved effect, a new feed's first fetch). A drain lasts as long as its effect (a DNS lookup, a fetch), so
   *  watching the rows for a quiet moment does not see it; waiting for the drain does. Each can start the other. */
  async function backgroundSettled(): Promise<void> {
    do {
      await awaitAllDispatchers();
      await awaitOutboxDrains();
    } while (inflightNodeIds().length > 0);
  }

  /** The workspace's rows once nothing more lands: some routes start their work after answering, and that is the first
   *  send's doing, not the retry's. */
  async function settledSnapshot(ws: string): Promise<Map<string, string>> {
    await backgroundSettled();
    let last = await snapshot(ws);
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 25));
      await backgroundSettled();
      const now = await snapshot(ws);
      if (diffSnapshots(last, now).length === 0) return now;
      last = now;
    }
    throw new Error("the workspace did not settle within about a second");
  }

  return { sideOf, send, settled, settledSnapshot };
}
