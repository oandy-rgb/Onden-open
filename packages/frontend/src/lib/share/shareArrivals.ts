// The work behind useIncomingShare (shareInbox.ts): take what the sources hold,
// turn it into one share, and watch for more. It loads right after the
// workspace opens, not in the boot JS.

// Direct import: through the index Rollup warns of a cross-chunk cycle (lib/data/index.ts re-exports reads.ts).
// eslint-disable-next-line onden/module-entry
import { reads } from "../data/reads";
import { arrivalForThisAccount } from "../captureArrival";
import { registerModuleState } from "../moduleState";
import type { IncomingShare } from "./shareInbox";
import { parseSharePayload, type RawShare } from "./sharePayload";
import { draftWithTitle, mergeShares } from "./shareForms";
import { shareIntentPlugin, takeNativeShare, takeWebShares } from "./shareSources";

let nextId = 1;
// Shares taken from their source but not yet handed to a mounted workspace:
// a remount (or a second take racing the first) picks them up, so a share
// that left the stash is never lost on the way.
let undelivered: RawShare[] = [];
let initialTaken = false;

async function collect(initial: RawShare | null): Promise<void> {
  if (initial && !initialTaken) {
    initialTaken = true;
    const own = arrivalForThisAccount(initial);
    if (own) undelivered.push(own);
  }
  undelivered.push(...await takeWebShares());
  const native = await takeNativeShare();
  if (native) undelivered.push(native);
}

/** Hand every share to `setShare`: those waiting now (`initial`: the GET share BuilderApp read from the URL)
 *  and those that arrive until the returned function is called. */
export function watchShares(
  initial: RawShare | null,
  isOnline: () => boolean,
  setShare: (next: IncomingShare | ((current: IncomingShare | null) => IncomingShare | null)) => void,
): () => void {
  let alive = true;
  const deliver = () => {
    if (!alive) return;
    const raws = undelivered;
    undelivered = [];
    const capture = mergeShares(raws.map(parseSharePayload).filter((s) => s.draft || s.images.length || s.skipped.length));
    if (!capture) return;
    const id = nextId++;
    setShare({ ...capture, id });
    // The page's own title, when the server can fetch it; offline the
    // draft keeps the shared title or the bare URL.
    if (capture.url && isOnline()) {
      reads.workspace.linkTitle(capture.url)
        .then((title) => {
          const titled = draftWithTitle(capture, title);
          if (alive && titled !== capture.draft) {
            setShare((current) => current?.id === id ? { ...current, titledDraft: titled } : current);
          }
        })
        .catch(() => { /* keep the URL as it was shared */ });
    }
  };
  void collect(initial).then(deliver);

  // While the app is open, Android re-focuses it with a new share; an
  // installed PWA is navigated to `/?capture=1` instead (a fresh page load).
  let removeListener: (() => void) | null = null;
  void shareIntentPlugin()
    .then((plugin) => plugin?.addListener("shareReceived", () => { void collect(null).then(deliver); }))
    .then((handle) => {
      if (!handle) return;
      if (alive) removeListener = () => { void handle.remove(); };
      else void handle.remove();
    })
    .catch(() => {});
  return () => { alive = false; removeListener?.(); };
}

// The page keeps it as long as it lives; a test starts with nothing taken.
registerModuleState({ name: "shareArrivals", scope: "page", clear: () => { undelivered = []; initialTaken = false; } });
