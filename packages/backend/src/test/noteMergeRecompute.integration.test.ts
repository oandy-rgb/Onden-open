// The one-time recomputation that goes with the merge rule (services/receivedDerivation.ts recomputeShownViews): views stored by the old rule are worked
// out again, stopped half way and run again it ends the same, it writes no history, and a restarted server runs it.
import { MOVED_MERGE_RULE } from "../services/noteMerge/paragraphs.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { exchange, manyPeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** The rule this test's "build" runs: changed between writing the views and recomputing them. */
const build = vi.hoisted(() => ({ rule: 4 }));
vi.mock("../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../services/eventLog/bodyMerge.js")>()),
  get CURRENT_BODY_MERGE_RULE() { return build.rule; },
}));

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { build.rule = 4; for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const BASE = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
const recompute = async (p: Peer, options = {}) => on(p, async () => (await import("../services/receivedDerivation.js")).recomputeShownViews(options));
const loaded = async (p: Peer, id: string): Promise<string> => (await on(p, () => p.call("GET", `/api/nodes/${id}`)) as { markdown: string }).markdown;
async function save(p: Peer, id: string, from: string, to: string): Promise<void> {
  const base = await loaded(p, id);
  await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: base.replace(from, to), base_markdown: base }));
}
/** The stored views with the row version of each: a row written again, even alike, is another version. */
const rows = (p: Peer) => on(p, async () => (await q<{ node_id: string; kind: string; markdown: string; at: string }>(
  `SELECT node_id::text, kind, markdown, xmin::text AS at FROM note_shown_bodies ORDER BY node_id`)).rows);
const history = (p: Peer) => on(p, async () => (await q<Record<string, string>>(
  `SELECT (SELECT count(*) FROM domain_events) AS events, (SELECT count(*) FROM note_versions) AS versions, (SELECT count(*) FROM note_body_edits) AS edits,
          (SELECT count(*) FROM sync_stamps) AS stamps, (SELECT count(*) FROM sync_stamp_heads) AS heads`)).rows[0]);

/** Notes two nodes each saved twice apart: the line merge has no base for them, the paragraph merge traces one. Stored under rule 4. */
async function diverged(count: number): Promise<{ a: Peer; ids: string[] }> {
  const [a, b] = (await manyPeers(open, 2)) as [Peer, Peer];
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: `Plan ${i}`, markdown: BASE, space_id: a.space })) as { id?: string; node?: { id: string } };
    ids.push(made.id ?? made.node!.id);
  }
  await exchange(a, b);
  for (const id of ids) {
    await save(a, id, "First paragraph.", "First, by A.");
    await save(a, id, "First, by A.", "First, by A, twice.");
    await save(b, id, "Third paragraph.", "Third, by B [[Linked]].");
    await save(b, id, "Third, by B", "Third, by B, twice");
  }
  await on(a, () => a.call("POST", "/api/nodes", { title: "Linked", markdown: "x", space_id: a.space }));
  await exchange(b, a);
  return { a, ids };
}
const merged = BASE.replace("First paragraph.", "First, by A, twice.").replace("Third paragraph.", "Third, by B, twice [[Linked]].");

describe.skipIf(!isTestDatabase())("stored views worked out again for a new merge rule", () => {
  it("stopped half way and run again: every view under the new rule, nothing written twice, no new history; and back again", async () => {
    const { a, ids } = await diverged(3);
    const before = await rows(a);
    expect(before.map((r) => r.kind)).toEqual(ids.map(() => "needs-decision"));
    const written = await history(a);

    build.rule = MOVED_MERGE_RULE;
    class Killed extends Error {}
    await expect(recompute(a, { pageSize: 1, afterNote: async (done: number) => { if (done === 2) throw new Killed("stopped"); } })).rejects.toThrow(Killed);
    const half = await rows(a);
    expect(half.filter((r) => r.kind === "merged")).toHaveLength(2);

    expect(await recompute(a, { pageSize: 1 })).toEqual({ notes: 3, changed: 1, failed: 0 });
    const done = await rows(a);
    expect(done.map((r) => [r.kind, r.markdown])).toEqual(ids.map(() => ["merged", merged]));
    // the two done before the stop were not written again
    for (const row of half.filter((r) => r.kind === "merged")) expect(done.find((r) => r.node_id === row.node_id)!.at).toBe(row.at);
    // noted as done: nothing to do. Without the note, a second whole pass writes no row
    expect(await recompute(a)).toBeNull();
    await on(a, () => q(`UPDATE sync_node SET shown_views_rule = NULL`));
    expect(await recompute(a)).toEqual({ notes: 3, changed: 0, failed: 0 });
    expect(await rows(a)).toEqual(done);
    expect(await history(a)).toEqual(written);
    // what is derived from the shown text follows it: the link only the other head's text has
    const links = await on(a, async () => (await q<{ n: string }>(
      `SELECT count(*) AS n FROM node_edges e JOIN content_nodes t ON t.id = e.target_node_id WHERE t.title = 'Linked' AND e.source_node_id = ANY($1::uuid[])`, [ids])).rows[0]!.n);
    expect(Number(links)).toBe(3);

    // the way back: a rule above the paragraph ones that merges by lines
    build.rule = MOVED_MERGE_RULE + 1;
    expect(await recompute(a)).toEqual({ notes: 3, changed: 3, failed: 0 });
    expect((await rows(a)).map((r) => [r.kind, r.markdown])).toEqual(before.map((r) => [r.kind, r.markdown]));
    expect(await history(a)).toEqual(written);
  }, 900_000);

  it("a start of the server works them out once for a rule that has been reached, not before, and not at later starts", async () => {
    const { a } = await diverged(1);
    const start = () => on(a, async () => {
      const jobs = await import("../backgroundJobs.js");
      const passes: Array<() => Promise<void> | void> = [];
      const spy = vi.spyOn(jobs, "startPeriodicJob").mockImplementation((_opts, run) => { passes.push(run); return undefined as never; });
      (await import("../services/stampedJoin.js")).startResumingReceivedChangeBundles();
      spy.mockRestore();
      expect(passes).toHaveLength(1);
      await passes[0]!();
    });
    await start();
    expect((await rows(a))[0]!.kind).toBe("needs-decision");
    build.rule = MOVED_MERGE_RULE;
    await start();
    expect((await rows(a))[0]).toMatchObject({ kind: "merged", markdown: merged });
    // noted as done: a later start does not go through the notes again, so a row nothing else wrote stays as it is
    await on(a, () => q(`UPDATE note_shown_bodies SET markdown = 'left alone'`));
    await start();
    expect((await rows(a))[0]).toMatchObject({ markdown: "left alone" });
    // another rule is another pass
    build.rule = MOVED_MERGE_RULE + 1;
    await start();
    expect((await rows(a))[0]).toMatchObject({ kind: "needs-decision" });
  }, 900_000);
});
