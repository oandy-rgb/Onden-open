// Going on with a change bundle left in this node's inbox NOW, not at the runner's five-minute pass (services/stampedJoin.ts startResumingReceivedChangeBundles):
// while a bundle is in the inbox every exchange is answered `peer_busy` (spine/stampedInbox.ts), so a bundle a request stopped taking on a lost connection, or one an
// exchange meets, is taken or given up within seconds of the database coming back.
// The taking itself is the join service's (services/stampedJoin.ts, the one caller of the import entry): its runner hands it in.
//   useInboxResume((options) => resumeChangeBundles(options));   // the host's runner, once (stampedJoin.ts startResumingReceivedChangeBundles)
//   goOnInBackground(workspaceId);                                // a request left an inbox behind, or an exchange met peer_busy (services/peerExchange.ts)
import { runOnHost } from "../backgroundJobs.js";
import { onBeforePoolEnd } from "../dbClose.js";
import { log } from "../logger.js";

/** spine/stampedImport.ts resumeChangeBundles, for one workspace whose feed ended. */
type Resume = (options: { feedEnded: string }) => Promise<Array<{ workspaceId: string; outcome: "taken" | "given up" | "failed"; code?: string; error?: string }>>;

export const logResumed = (d: { outcome: string; code?: string; error?: string }) =>
  log[d.outcome === "taken" ? "info" : "warn"]("sync", `a change bundle left in the inbox was ${d.outcome}${d.code ? ` (${d.code})` : ""}${d.error ? `: ${d.error}` : ""}`);

let resume: Resume | null = null;
/** The host's runner (services/stampedJoin.ts startResumingReceivedChangeBundles: the server, the desktop, the browser version while it is a device) hands in how
 *  to go on with an inbox; null takes it back (a test). Without one goOnSoon does nothing: a process that runs no runner (a test of several nodes in one process,
 *  whose pool may point at another node by the time a timer fires) is left alone. */
export function useInboxResume(next: Resume | null): void {
  resume = next;
}
/** Whether this host goes on with inboxes (useInboxResume was given one). */
export const inboxRunnerRunning = (): boolean => resume !== null;

/** The waits before each try of goOnSoon (ms): the first soon after the failure, then longer while the database is still away; after the last, the five-minute pass. */
const GO_ON_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000, 15_000, 15_000, 15_000];
const goingOn = new Set<string>();
/** The goOnSoon loops running, and the way to cut each one's wait short: closing the database stops them before it ends the pool (a try in flight finishes). */
const goOnLoops = new Set<Promise<unknown>>();
const wakeUps = new Set<() => void>();
let stopping = false;
onBeforePoolEnd("go-on-with-inbox", {
  pending: () => goOnLoops.size,
  drain: async () => { stopping = true; for (const wake of wakeUps) wake(); await Promise.all([...goOnLoops]); },
});

/** A bundle a request stopped taking on a failure that is no refusal (spine/stampedImport.ts inboxLeftBehind), or an exchange refused `peer_busy` while no request
 *  of this process is taking one (services/peerExchange.ts): until the inbox is taken or given up the node answers every exchange `peer_busy`, so it is gone on with now (a database that came back after a blip takes it within seconds), not at the next five-minute pass. Tries
 *  after each of `waits` until the inbox is taken, given up, or another runner has it; a try that fails counts as an attempt of the inbox (MAX_INBOX_ATTEMPTS),
 *  one that cannot reach the database does not. Through the host's queue, as the periodic pass. Resolves with the last outcome ("tried" when the waits ran out).
 *    await goOnSoon(workspaceId);   (callers outside: goOnInBackground) */
function goOnSoon(workspaceId: string, waits: readonly number[] = GO_ON_WAITS_MS): Promise<"taken" | "given up" | "not here" | "tried"> {
  if (goingOn.has(workspaceId) || stopping || !resume) return Promise.resolve("not here");
  const loop = goOnLoop(workspaceId, waits);
  goOnLoops.add(loop);
  return loop.finally(() => goOnLoops.delete(loop));
}

/** goOnSoon without waiting for it (a request that left an inbox behind, an exchange that met peer_busy): it runs on its own, and closing the database waits for it. */
export function goOnInBackground(workspaceId: string): void {
  void goOnSoon(workspaceId);
}

async function goOnLoop(workspaceId: string, waits: readonly number[]): Promise<"taken" | "given up" | "not here" | "tried"> {
  goingOn.add(workspaceId);
  try {
    for (const ms of waits) {
      await new Promise<void>((resolve) => {
        const wake = () => { clearTimeout(t); wakeUps.delete(wake); resolve(); };
        const t = setTimeout(wake, ms);
        t.unref?.();
        wakeUps.add(wake);
      });
      if (stopping) return "tried";
      try {
        const goOn = resume;
        if (!goOn) return "not here";
        const mine = (await runOnHost(() => goOn({ feedEnded: workspaceId }))).filter((d) => { logResumed(d); return d.workspaceId === workspaceId; });
        // not listed: the inbox is empty, or a request of this process is taking it now (it is that request's again)
        if (!mine.length) return "not here";
        const outcome = mine[0]!.outcome;
        if (outcome !== "failed") return outcome;
      } catch (err) {
        log.warn("sync", "a change bundle left in the inbox could not be gone on with yet", { err });
      }
    }
    return "tried";
  } finally {
    goingOn.delete(workspaceId);
  }
}
