// What the random runs of the sync simulator are counted for: each operation, and each state of the network, the server
// and the devices that the invariants are meant to be judged in. Read from what the server handled, never from the ops.
import { q } from "../../../db.js";
import type { Tally } from "../propsConfig.js";
import { SIM_KINDS, type Op, type World } from "./ops.js";
import type { Handled } from "./server.js";

const ok = (h: Handled) => h.status < 300;
const writes = (method: string, path: RegExp, also: (h: Handled) => boolean = () => true) =>
  (h: Handled) => ok(h) && h.method === method && path.test(h.path) && also(h);

/** States read off one accepted (or refused) request. */
const BY_REQUEST: Array<[state: string, is: (h: Handled) => boolean]> = [
  ["write applied, reply lost", (h) => ok(h) && h.replyLost],
  ["write refused by the server", (h) => h.status >= 400],
  ["deleted note restored", writes("POST", /\/undelete$/)],
  ["task ticked off", writes("PATCH", /^\/api\/tasks\//, (h) => h.body?.status === "done")],
  ["card graded", writes("POST", /\/grade$/)],
  ["grade undone", writes("POST", /\/undo-grade$/)],
  ["card put off until tomorrow", writes("POST", /\/tomorrow$/)],
  ["saved view changed", writes("PATCH", /\/views\//)],
  ["saved view deleted", writes("DELETE", /\/views\//)],
  ["board saved", writes("PATCH", /^\/api\/boards\//)],
  ["handwriting saved", writes("PUT", /\/attributes\/ink_data$/)],
];

export const SIM_STATES: readonly string[] = [
  ...SIM_KINDS.map((kind) => `op ${kind}`),
  "request lost before the server", "delayed request delivered late", "same write arrived twice",
  "device reconnected with writes queued", "body conflict recorded",
  ...BY_REQUEST.map(([state]) => state),
];

/** The states that need several operations in one order, each accepted: a random round gets there only now and then, so
 *  this list is played once after them and counted too. */
export const COVERAGE_OPS: Op[] = [
  { kind: "setCard", client: 0, note: 0, on: true, fate: "deliver" },
  { kind: "reviewOpen", client: 0 },
  { kind: "grade", client: 0, card: 0, rating: 3, fate: "deliver" },
  { kind: "undoGrade", client: 0, fate: "deliver" },
  { kind: "tomorrow", client: 0, card: 0, fate: "deliver" },
  { kind: "view", client: 0, owner: "tag", of: 0, how: "create", pick: 0, n: 1, fate: "deliver" },
  { kind: "view", client: 0, owner: "tag", of: 0, how: "filter", pick: 0, n: 1, fate: "deliver" },
  { kind: "view", client: 0, owner: "tag", of: 0, how: "delete", pick: 0, n: 1, fate: "deliver" },
  { kind: "createLooseTask", client: 0, day: null, fate: "deliver" },
  { kind: "patchTask", client: 0, task: 0, how: "complete", day: 0, fate: "deliver" },
  { kind: "delete", client: 0, note: 2, fate: "deliver" },
  { kind: "undelete", client: 0, pick: 0, fate: "deliver" },
];

export async function countSimRun(tally: Tally, world: World, workspaceId: string, ops: readonly Op[]): Promise<void> {
  for (const op of ops) tally.hit(`op ${op.kind}`);
  const { server } = world;
  tally.hit("request lost before the server", server.lostRequests);
  tally.hit("delayed request delivered late", server.lateArrivals);
  tally.hit("device reconnected with writes queued", world.reconnectedWithQueue);
  const keys = new Set<string>();
  for (const h of server.handled) {
    if (h.idemKey && keys.has(h.idemKey)) tally.hit("same write arrived twice");
    if (h.idemKey) keys.add(h.idemKey);
    for (const [state, is] of BY_REQUEST) if (is(h)) tally.hit(state);
  }
  const notes = [...world.ordinal.keys()];
  const found = await q<{ n: string }>(`SELECT count(*)::text AS n FROM domain_events WHERE workspace_id = $1 AND event_type = 'BODY_CONFLICT' AND target_id = ANY($2::text[])`, [workspaceId, notes]);
  tally.hit("body conflict recorded", Number(found.rows[0]!.n));
}
