// Which kind of page the browser version is (lib/hostCapabilities.ts), in a build that may be one of the owner's devices
// (scripts/build-browser.mjs --local-node): asked of the worker once it is ready, before the app mounts.
//   "localNode"   this browser joined the owner's server (GET /api/peer/hub answers `joined`, with that server's address)
//   "localTrial"  anything else: not paired yet, paired but the notes not taken in, the transport switched off in the worker
//                 (the route is absent), or no answer — the page then works as the trial does, as it did before it joined
//
//   const { kind, hubUrl } = await browserHostKind(client); declareHost(kind, hubUrl);

import type { HostKind } from "../lib/hostCapabilities";
import { pageOrigin } from "../lib/pageUrl";
import type { WorkerClient } from "../lib/browserAppWorker";

type BrowserHost = { kind: Extract<HostKind, "localTrial" | "localNode">; hubUrl: string | null };
const TRIAL: BrowserHost = { kind: "localTrial", hubUrl: null };

/** The kind for an answer of GET /api/peer/hub (null: none, or not a JSON object), and the server's address when joined. Pure. */
function hostKindForHub(answer: unknown): BrowserHost {
  if (typeof answer !== "object" || answer === null) return TRIAL;
  const { state, hubUrl } = answer as { state?: unknown; hubUrl?: unknown };
  return state === "joined" && typeof hubUrl === "string" && hubUrl ? { kind: "localNode", hubUrl } : TRIAL;
}

export async function browserHostKind(client: Pick<WorkerClient, "request">): Promise<BrowserHost> {
  try {
    const response = await client.request(new Request(new URL("/api/peer/hub", pageOrigin()).href));
    return hostKindForHub(response.ok ? await response.json() : null);
  } catch {
    return TRIAL;
  }
}

/** What a build that may be a device does with the worker's answer and the browser's promise to keep this site's data (lib/storagePersist.ts
 *  requestPersistentStorage: true, false, or null when it cannot say). A device keeps one of the copies of the notes, not a cache: a browser that may clear
 *  it is no place for one (docs/architecture/proposals/local-node-account-mode-2026-12-07.md §7, §10 question 4), so without the promise — null included —
 *  a joined browser is no device, and the page is only a way to the server's own page ("onlineOnly"). Not joined: the trial, whatever the answer. Pure.
 *    pageFor({ kind: "localNode", hubUrl }, false)   // { kind: "onlineOnly", hubUrl, persisted: false } */
export function pageFor(host: BrowserHost, persisted: boolean | null): BrowserHost | { kind: "onlineOnly"; hubUrl: string; persisted: false | null } {
  if (host.kind !== "localNode" || persisted === true) return host;
  return { kind: "onlineOnly", hubUrl: host.hubUrl!, persisted };
}
