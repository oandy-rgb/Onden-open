// Changing this browser to keeping its own copy, while other tabs still have the server page open (docs/architecture/browser-app.md §24).
// Once the choice is written, public/sw.js sends "/" to the own copy, so what a server page still holds then would never be sent. So the
// page writing the choice first asks every server page of this origin to stop editing, save and send; the choice is written only when none
// holds anything. After it, those pages go to the own copy; a page that still holds something stays, says so, and lets the person go on.
//
// A server page that could not be asked (frozen, or kept in the back/forward cache) looks for the choice when it comes back, and then
// does the same.
//
//   const held = await askServerPagesToLetGo()   // before writing the choice: 0, or how many things some server page holds
//   tellServerPages(true)                        // the choice is written: every server page goes over
//   answerOwnCopyHandoff(stopAndSend, show, { chosen })   // a server page: returns how to stop listening
import { onAppResume } from "./appResume";
import { registerModuleState } from "./moduleState";
import { leaveFor } from "./pageUrl";
import { randomUUID } from "./uuid";

/** Where the server serves the browser version (packages/frontend/docker/Dockerfile). public/sw.js has the same value. */
export const OWN_COPY_PATH = "/own/";
const CHANNEL = "onden-own-copy-handoff";
/** How long the asking page waits for the server pages to say they are there. An open page answers at once, even in the background. */
const ANSWER_WITHIN_MS = 1_500;
/** How long a server page may take to save and send. One that has not answered by then is taken to hold something. */
const SENT_WITHIN_MS = 60_000;

type Message =
  | { kind: "ask"; ask: string }
  | { kind: "stopped"; ask: string; page: string }
  | { kind: "held"; ask: string; page: string; held: number }
  | { kind: "done"; ask: string; chosen: boolean };

/** What a server page shows: `stopped` covers the page (no typing); `held` says what is still unsent, and `why` which case it is: on this
 *  page or on another tab with nothing changed, or on this page after the choice was written. */
export type HandoffScreen = { kind: "none" } | { kind: "stopped" } | { kind: "held"; held: number; why: "here" | "elsewhere" | "chosen" };

const open = (): BroadcastChannel | null => (typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL));
let asking: { channel: BroadcastChannel; ask: string } | null = null;
registerModuleState({ name: "ownCopyHandoff", scope: "page", clear: () => { asking?.channel.close(); asking = null; } });

/** Asks every server page of this origin to stop, save and send. Resolves with how many things they still hold (0: the choice may be written);
 *  until `tellServerPages`, the pages that answered stay stopped. Without BroadcastChannel no other tab can be asked, and 0 is answered. */
export function askServerPagesToLetGo({ answerWithinMs = ANSWER_WITHIN_MS, sentWithinMs = SENT_WITHIN_MS } = {}): Promise<number> {
  const channel = open();
  if (!channel) return Promise.resolve(0);
  const ask = randomUUID();
  asking = { channel, ask };
  const stopped = new Set<string>();
  const held = new Map<string, number>();
  return new Promise((resolve) => {
    let answering: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (answering) clearTimeout(answering);
      clearTimeout(waiting);
      channel.onmessage = null;
      // a page that stopped and did not say what it holds is taken to hold something
      resolve([...stopped].reduce((sum, page) => sum + (held.get(page) ?? 1), 0));
    };
    const settled = () => { if (answering === null && [...stopped].every((page) => held.has(page))) finish(); };
    const waiting = setTimeout(finish, answerWithinMs + sentWithinMs);
    answering = setTimeout(() => { answering = null; settled(); }, answerWithinMs);
    channel.onmessage = (event: MessageEvent<Message>) => {
      const message = event.data;
      if (message.ask !== ask) return;
      if (message.kind === "stopped") stopped.add(message.page);
      else if (message.kind === "held") { stopped.add(message.page); held.set(message.page, message.held); settled(); }
    };
    channel.postMessage({ kind: "ask", ask } satisfies Message);
  });
}

/** Ends the asking: `chosen` sends the stopped server pages to the own copy; otherwise they go on as before. */
export function tellServerPages(chosen: boolean): void {
  if (!asking) return;
  asking.channel.postMessage({ kind: "done", ask: asking.ask, chosen } satisfies Message);
  asking.channel.close();
  asking = null;
}

/** On a server page: answers the asking, and looks for the choice when the page comes back to the front. `stopAndSend` finishes the editor's
 *  save, sends what is queued and says how much is still only here; `show` draws the cover; `chosen` reads whether the choice is written.
 *  Returns how to stop listening. */
export function answerOwnCopyHandoff(stopAndSend: () => Promise<number>, show: (screen: HandoffScreen) => void, { chosen, untoldAfterMs = ANSWER_WITHIN_MS + SENT_WITHIN_MS + 30_000 }: { chosen: () => Promise<boolean>; untoldAfterMs?: number }): () => void {
  let going = false;
  /** The choice is written: save and send, and go over only with nothing left. */
  const goOver = async () => {
    if (going) return;
    going = true;
    show({ kind: "stopped" });
    const left = await stopAndSend().catch(() => 1);
    going = false;
    if (left === 0) leaveFor(OWN_COPY_PATH);
    else show({ kind: "held", held: left, why: "chosen" });
  };
  const stopResume = onAppResume(() => { void chosen().then((written) => { if (written) void goOver(); }); });
  const channel = open();
  if (!channel) return stopResume;
  const page = randomUUID();
  /** What this page answered the last asking with: a page that holds something does not go over when told. */
  const answered = new Map<string, number>();
  /** The asking page may close before it says how it ended: this page is not left covered for ever. */
  let untold: ReturnType<typeof setTimeout> | null = null;
  const forget = () => { if (untold) clearTimeout(untold); untold = null; };
  channel.onmessage = (event: MessageEvent<Message>) => {
    const message = event.data;
    if (message.kind === "ask") {
      channel.postMessage({ kind: "stopped", ask: message.ask, page } satisfies Message);
      show({ kind: "stopped" });
      forget();
      untold = setTimeout(() => {
        const held = answered.get(message.ask) ?? 0;
        answered.delete(message.ask);
        show(held > 0 ? { kind: "held", held, why: "here" } : { kind: "none" });
      }, untoldAfterMs);
      void stopAndSend().catch(() => 1).then((held) => {
        answered.set(message.ask, held);
        channel.postMessage({ kind: "held", ask: message.ask, page, held } satisfies Message);
      });
    } else if (message.kind === "done") {
      forget();
      const held = answered.get(message.ask);
      answered.delete(message.ask);
      // a page opened after the asking was not stopped: it saves and sends now
      if (held === undefined && message.chosen) void goOver();
      else if (message.chosen && held === 0) leaveFor(OWN_COPY_PATH);
      else show(held !== undefined && held > 0 ? { kind: "held", held, why: message.chosen ? "chosen" : "here" } : { kind: "none" });
    }
  };
  return () => { stopResume(); forget(); channel.onmessage = null; channel.close(); };
}
