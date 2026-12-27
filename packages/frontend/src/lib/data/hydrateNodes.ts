import type { ContentNode } from "../api";
import { getNode } from "../appStore";
import { adoptBodies, hydrateInto, type AdoptBody, type Adoption } from "./syncEngine";

/** How long a text that arrived may wait for others before the screen gets it. */
const BATCH_MS = 500;

/** hydrateNode for many notes at once (a screen of links into them). Every change of the notes redraws each screen that
 *  reads them, so what arrives is put into the store together: once when all are read, and every BATCH_MS while some are
 *  still on their way. A server row whose note changed while it waited is left out: the change is newer than the answer. */
export async function hydrateNodes(ids: readonly string[]): Promise<void> {
  let waiting: (Adoption & { seen: ContentNode | undefined })[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    // Taking a refused note's text back always applies (its own check on the text is enough): skipping it would keep on
    // screen what the server no longer serves.
    const due = waiting.filter((a) => a.slimLength !== undefined || getNode(a.id) === a.seen);
    waiting = [];
    adoptBodies(due);
  };
  const later: AdoptBody = (id, when, fields, slimLength) => {
    waiting.push({ id, when, fields, slimLength, seen: getNode(id) });
    timer ??= setTimeout(flush, BATCH_MS);
  };
  await Promise.allSettled(ids.map((id) => hydrateInto(id, later)));
  flush();
}
