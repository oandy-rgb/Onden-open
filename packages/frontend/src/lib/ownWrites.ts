// Which "changed" ticks announce nothing but what this page has just saved (issue #3281). The one place that decides
// it; lib/liveInvalidation.ts asks, lib/data/writePositions.ts reports the writes.
//
// A QUIET write is one whose result the page already shows: note text, a board's layout, a drawing. Each commits one
// event, and its answer says that event's id (EVENT_POSITION_HEADER). Ids are handed out in order, so when EVERY id
// after the last tick is one of these, nobody else wrote in between and nothing else happened on the server. Any id
// not known here (another device, another tab, a derived event, a write that committed several) makes the answer no,
// and the tick is refetched at once. A "yes" never drops a refetch, it only puts it off until the saving pauses; so a
// wrong answer either way (a restored server reusing ids) costs a late or an extra read, never a missed change.

import { BOARD_INK_ATTR, NOTE_INK_ATTR } from "@onden/markdown/contract";
import { registerModuleState } from "./moduleState";

const REMEMBERED = 1_000;
const BODY_SAVE_FIELDS = new Set(["markdown", "base_markdown", "based_on_version", "body_change", "cursor_state", "return_tasks"]);
const DRAWING_PATH = new RegExp(`^/api/nodes/[^/]+/attributes/(ink_data|${BOARD_INK_ATTR}|${NOTE_INK_ATTR}|pdf_annotations)$`);

const positions = new Set<number>();
const inFlight = new Set<Promise<void>>();

function isQuiet(path: string, init: RequestInit | undefined): boolean {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method === "PATCH" && /^\/api\/boards\/[^/]+$/.test(path)) return true;
  if (method === "PUT" && DRAWING_PATH.test(path)) return true;
  if (method !== "PATCH" || !/^\/api\/nodes\/[^/]+$/.test(path) || typeof init?.body !== "string") return false;
  try {
    const fields = Object.keys(JSON.parse(init.body) as object);
    return fields.includes("markdown") && fields.every((field) => BODY_SAVE_FIELDS.has(field));
  } catch {
    return false;
  }
}

/** A request is leaving. Returns what to call once it is answered or has failed. */
export function ownWriteStarted(path: string, init: RequestInit | undefined): () => void {
  if (!isQuiet(path, init)) return () => {};
  let done!: () => void;
  const settled = new Promise<void>((resolve) => { done = resolve; });
  inFlight.add(settled);
  return () => { inFlight.delete(settled); done(); };
}

/** A write was accepted at `position`. */
export function ownWriteAccepted(path: string, init: RequestInit | undefined, position: string): void {
  if (!isQuiet(path, init)) return;
  positions.add(Number(position));
  if (positions.size > REMEMBERED) positions.delete(positions.values().next().value!);
}

/** The quiet writes on their way now (a tick may overtake its write's answer), or null when there are none. */
export function ownWritesSettled(): Promise<unknown> | null {
  return inFlight.size ? Promise.all(inFlight) : null;
}

/** Whether every event after `after` up to `latest` is a quiet write of this page. */
export function onlyOwnWrites(after: number, latest: number): boolean {
  // A tick that does not say where it is (NaN, undefined) fails this test: refetch.
  if (!(latest > after && latest - after <= positions.size)) return false;
  for (let id = after + 1; id <= latest; id++) if (!positions.has(id)) return false;
  return true;
}

function resetOwnWrites(): void {
  positions.clear();
  inFlight.clear();
}
registerModuleState({ name: "ownWrites", scope: "page", clear: resetOwnWrites });
