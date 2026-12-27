// The paragraph merge as it shipped (rule 6, data shape 45) and since: a device on the version before, and the way back to lines
// (docs/architecture/proposals/eg-walker-step3-2026-12-24.md §5 and §6). A database per node; the real write routes and change bundles.
import { afterEach, describe, expect, it, vi } from "vitest";
import { RealNode, currentNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { asks, exchangeAll, kindOn, loaded, mergeWorld, on, savedFrom, textsKept, views } from "./helpers/noteMergeWorld.js";
import { exchange, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** `old`: the node still on the version before. `back`: every node runs the build that went back to lines. */
const build = vi.hoisted(() => ({ old: null as object | null, back: false, current: (): object | null => null }));
const isOld = () => build.old !== null && build.current() === build.old;

vi.mock("../services/eventLog/bodyMerge.js", async (original) => {
  const real = await original<typeof import("../services/eventLog/bodyMerge.js")>();
  return { ...real, get CURRENT_BODY_MERGE_RULE() { return isOld() ? 4 : build.back ? real.CURRENT_BODY_MERGE_RULE + 1 : real.CURRENT_BODY_MERGE_RULE; } };
});
vi.mock("../services/noteMerge/switches.js", async (original) => {
  const real = await original<typeof import("../services/noteMerge/switches.js")>();
  return { ...real, get SAVE_MERGES_BY_PARAGRAPH() { return !isOld() && !build.back && real.SAVE_MERGES_BY_PARAGRAPH; } };
});
vi.mock("../spine/syncDataShape.js", async (original) => {
  const real = await original<typeof import("../spine/syncDataShape.js")>();
  return { ...real, get SYNC_DATA_SHAPE_VERSION() { return isOld() ? 44 : real.SYNC_DATA_SHAPE_VERSION; } };
});
build.current = currentNode;

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { build.old = null; build.back = false; for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const edit = (p: Peer, id: string, from: string, to: string) => savedFrom(p, id, (text) => text.replace(from, to));
/** What a start does after the merge rule changed (services/stampedJoin.ts). */
const restart = async (p: Peer) => {
  await p.node!.restart();
  await on(p, async () => (await import("../services/receivedDerivation.js")).recomputeShownViews());
};
const same = async (peers: Peer[], id: string) => {
  const seen = await views(peers, id);
  for (const view of seen) expect(view).toEqual(seen[0]);
  return seen[0]!;
};

describe.skipIf(!isTestDatabase())("the paragraph merge, opened", () => {
  it("a device on data shape 44 and one on 45 take nothing from each other; once it is updated they show the same", async () => {
    const { peers, id } = await mergeWorld(open, 3);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    build.old = b.node;
    // two saves each, so that the two heads name different base texts: the line merge can only ask, the paragraph merge traces the common one
    await edit(a, id, "First paragraph.", "First, by A.");
    await edit(a, id, "First, by A.", "First, by A, twice.");
    await edit(b, id, "Third paragraph.", "Third, by B.");
    await edit(b, id, "Third, by B.", "Third, by B, twice.");
    const before = [await loaded(a, id), await loaded(b, id)];
    await expect(exchange(a, b)).rejects.toMatchObject({ code: "bundle_data_shape" });
    await expect(exchange(b, a)).rejects.toMatchObject({ code: "bundle_data_shape" });
    expect([await loaded(a, id), await loaded(b, id)]).toEqual(before);

    build.old = null;
    await restart(b);
    await exchangeAll(peers);
    const view = await same([a, b, c], id);
    expect(view.kind).toBe("merged");
    expect(view.text).toBe("First, by A, twice.\n\nSecond paragraph.\n\nThird, by B, twice.\n\nFourth paragraph.\n");
  }, 600_000);

  it("back to lines (§6): the views are worked out by lines again, no version is lost, and what was written under paragraphs is read", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    const apart = async (mine: [string, string], theirs: [string, string]) => {
      await edit(a, id, mine[0], mine[1]);
      await edit(b, id, theirs[0], theirs[1]);
      await exchangeAll(peers);
    };
    await apart(["First paragraph.", "First, by A."], ["Third paragraph.", "Third, by B."]);
    expect((await same(peers, id)).kind).toBe("merged");
    // a save on the merged view records both versions it came from
    await edit(a, id, "Second paragraph.", "Second, after the merge.");
    await exchangeAll(peers);
    const kept = await textsKept(a, id);
    const shown = (await same(peers, id)).text;

    build.back = true;
    for (const p of peers) await restart(p);
    expect(await loaded(a, id)).toBe(shown);
    for (const text of kept) expect(await textsKept(a, id)).toContain(text);

    await apart(["Fourth paragraph.", "Fourth, by A."], ["Second, after the merge.", "Second, by B."]);
    const view = await same(peers, id);
    // by lines: one head from each, the same base, different lines
    for (const word of ["First, by A.", "Third, by B."]) expect(view.text).toContain(word);
    if (!asks(view.kind)) for (const word of ["Fourth, by A.", "Second, by B."]) expect(view.text).toContain(word);
    expect(await kindOn(a, id)).toBe(view.kind);
  }, 600_000);
});
