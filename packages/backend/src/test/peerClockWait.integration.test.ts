// What the device's screen says while its own stamps are in the future (its clock ran ahead, then was set right): the server refuses them until that time has
// passed (spine/stamps.ts), so joinScreenState says when the next push can go through (services/peerJoin.ts). Only for a refused push: a refused take is about
// the server's stamps.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { createNote } from "../services/noteCreate.js";
import type { ExchangeLink, ExchangeOutcome } from "../services/peerExchange.js";
import { hubScheduleDeps, joinScreenState } from "../services/peerJoin.js";
import { readUnsendable } from "../spine/stampedBundle.js";
import { localNodeId } from "../spine/stamps.js";
import { withClockAhead } from "./helpers/stampedBundleWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** How the next exchange ends. The exchange itself is stood in for (its steps: peerExchange.integration.test.ts); what peerJoin keeps of its end is real. */
let ends: ExchangeOutcome = { done: false, step: "push", code: "stamp_clock_ahead" };
vi.mock("../services/peerExchange.js", async (original) => ({
  ...(await original<typeof import("../services/peerExchange.js")>()),
  exchangeWithHub: async (workspaceId: string, link: ExchangeLink) => { await link.records.note(workspaceId, ends); return ends; },
}));

const MIN = 60_000;
let ownerWas: string | null = null;

beforeEach(async () => {
  if (!isTestDatabase()) return;
  ownerWas = (await q<{ owner_actor_id: string | null }>(`SELECT owner_actor_id FROM workspaces WHERE id = $1`, [await getWorkspaceId()])).rows[0]!.owner_actor_id;
});
afterEach(async () => {
  if (!isTestDatabase()) return;
  await q(`DELETE FROM sync_peers`);
  await setWorkspaceOwner(await getWorkspaceId(), ownerWas);
});

/** A joined computer that has written one note, and whose last exchange ended at `step` with `code`. */
async function refusedDevice(step: "take" | "push" | "have", code: string) {
  const ws = await getWorkspaceId();
  const own = await localNodeId();
  const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
  await setWorkspaceOwner(ws, owner.id);
  const hub = randomUUID();
  await q(`DELETE FROM sync_peers`);
  await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential, joined_cut, joined_from)
           VALUES ($1, 'hub', $2, $3, 'server', 'server', 'http://127.0.0.1:9', 'ondp_test', 1, $2)`, [ws, hub, own]);
  const write = (title: string) => createNote({ actor: owner, workspaceId: ws, id: randomUUID(), title, markdown: "x", event: { uiContext: "node.create" } });
  await write("written ahead");
  ends = { done: false, step, code };
  await hubScheduleDeps.exchange();
  return { ws, owner, write };
}

const syncOf = async (owner: Parameters<typeof joinScreenState>[0]) => {
  const view = await joinScreenState(owner);
  if (view.state !== "joined") throw new Error(view.state);
  return view.sync;
};
/** How long from the device's clock to `waitUntil`, and the standing. */
const waitOf = async (owner: Parameters<typeof joinScreenState>[0]) => {
  const sync = await syncOf(owner);
  return { standing: sync.standing, minutes: sync.waitUntil === null ? null : Math.round((new Date(sync.waitUntil).getTime() - Date.now()) / MIN) };
};

// The clock that "ran ahead" is made by writing at the true time and reading with the clock set back: the same distance between the stamps and the clock, and
// nothing is left in the shared test database's logical clock for the files after this one.
const setRight = <T,>(fn: () => Promise<T>) => withClockAhead(-60 * MIN, fn);

describe.skipIf(!isTestDatabase())("the wait after a clock that ran ahead", () => {
  it("says when the server takes the changes: the latest stamp's time less the 10 minutes a receiver allows", async () => {
    const { owner } = await refusedDevice("push", "stamp_clock_ahead");
    const wait = await setRight(() => waitOf(owner));
    expect(wait.standing).toBe("waiting");
    expect(wait.minutes).toBeGreaterThanOrEqual(48);
    expect(wait.minutes).toBeLessThanOrEqual(52);
  });

  it("a note written after the clock was set right waits as long: the logical clock does not go back", async () => {
    const { ws, owner, write } = await refusedDevice("push", "stamp_clock_ahead");
    await setRight(async () => {
      const before = { at: (await syncOf(owner)).waitUntil, held: (await readUnsendable(ws))[0]!.writes };
      await write("written after the fix");
      const after = (await readUnsendable(ws))[0]!;
      expect(after.writes).toBeGreaterThan(before.held);
      expect((await syncOf(owner)).waitUntil).toBe(before.at);
    });
  });

  it("says no time when it was the server's changes that could not be taken (step take), though this device's stamps are ahead too", async () => {
    const { owner } = await refusedDevice("take", "stamp_clock_ahead");
    expect(await setRight(() => waitOf(owner))).toEqual({ standing: "waiting", minutes: null });
  });

  it("says no time once no stamp of this device is past the bound", async () => {
    const { owner } = await refusedDevice("push", "stamp_clock_ahead");
    expect((await syncOf(owner)).waitUntil).toBeNull();
  });

  it("says no time for another refusal", async () => {
    const { owner } = await refusedDevice("have", "peer_clock_apart");
    expect(await setRight(() => waitOf(owner))).toEqual({ standing: "waiting", minutes: null });
  });
});
