// A person's preferences that only move forward (services/actorPrefs.ts FORWARD_ORDER: 「這次更新」 read up to, the RSS reader's last visit) stay forward across two
// devices (A59 of docs/research/sync-stage1-remaining-2026-12-09.md). On two real databases that joined from one snapshot, each device moves the preference
// without having seen the other's move: on both, in either arrival order, the one further forward is shown, though the other was written later. Every other
// preference is unchanged: two writes that had not seen each other show the later one (the negative control).
import { afterEach, describe, expect, it } from "vitest";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, expectSame, peerOf, resendAll, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { readPref, writePref, type PrefKey } from "../services/actorPrefs.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** Two nodes holding one workspace (B joined from A's snapshot), each taking the other's bundles. */
async function pair(): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const b = peerOf("B", nb, world);
  await admit(a, b); await admit(b, a);
  return { a, b };
}
/** The device made the edit just now (the stamped path of writePref, as every current frontend writes). */
const set = (p: Peer, key: PrefKey, value: unknown) => onNode(p.node, () => writePref(p.owner, key, value, 0));
const shown = (p: Peer, key: PrefKey) => onNode(p.node, () => readPref(p.owner, key));
async function settle(first: Peer, second: Peer, label: string): Promise<void> {
  await exchange(first, second); await exchange(second, first); await exchange(first, second);
  await expectSame(first, second, label);
  expect((await exchange(second, first)).stored, `${label}: one more round`).toBe(0);
  expect((await resendAll(first, second)).stored, `${label}: a full resend`).toBe(0);
}

describe.skipIf(!isTestDatabase())("a preference that only moves forward stays forward across two devices (A59)", () => {
  for (const first of ["A", "B"] as const) {
    it(`「這次更新」 read further on one device is not moved back by a later, smaller move on the other (${first} sends first)`, async () => {
      const { a, b } = await pair();
      await set(a, "changesSeen", "2026-12-01-start");
      await exchange(a, b);
      expect(await shown(b, "changesSeen")).toBe("2026-12-01-start");
      await set(a, "changesSeen", "2026-12-10-latest");  // A reads to the newest
      await set(b, "changesSeen", "2026-12-05-middle");  // later, B (not knowing of A's) reads part of the way
      const [x, y] = first === "A" ? [a, b] : [b, a];
      await settle(x, y, "two moves");
      expect(await shown(a, "changesSeen")).toBe("2026-12-10-latest");
      expect(await shown(b, "changesSeen")).toBe("2026-12-10-latest");
      // a move on top of what both show still goes forward from there, and travels as one head
      await set(b, "changesSeen", "2026-12-11-next");
      await settle(x, y, "a move after");
      expect(await shown(a, "changesSeen")).toBe("2026-12-11-next");
    }, 600_000);
  }

  it("the RSS reader's last visit, too: the later visit time is kept, whichever device wrote last", async () => {
    const { a, b } = await pair();
    await set(b, "rssLastVisit", "2026-12-09T10:00:00.000Z");
    await set(a, "rssLastVisit", "2026-12-08T10:00:00.000Z");
    await settle(a, b, "two visits");
    expect(await shown(a, "rssLastVisit")).toBe("2026-12-09T10:00:00.000Z");
    expect(await shown(b, "rssLastVisit")).toBe("2026-12-09T10:00:00.000Z");
  }, 600_000);

  it("negative control: any other preference shows the later of two writes that had not seen each other", async () => {
    const { a, b } = await pair();
    await set(a, "focusMinutes", 50);
    await set(b, "focusMinutes", 25);  // later
    await settle(a, b, "two focus lengths");
    expect(await shown(a, "focusMinutes")).toBe(25);
    expect(await shown(b, "focusMinutes")).toBe(25);
  }, 600_000);
});
