import type { DrawTier } from "../../lib/ink";

// One picture is drawn at a time per PDF. pdf.js paints on the main thread, so drawing several pages
// at once only makes each slower and the one the view is on waits for the rest, and several pages and
// their previews ask at once. The queue starts the most wanted next (ranks below) — and when a more wanted page
// asks while a less wanted one is being drawn, that draw is cancelled and goes back in the queue. A
// page that is no longer wanted leaves it (queued) or is cancelled (drawing). A draw that never ends is
// cancelled after STUCK_MS so the next one can start, and asked for once more (`onStuck` says so); time
// in the background does not count, because the browser holds a draw back while the page is hidden.

/** What drawing a picture hands back: when it is over, and a way to stop it. pdf.js's RenderTask. */
interface DrawJob {
  promise: Promise<unknown>;
  cancel(): void;
  /** The draw was stuck a second time and will not be started again. */
  givenUp?(): void;
}

/** The priority of a request that must not start now (it waits for the view to be still); the queue looks again on `reconsider`. */
export const NOT_NOW = Infinity;

/** A draw that has run this long is taken to be stuck (pdf.js has no limit of its own). */
const STUCK_MS = 30_000;

export interface DrawQueue {
  /** Asks for a draw. `priority` is read each time the queue picks or checks for a more wanted request
   *  (lower first; ties in the order asked), because a page moves between tiers while it waits. `start`
   *  begins the draw when it is its turn — again if it was cancelled to let a more wanted one through —
   *  and may return null (nothing to draw). The returned function withdraws the request. */
  enqueue(priority: () => number, start: () => DrawJob | null): () => void;
  /** Priorities changed (a page came on screen): let a more wanted waiting request take over a running one. */
  reconsider(): void;
  /** Whether anything ranked before `rank` is still to be drawn: what else wants the main thread waits for it. */
  ahead(rank: number): boolean;
  /** `listener` is told when `ahead` may have changed. */
  subscribe(listener: () => void): void;
}

/** The whole part of a rank is its class, which alone takes a running draw's place; the fraction orders a class, and a page
 *  that only came nearer than another of its class does not cancel it. */
const classOf = (rank: number) => Math.floor(rank);

export function createDrawQueue(onStuck: () => void = () => {}, isHidden: () => boolean = () => false): DrawQueue {
  interface Entry { priority: () => number; start: () => DrawJob | null; stuck: number }
  const waiting: Entry[] = [];
  let running: { entry: Entry; job: DrawJob; timer: ReturnType<typeof setTimeout> } | null = null;
  let scheduled = false;
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of listeners) listener(); };

  const best = () => {
    let at = -1;
    let least = NOT_NOW;
    for (let i = 0; i < waiting.length; i++) {
      const priority = waiting[i]!.priority();
      if (priority < least) { least = priority; at = i; }
    }
    return at;
  };

  /** Every turn of the queue ends by saying so: entries leave it by ending, by having nothing to draw, or by sticking. */
  const turn = () => { next(); changed(); };

  const next = () => {
    if (running) {
      // A more wanted request takes the place of the one being drawn, which waits its turn again.
      const at = best();
      if (at < 0 || classOf(waiting[at]!.priority()) >= classOf(running.entry.priority())) return;
      const { entry, job, timer } = running;
      running = null;
      clearTimeout(timer);
      waiting.push(entry);
      job.cancel();
    }
    for (let at = best(); at >= 0; at = best()) {
      const entry = waiting.splice(at, 1)[0]!;
      const job = entry.start();
      if (!job) continue;
      const watch = (): ReturnType<typeof setTimeout> => setTimeout(() => {
        if (running?.job !== job) return;
        if (isHidden()) { running.timer = watch(); return; }
        running = null;
        job.cancel();
        onStuck();
        if (entry.stuck++ < 1) waiting.push(entry); // once more; a second time it is given up
        else job.givenUp?.();
        turn();
      }, STUCK_MS);
      const timer = watch();
      running = { entry, job, timer };
      const done = () => { if (running?.job === job) { clearTimeout(running.timer); running = null; turn(); } };
      job.promise.then(done, done);
      return;
    }
  };

  /** Starting waits for the end of the current batch of changes (a scroll takes several pages out of
   *  reach at once; each withdrawal must not start the next page only to be cancelled by the one after). */
  const soon = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; turn(); });
  };

  return {
    enqueue(priority, start) {
      const entry: Entry = { priority, start, stuck: 0 };
      waiting.push(entry);
      soon();
      return () => {
        const at = waiting.indexOf(entry);
        if (at >= 0) { waiting.splice(at, 1); soon(); return; }
        if (running?.entry === entry) {
          const { job, timer } = running;
          running = null;
          clearTimeout(timer);
          job.cancel();
          soon();
        }
      };
    },
    reconsider: soon,
    ahead: (rank) => (running !== null && running.entry.priority() < rank) || waiting.some((entry) => entry.priority() < rank),
    subscribe: (listener) => { listeners.add(listener); },
  };
}

// The order of what wants the main thread for a document's pages, lower first. Only the sharp pictures of the pages on the
// screen hold text back (textQueue.ts); the previews filled in while nothing moves (pagePreviews.ts) come last.
const SHARP_ON_SCREEN_RANK = 0; // and 1, redrawing one
export const TEXT_RANK = 2;
export const PREVIEW_ON_SCREEN_RANK = 2;
const SHARP_NEAR_RANK = 3; // and 4
const SHARP_FAR_RANK = 5; // and 6
export const PREVIEW_FILL_RANK = 10;

/** How much the queue wants a page's sharp picture. A page without one goes before the same page redrawing one (at a new
 *  zoom); within that, on the screen before near it before out of reach; within that, the nearer the middle of the view
 *  (`fromCentre`, 0 there and under 1 anywhere). */
export function drawRank(tier: DrawTier, near: boolean, hasPicture: boolean, fromCentre: number): number {
  const place = tier === "onScreen" ? SHARP_ON_SCREEN_RANK : near || tier === "near" ? SHARP_NEAR_RANK : SHARP_FAR_RANK;
  return place + (hasPicture ? 1 : 0) + fromCentre;
}
