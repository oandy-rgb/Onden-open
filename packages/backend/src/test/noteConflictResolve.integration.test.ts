// Reading the versions of a note two devices changed apart, and the person's three choices (services/noteConflicts.ts readNoteConflict /
// resolveNoteConflict), on two real nodes through the routes: keep what is shown, take the other version, keep the words of both. Each ends the mark on
// both nodes; what was not chosen is in the note's history; a choice made over a view that is no longer true writes nothing.
// SAFETY: databases made from the migrated template; nothing shared is touched.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoteConflictView } from "@onden/contract";
import { q } from "../db.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { makeCaller, buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, peerOf, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { sha256Hex } from "../utils.js";

// the save that follows ending the versions, made to fail on demand
const fault = vi.hoisted(() => ({ save: false }));
vi.mock("../services/nodeUpdate.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/nodeUpdate.js")>();
  return { ...real, updateNode: (async (...args) => { if (fault.save) throw new Error("the save failed"); return real.updateNode(...args); }) as typeof real.updateNode };
});

registerShippedModules();

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const BASE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
const second = (to: string, from = BASE) => from.replace("Second paragraph.", to);

const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
const call = (p: Peer, method: string, path: string, body?: unknown) => on(p, () => p.call(method, path, body));
const view = (p: Peer, id: string) => call(p, "GET", `/api/sync/conflicts/${id}`) as Promise<NoteConflictView>;
const resolve = (p: Peer, id: string, token: string, choice: unknown) =>
  call(p, "POST", `/api/sync/conflicts/${id}/resolve`, { token, choice }) as Promise<{ resolved: boolean; undo_event_id: string | null }>;
const loaded = async (p: Peer, id: string) => (await call(p, "GET", `/api/nodes/${id}`) as { markdown: string }).markdown;
const marked = async (p: Peer) => (await call(p, "POST", "/api/sync", { since: 0 }) as { note_conflicts: string[] }).note_conflicts;
/** The texts of the note's history. */
const history = (p: Peer, id: string) => on(p, async () => (await q<{ content: string }>(
  `SELECT b.content FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = $1 AND v.unit = 'body'`, [id])).rows.map((r) => r.content));

/** A person's save, with the text it was made from on its stamp (bodyShownView's `save`). */
async function save(p: Peer, id: string, text: string, base: string): Promise<void> {
  await call(p, "PATCH", `/api/nodes/${id}`, { markdown: text, base_markdown: base });
  await on(p, () => q(`UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('base', $3::text)
                        WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [p.ws, id, sha256Hex(base)]));
}

/** Two nodes holding one note both changed in its second paragraph, exchanged: A's (newer) is shown. */
async function world(): Promise<{ a: Peer; b: Peer; c: Peer; id: string }> {
  const [a, b, c] = (await threePeers(open)) as unknown as [Peer, Peer, Peer];
  const made = await call(a, "POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space }) as { id?: string; node?: { id: string } };
  const id = made.id ?? made.node!.id;
  await exchange(a, b);
  await exchange(a, c);
  await save(b, id, second("Second, by B."), BASE);
  await new Promise((r) => setTimeout(r, 5));
  await save(a, id, second("Second, by A."), BASE);
  await exchange(b, a);
  await exchange(a, b);
  return { a, b, c, id };
}

const settled = async (a: Peer, b: Peer, id: string) => {
  await exchange(a, b);
  await exchange(b, a);
  expect(await marked(a)).toEqual([]);
  expect(await marked(b)).toEqual([]);
  expect(await loaded(b, id)).toBe(await loaded(a, id));
};

describe.skipIf(!isTestDb)("a note with two versions: reading them and choosing", () => {
  it("is marked on both with a sync answer, and both versions can be read", async () => {
    const { a, b, id } = await world();
    for (const p of [a, b]) {
      expect(await marked(p), p.name).toEqual([id]);
      const v = await view(p, id);
      expect(v.current.text).toBe(second("Second, by A."));
      expect(v.versions).toEqual([{ id: expect.any(String), title: null, text: second("Second, by B."), drops: ["Second, by A."] }]);
      expect(v.can_resolve).toBe(true);
    }
  }, 600_000);

  it("keep: the shown text stays, the mark goes on both, the other words are in the history", async () => {
    const { a, b, id } = await world();
    const v = await view(a, id);
    expect(await resolve(a, id, v.token, "keep")).toEqual({ resolved: true, undo_event_id: null });
    await settled(a, b, id);
    expect(await loaded(b, id)).toBe(second("Second, by A."));
    for (const p of [a, b]) expect(await history(p, id), p.name).toContain(second("Second, by B."));
  }, 600_000);

  it("use: the other version is the note on both, and undo puts back what was shown", async () => {
    const { a, b, id } = await world();
    const v = await view(a, id);
    const done = await resolve(a, id, v.token, { use: v.versions[0]!.id });
    await settled(a, b, id);
    expect(await loaded(b, id)).toBe(second("Second, by B."));
    for (const p of [a, b]) expect(await history(p, id), p.name).toContain(second("Second, by A."));
    await on(a, async () => { await restore(a, done.undo_event_id!); });
    await settled(a, b, id);
    expect(await loaded(b, id)).toBe(second("Second, by A."));
  }, 600_000);

  it("both: the words of both are in the note on both, and undo puts back what was shown", async () => {
    const { a, b, id } = await world();
    const v = await view(b, id);
    const done = await resolve(b, id, v.token, "both");
    await settled(a, b, id);
    expect(await loaded(a, id)).toBe(second("Second, by A.\n\nSecond, by B."));
    await on(b, async () => { await restore(b, done.undo_event_id!); });
    await settled(a, b, id);
    expect(await loaded(a, id)).toBe(second("Second, by A."));
  }, 600_000);

  it("the save that follows fails: nothing of the choice stays, the versions are still both held and it can be made again", async () => {
    const { a, id } = await world();
    const v = await view(a, id);
    const events = () => on(a, async () => (await q<{ n: string }>(`SELECT count(*)::text AS n FROM domain_events WHERE target_id = $1`, [id])).rows[0]!.n);
    const before = { events: await events(), history: (await history(a, id)).length };
    fault.save = true;
    try {
      for (const choice of ["both", { use: v.versions[0]!.id }]) await expect(resolve(a, id, v.token, choice)).rejects.toThrow(/500/);
    } finally { fault.save = false; }
    expect(await view(a, id)).toEqual(v);
    expect(await marked(a)).toEqual([id]);
    expect({ events: await events(), history: (await history(a, id)).length }).toEqual(before);
    await resolve(a, id, v.token, "both");
    expect(await marked(a)).toEqual([]);
    expect(await loaded(a, id)).toContain("Second, by B.");
  }, 600_000);

  it("typing elsewhere saved after the view was read: the old view's choice writes nothing", async () => {
    const { a, id } = await world();
    const old = await view(a, id);
    const typed = old.current.text.replace("Third paragraph.", "Third, typed just now.");
    await call(a, "PATCH", `/api/nodes/${id}`, { markdown: typed, base_markdown: old.current.text });
    await expect(resolve(a, id, old.token, "both")).rejects.toThrow(/409.*conflict_changed/);
    expect(await loaded(a, id)).toBe(typed);
    expect((await view(a, id)).versions).toHaveLength(1);
  }, 600_000);

  // the typed paragraph was never touched by the other version: it stays as typed, and its old words do not come back
  for (const [choice, secondBecomes] of [["use", "Second, by B."], ["both", "Second, by A.\n\nSecond, by B."]] as const) {
    it(`${choice}, after another paragraph was typed since the conflict: the typed words stay and the old ones do not come back`, async () => {
      const { a, b, id } = await world();
      const shown = await loaded(a, id);
      await call(a, "PATCH", `/api/nodes/${id}`, { markdown: shown.replace("First paragraph.", "First, typed after."), base_markdown: shown });
      const v = await view(a, id);
      await resolve(a, id, v.token, choice === "use" ? { use: v.versions[0]!.id } : "both");
      await settled(a, b, id);
      expect(await loaded(a, id)).toBe(second(secondBecomes).replace("First paragraph.", "First, typed after."));
    }, 600_000);

    // the other device saved twice before the two met: its own earlier change is part of its version, not of what that version started from
    it(`${choice}, when the other version was saved twice: both of its changes are there`, async () => {
      const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
      const id = ((await call(a, "POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: a.space })) as { id: string }).id;
      await exchange(a, b);
      const once = second("Second, by B.");
      const twice = once.replace("Third paragraph.", "Third, by B.");
      await call(b, "PATCH", `/api/nodes/${id}`, { markdown: once, base_markdown: BASE });
      await call(b, "PATCH", `/api/nodes/${id}`, { markdown: twice, base_markdown: once });
      await new Promise((r) => setTimeout(r, 5));
      await call(a, "PATCH", `/api/nodes/${id}`, { markdown: second("Second, by A."), base_markdown: BASE });
      await exchange(b, a);
      await exchange(a, b);
      const v = await view(a, id);
      await resolve(a, id, v.token, choice === "use" ? { use: v.versions[0]!.id } : "both");
      await settled(a, b, id);
      expect(await loaded(a, id)).toBe(second(secondBecomes).replace("Third paragraph.", "Third, by B."));
    }, 600_000);
  }

  // the other device changed a second paragraph too, so what is typed here is typed on the merged view, which is no version of the note
  const FIVE = "P1.\n\nP2.\n\nP3.\n\nP4.\n\nP5.\n";
  const CODE = "```\nlet total = 0;\n\nprint(total);\n```";
  const apart = async (base: string, byB: string, byA: string) => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const id = ((await call(a, "POST", "/api/nodes", { title: "Plan", markdown: base, space_id: a.space })) as { id: string }).id;
    await exchange(a, b);
    await call(b, "PATCH", `/api/nodes/${id}`, { markdown: byB, base_markdown: base });
    await new Promise((r) => setTimeout(r, 5));
    await call(a, "PATCH", `/api/nodes/${id}`, { markdown: byA, base_markdown: base });
    await exchange(b, a);
    await exchange(a, b);
    return { a, b, id };
  };

  it.each([
    ["use", "B2."],
    ["both", "A2.\n\nB2."],
  ])("%s, typed on a merged view (the other changed two paragraphs): the typed words stay and the old ones do not come back", async (choice, second) => {
    const { a, b, id } = await apart(FIVE, FIVE.replace("P2.", "B2.").replace("P4.", "B4."), FIVE.replace("P2.", "A2."));
    const shown = await loaded(a, id);
    expect(shown).toBe("P1.\n\nA2.\n\nP3.\n\nB4.\n\nP5.\n");
    await call(a, "PATCH", `/api/nodes/${id}`, { markdown: shown.replace("P1.", "P1 typed."), base_markdown: shown });
    const v = await view(a, id);
    await resolve(a, id, v.token, choice === "use" ? { use: v.versions[0]!.id } : "both");
    await settled(a, b, id);
    expect(await loaded(a, id)).toBe(`P1 typed.\n\n${second}\n\nP3.\n\nB4.\n\nP5.\n`);
  }, 600_000);

  it.each([
    ["use", "B2.\n\nAlder explains it."],
    ["both", "A2.\n\nB2.\n\nAlder explains it."],
  ])("%s, with a code block that has a blank line: the block is taken whole, nothing twice and nothing left open", async (choice, middle) => {
    const base = `P1.\n\nP2.\n\n${CODE}\n\nP4.\n\nP5.\n`;
    const { a, b, id } = await apart(base, base.replace("P2.", "B2."), base.replace("P2.", "A2.").replace(CODE, "Alder explains it."));
    const v = await view(a, id);
    await resolve(a, id, v.token, choice === "use" ? { use: v.versions[0]!.id } : "both");
    await settled(a, b, id);
    const after = await loaded(a, id);
    // the other side left the block alone, so the sentence that replaced it stays where it is shown
    expect(after).toBe(`P1.\n\n${middle}\n\nP4.\n\nP5.\n`);
  }, 600_000);

  it("a third version arriving after the view was read is not ended by the choice made over it", async () => {
    const { a, c, id } = await world();
    const old = await view(a, id);
    await new Promise((r) => setTimeout(r, 5));
    await save(c, id, second("Second, by C."), BASE);
    await exchange(c, a);
    for (const choice of ["keep", "both", { use: old.versions[0]!.id }]) {
      await expect(resolve(a, id, old.token, choice)).rejects.toThrow(/409.*conflict_changed/);
    }
    expect(await marked(a)).toEqual([id]);
    const now = await view(a, id);
    expect(now.versions).toHaveLength(2);
    await resolve(a, id, now.token, "both");
    for (const words of ["Second, by A.", "Second, by B.", "Second, by C."]) expect(await loaded(a, id)).toContain(words);
    expect(await marked(a)).toEqual([]);
  }, 600_000);

  it("who may only read sees the versions and may not choose; who may not read gets neither mark nor words", async () => {
    const [na, nb] = [await openNode("a"), await openNode("b")];
    open.push(na, nb);
    const source = await buildSourceWorld(na);
    const a = peerOf("A", na, source);
    const make = async (space: string) => ((await call(a, "POST", "/api/nodes", { title: "Plan", markdown: BASE, space_id: space })) as { id: string }).id;
    const shared = await make(source.spaceB), mine = await make(source.spaceA);
    await fillFrom(nb, source, await capture(na, source, 12_000));
    const b = peerOf("B", nb, source);
    await admit(a, b);
    for (const id of [shared, mine]) {
      await save(b, id, second("Second, by B."), BASE);
      await new Promise((r) => setTimeout(r, 5));
      await save(a, id, second("Second, by A."), BASE);
    }
    await exchange(b, a);
    const friend: Peer = { ...a, call: makeCaller(source.friend) };
    expect(await marked(friend)).toEqual([shared]);
    const seen = await view(friend, shared);
    expect(seen.can_resolve).toBe(false);
    await expect(resolve(friend, shared, seen.token, "keep")).rejects.toThrow(/403/);
    await expect(view(friend, mine)).rejects.toThrow(/404/);
    await expect(resolve(friend, mine, seen.token, "keep")).rejects.toThrow(/404/);
    expect((await marked(a)).sort()).toEqual([mine, shared].sort());
    // the right to read taken back: the next sync answer says the whole list, now empty, so the device's mark goes
    await on(a, () => q(`DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2`, [source.spaceB, source.friend.id]));
    expect(await marked(friend)).toEqual([]);
  }, 600_000);
});

/** Undo of one event, as POST /api/events/:id/restore does it. */
async function restore(p: Peer, eventId: string): Promise<void> {
  const { restoreEvent } = await import("../services/eventRestore/restore.js");
  await restoreEvent(eventId, { actor: p.owner, workspaceId: p.ws, cascade: false });
}

// Which version two versions both come from: the one that can be proved, whoever made the note, however often either side typed on the view of both.
describe.skipIf(!isTestDb)("the version both sides come from", () => {
  const P = ["P1.", "P2.", "P3.", "P4.", "P5."];
  const note = (...paragraphs: string[]) => `${paragraphs.join("\n\n")}\n`;
  const type = async (p: Peer, id: string, from: string, to: string) => {
    const shown = await loaded(p, id);
    await call(p, "PATCH", `/api/nodes/${id}`, { markdown: shown.replace(from, to), base_markdown: shown });
    await new Promise((r) => setTimeout(r, 5));
  };
  const meet = async (a: Peer, b: Peer) => { await exchange(b, a); await exchange(a, b); };
  /** A note made on `maker`, both ways on A and B: B changed P2 and P4, A changed P2, `first` saved first; then they met. */
  async function apart(maker: "A" | "B", first: "A" | "B" = "B"): Promise<{ a: Peer; b: Peer; c: Peer; id: string }> {
    const [a, b, c] = (await threePeers(open)) as unknown as [Peer, Peer, Peer];
    const from = maker === "A" ? a : b;
    const id = ((await call(from, "POST", "/api/nodes", { title: "Plan", markdown: note(...P), space_id: from.space })) as { id: string }).id;
    await exchange(from, from === a ? b : a);
    await exchange(from, c);
    const edits = { A: () => type(a, id, "P2.", "A2."), B: async () => { await type(b, id, "P2.\n\nP3.\n\nP4.", "B2.\n\nP3.\n\nB4."); } };
    await edits[first]();
    await edits[first === "A" ? "B" : "A"]();
    await meet(a, b);
    return { a, b, c, id };
  }
  const choose = async (p: Peer, id: string, choice: "use" | "both") => {
    const v = await view(p, id);
    await resolve(p, id, v.token, choice === "use" ? { use: v.versions[0]!.id } : "both");
    return loaded(p, id);
  };
  /** The paragraph B changed, as each choice leaves it: B's words alone, or beside what was shown in its place. */
  const second = (choice: "use" | "both", shown: string) => (choice === "use" ? ["B2."] : [shown, "B2."]);

  for (const choice of ["use", "both"] as const) {
    for (const [name, maker, first] of [["made by the other device", "B", "B"], ["made by the other device, this one saved first", "B", "A"], ["this one saved first", "A", "A"]] as const) {
      it(`${choice}, ${name}: the old paragraphs do not come back`, async () => {
        const { a, b, id } = await apart(maker, first);
        const shown = (await loaded(a, id)).includes("A2.") ? "A2." : "B2.";
        await type(a, id, "P1.", "P1 typed.");
        const got = await choose(a, id, choice);
        await settled(a, b, id);
        expect(got).toBe(shown === "A2."
          ? note("P1 typed.", ...second(choice, "A2."), "P3.", "B4.", "P5.")
          : note("P1 typed.", ...(choice === "use" ? ["A2."] : ["B2.", "A2."]), "P3.", "B4.", "P5."));
      }, 600_000);
    }

    it(`${choice}, the other device typed on the view of both, then this one: nothing typed is lost`, async () => {
      const { a, b, id } = await apart("A");
      await type(b, id, "P5.", "P5 typedB.");
      await meet(a, b);
      await type(a, id, "P1.", "P1 typedA.");
      const got = await choose(a, id, choice);
      await settled(a, b, id);
      expect(got).toBe(note("P1 typedA.", ...second(choice, "A2."), "P3.", "B4.", "P5 typedB."));
    }, 600_000);

    it(`${choice}, a third device continued from the other one's version: its paragraphs are all there`, async () => {
      const [a, b, c] = (await threePeers(open)) as unknown as [Peer, Peer, Peer];
      const id = ((await call(a, "POST", "/api/nodes", { title: "Plan", markdown: note(...P), space_id: a.space })) as { id: string }).id;
      await exchange(a, b);
      await exchange(a, c);
      await type(b, id, "P2.\n\nP3.\n\nP4.", "B2.\n\nP3.\n\nB4.");
      await type(a, id, "P2.", "A2.");
      await exchange(b, c);
      await type(c, id, "P3.", "C3.");
      await meet(a, b);
      await type(a, id, "P1.", "P1 typed.");
      await exchange(c, a);
      const v = await view(a, id);
      await resolve(a, id, v.token, choice === "use" ? { use: v.versions.find((o) => o.text!.includes("C3."))!.id } : "both");
      expect(await loaded(a, id)).toBe(note("P1 typed.", ...second(choice, "A2."), "C3.", "B4.", "P5."));
    }, 600_000);
  }

  // two versions wait here, one per thing the other device wrote: each is taken as it is, and the words of both take all of them
  it("both typed on the view of both before meeting again: every version is offered, and both loses nothing typed", async () => {
    const { a, b, id } = await apart("A");
    await type(b, id, "P5.", "P5 typedB.");
    await type(a, id, "P1.", "P1 typedA.");
    await meet(a, b);
    const v = await view(a, id);
    expect(v.versions.map((o) => o.text).sort()).toEqual([
      note("P1 typedA.", "A2.", "P3.", "B4.", "P5 typedB."), note("P1 typedA.", "B2.", "P3.", "B4.", "P5."),
    ]);
    await resolve(a, id, v.token, "both");
    await settled(a, b, id);
    expect(await loaded(a, id)).toBe(note("P1 typedA.", "A2.", "B2.", "P3.", "B4.", "P5 typedB."));
  }, 600_000);

  it("with no version that can be proved, the view says what taking the other would drop, and both keeps every paragraph", async () => {
    const { a, b, id } = await apart("A");
    await type(a, id, "P1.", "P1 typed.");
    for (const p of [a, b]) await on(p, () => q(`DELETE FROM note_body_edits WHERE note_id = $1`, [id]));
    const v = await view(a, id);
    expect(v.versions[0]!.drops).toEqual(["P1 typed.", "A2."]);
    await resolve(a, id, v.token, "both");
    await settled(a, b, id);
    for (const words of ["P1 typed.", "A2.", "B2.", "B4.", "P1."]) expect(await loaded(a, id)).toContain(words);
  }, 600_000);

  for (const choice of ["use", "both"] as const) {
    it(`${choice}, a note with ten code blocks: every block is there as written`, async () => {
      const block = (n: number, line = `run(${n});`) => `\`\`\`\n${line}\n\`\`\``;
      const blocks = (changed: Record<number, string> = {}) => note(...Array.from({ length: 10 }, (_, n) => [`Step ${n + 1}.`, block(n + 1, changed[n + 1])]).flat());
      const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
      const id = ((await call(a, "POST", "/api/nodes", { title: "Plan", markdown: blocks(), space_id: a.space })) as { id: string }).id;
      await exchange(a, b);
      await call(b, "PATCH", `/api/nodes/${id}`, { markdown: blocks({ 2: "fromB();" }), base_markdown: blocks() });
      await new Promise((r) => setTimeout(r, 5));
      await call(a, "PATCH", `/api/nodes/${id}`, { markdown: blocks({ 2: "fromA();", 6: "six();" }), base_markdown: blocks() });
      await meet(a, b);
      const v = await view(a, id);
      expect(v.versions[0]!.text).toBe(blocks({ 2: "fromB();", 6: "six();" }));
      const got = await choose(a, id, choice);
      await settled(a, b, id);
      expect(got).toBe(choice === "use" ? blocks({ 2: "fromB();", 6: "six();" })
        : blocks({ 2: "fromA();", 6: "six();" }).replace(block(2, "fromA();"), `${block(2, "fromA();")}\n\n${block(2, "fromB();")}`));
    }, 600_000);
  }
});
