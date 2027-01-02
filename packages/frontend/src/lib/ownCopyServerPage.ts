// The server page's half of changing this browser to keeping its own copy (docs/architecture/browser-app.md §24): it saves and sends what it
// holds, answers the other tabs (lib/ownCopyHandoff.ts), and in the tab that came back from setting the copy up takes the last step
// (lib/deviceMode.ts chooseOwnCopy). Fetched after the page is up (components/workspace/WorkspaceOverlays.tsx), not part of the boot JS.
import { addToast } from "./appStore";
import { flushPendingWrites, letGo } from "./data";
import { chooseOwnCopy, ownCopyChosen, takeFinishMark } from "./deviceMode";
import { t } from "./i18n";
import { answerOwnCopyHandoff, type HandoffScreen } from "./ownCopyHandoff";

/** How long what is being taken over or sent is waited for before the page says it is still held (the asking page waits longer). */
const SEND_WITHIN_MS = 20_000;

/** The editor's save first, so that what was just typed is in the queue that is sent. Answers what is still only here: what an earlier tab
 *  left is taken over by this page as it starts, so that is given a while. */
export async function stopAndSend(withinMs = SEND_WITHIN_MS): Promise<number> {
  const until = Date.now() + withinMs;
  for (;;) {
    await letGo.heldHere();
    await flushPendingWrites();
    const held = await letGo.heldHere();
    if (held === 0 || Date.now() >= until) return held;
    await new Promise((done) => setTimeout(done, 1000));
  }
}

/** Returns how to stop. */
export function watchOwnCopyChange(show: (screen: HandoffScreen) => void): () => void {
  let stop: (() => void) | undefined;
  let stopped = false;
  const answer = () => { if (!stopped) stop = answerOwnCopyHandoff(stopAndSend, show, { chosen: ownCopyChosen }); };
  if (!takeFinishMark()) answer();
  else {
    // this tab asks the others: it answers them only once its own asking is over
    show({ kind: "stopped" });
    void chooseOwnCopy(stopAndSend).then((refused) => {
      if (!refused) return;
      show({ kind: "held", held: refused.held, why: refused.elsewhere ? "elsewhere" : "here" });
      answer();
    }, () => { show({ kind: "none" }); addToast(t("This choice could not be saved, so nothing was changed. Try again."), "error"); answer(); });
  }
  return () => { stopped = true; stop?.(); };
}
