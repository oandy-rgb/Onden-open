// A join from the owner's centre whose earlier versions did not all arrive (review of #2771): services/peerJoin.ts joinHub hands the rest of the history part to
// the bundles BEFORE it tells the centre (told first and stopped after, the press would not come again: peer_already_joined), also at the press after a restart
// that takes no snapshot; a history part the import REFUSED (a digest that differs, a page changed) is said at warn with its code, a stream that only stopped
// (cut short, the centre gave up) is not. What the hand-over itself does is bundleHistory.integration.test.ts ("stopped half way", "before any page").
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { newPerson, newWorkspace } from "./helpers/sessionWorld.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";

/** What happened, in order: the device's keep, the hand-over and each call to the centre; what the next import answers and whether its history part arrives. */
const steps = vi.hoisted(() => ({ log: [] as string[], cut: null as number | null, historyArriving: false, historyRefused: null as string | null }));
vi.mock("../services/hubCall.js", async (original) => ({
  ...await original<typeof import("../services/hubCall.js")>(),
  callHub: async (_hubUrl: string, path: string) => {
    steps.log.push(`centre ${path}`);
    if (path === "/api/peer/snapshot") return new Response("snapshot", { status: 200 });
    return new Response(JSON.stringify({ joined: true }), { status: 200, headers: { "content-type": "application/json" } });
  },
}));
vi.mock("../services/stampedSnapshotStream.js", async (original) => ({
  ...await original<typeof import("../services/stampedSnapshotStream.js")>(),
  importSnapshotStream: async () => { steps.cut = 42; return { pages: 1, rows: 1, historyRefused: steps.historyRefused }; },
  joinedCut: async () => steps.cut,
  // the join's history part, as far as joinHub sees it: handed to the bundles when it is arriving
  joinedHistoryByBundles: async () => {
    if (!steps.historyArriving) return false;
    steps.historyArriving = false;
    steps.log.push("history handed to the bundles");
    return true;
  },
}));
let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));

const { joinHub, useDurableWrites } = await import("../services/peerJoin.js");
const { log } = await import("../logger.js");

describe.skipIf(!isTestDatabase())("a join whose earlier versions did not all arrive", () => {
  let owner: Awaited<ReturnType<typeof newPerson>>;
  beforeAll(async () => {
    ownWorkspace = await newWorkspace("history-handed");
    owner = await newPerson(ownWorkspace, "Owner");
    await setWorkspaceOwner(ownWorkspace, owner.id);
    await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential) VALUES ($1, 'hub', $2, $3, 'centre', 'server', 'https://centre.test', 'ondp_x')`,
      [ownWorkspace, randomUUID(), randomUUID()]);
    useDurableWrites(async () => { steps.log.push("kept"); });
  });
  afterAll(async () => {
    useDurableWrites(async () => {});
    vi.restoreAllMocks();
    await q(`DELETE FROM sync_peers WHERE workspace_id = $1`, [ownWorkspace]);
  });
  const notJoined = async () => {
    await q(`UPDATE sync_peers SET joined_cut = NULL, joined_from = NULL WHERE workspace_id = $1 AND peer_role = 'hub'`, [ownWorkspace]);
    steps.log.length = 0;
  };

  it("hands the history part to the bundles before the centre is told, and says a refused one at warn with its code", async () => {
    const warned = vi.spyOn(log, "warn");
    const peerWarnings = () => warned.mock.calls.filter(([tag]) => tag === "peer").map(([, msg, fields]) => [msg.includes(String(fields?.historyRefused)), fields?.historyRefused]);
    // the history part refused in this very stream
    await notJoined();
    steps.cut = null; steps.historyArriving = true; steps.historyRefused = "join_history_digest_mismatch";
    await joinHub(owner.ctx);
    expect(steps.log).toEqual(["centre /api/peer/snapshot", "history handed to the bundles", "kept", "centre /api/peer/joined", "kept"]);
    expect(peerWarnings()).toEqual([[true, "join_history_digest_mismatch"]]);
    // the press after a restart: the cut is here, no snapshot is taken, the history part still arriving is handed over all the same; nothing was refused now
    warned.mockClear();
    await notJoined();
    steps.historyArriving = true; steps.historyRefused = null;
    await joinHub(owner.ctx);
    expect(steps.log).toEqual(["history handed to the bundles", "kept", "centre /api/peer/joined", "kept"]);
    // a stream that only stopped (cut short) is the network's: no warning either
    await notJoined();
    steps.cut = null; steps.historyArriving = true; steps.historyRefused = "join_history_file_cut";
    await joinHub(owner.ctx);
    expect(steps.log.slice(0, 2)).toEqual(["centre /api/peer/snapshot", "history handed to the bundles"]);
    expect(peerWarnings()).toEqual([]);
    // and a stream whose history part all arrived hands nothing over
    await notJoined();
    steps.cut = null; steps.historyArriving = false; steps.historyRefused = null;
    await joinHub(owner.ctx);
    expect(steps.log).toEqual(["centre /api/peer/snapshot", "kept", "centre /api/peer/joined", "kept"]);
  });
});
