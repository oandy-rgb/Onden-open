// What a merge did not do as one side had it is told to everybody who reads the note (services/moveNotes.ts): of the merge a note shows and of the saves made
// of it, the same on every device, once (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.4).
// realPostgresAlso: the list and the wire form are SQL over jsonb
import { afterEach, describe, expect, it, vi } from "vitest";
import { moveNotesOf } from "../services/moveNotes.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { exchangeAll, mergeWorld, on, savedFrom, views } from "./helpers/noteMergeWorld.js";
import type { Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { vi.useRealTimers(); for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const [A, B, C] = ["Alpha talks about the weather.", "Bravo is about lunch today.", "Charlie lists the exams."];
const P = (...p: string[]) => p.join("\n\n");
const BASE = P(A, B, C), TO_END = P(B, C, A), BETWEEN = P(B, A, C);

const drag = (p: Peer, id: string, text: string, movedAt?: number) => on(p, () => p.call("PATCH", `/api/nodes/${id}`, {
  markdown: text, base_markdown: BASE,
  body_change: { changes: [], device: "test-device", moves: [{ from: 0, len: A.length, at: text.indexOf(A), kind: "block", ...(movedAt === undefined ? {} : { movedAt }) }] },
}));
const told = (p: Peer, id: string) => on(p, async () => (await moveNotesOf(p.ws, new Set([id])))[0]?.notes ?? []);
async function world(count: number): Promise<{ peers: Peer[]; id: string }> {
  const { peers, id } = await mergeWorld(open, count);
  await savedFrom(peers[0]!, id, () => BASE);
  await exchangeAll(peers);
  return { peers, id };
}

describe.skipIf(!isTestDatabase())("what a merge did not do as one side had it", () => {
  it("two devices dragged one paragraph: the later place and one note on both, and still that note once somebody saved the merge", async () => {
    const { peers, id } = await world(2);
    const [a, b] = peers as [Peer, Peer];
    await drag(a, id, TO_END);
    await drag(b, id, BETWEEN);
    await exchangeAll(peers);
    const want = { text: BETWEEN, kind: "merged" };
    expect(await views(peers, id)).toEqual([want, want]);
    const [note] = await told(a, id);
    expect(note).toEqual({ key: expect.stringMatching(/^[0-9a-f]{16}:0$/) as string, kind: "moved_twice", preview: A });
    expect(await told(b, id)).toEqual([note]);

    await savedFrom(a, id, (t) => `${t} More.`);
    expect(await told(a, id)).toEqual([note]);
    await exchangeAll(peers);
    expect(await told(b, id)).toEqual([note]);
    expect((await views(peers, id)).map((v) => v.text)).toEqual([`${BETWEEN} More.`, `${BETWEEN} More.`]);

    // not to a reader who may not read the note, and not for ever
    expect(await on(b, () => moveNotesOf(b.ws, new Set()))).toEqual([]);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * 86_400_000 });
    expect(await told(b, id)).toEqual([]);
    vi.useRealTimers();
  }, 600_000);

  it("a save the server merges: by when each was dragged, not by which arrived last; the sync answer carries the note", async () => {
    const { peers, id } = await world(1);
    const [a] = peers as [Peer];
    const now = Date.now();
    await drag(a, id, BETWEEN, now - 1_000);
    await drag(a, id, TO_END, now - 60_000); // waited offline
    expect((await on(a, () => a.call("GET", `/api/nodes/${id}`))).markdown).toBe(BETWEEN);
    expect(await told(a, id)).toMatchObject([{ kind: "moved_twice", preview: A }]);
    const delta = await on(a, () => a.call("POST", "/api/sync?since=0", { node_ids: [id] })) as { move_notes?: unknown };
    expect(delta.move_notes).toEqual([{ note_id: id, notes: await told(a, id) }]);
  }, 600_000);
});
