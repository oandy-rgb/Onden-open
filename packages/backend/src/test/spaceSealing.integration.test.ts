// The places a sealed (end-to-end encrypted) personal space will need, reserved and refused today (docs/architecture/proposals/
// encrypted-personal-space-reserve-2026-12-03.md batch A; spine/spaceSealing.ts). Each refusal is checked on a real bundle or snapshot between two nodes, with ONE
// thing changed, and with what the receiver holds compared before and after (a refusal writes nothing). The control of each group is the same package unchanged,
// which is taken. Both engines (PGlite in the cloud lane, Postgres before merging).
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { abandonJoin, applyJoinPage, startJoin } from "../services/stampedJoin.js";
import type { ChangeBundle, StampedPage, WireStamp } from "../spine/snapshotSql.js";
import { SYNC_DATA_SHAPE_VERSION } from "../spine/syncDataShape.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, exportAs, fillFrom, openNode, rowsOf as tableRowsOf, snapshotApp, type Capture, type SourceWorld } from "./helpers/stampedWorld.js";
import { admit, bundleFor, peerOf, peerStateOf, take, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { registerStandInFunction } from "./helpers/registerStandInFunction.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });
const track = async (name: string) => { const n = await openNode(name); open.push(n); return n; };

/** The reserved envelope shape (spine/spaceSealing.ts isSealedEnvelope). */
const ENVELOPE = { sealed: { scheme: "e2e-1", keyId: "k1", keyGen: 1, nonce: "bm9uY2U=", ct: "Y2lwaGVy" } };
const SEALED_OUTER = (space: string) => ({ [space]: { scheme: "e2e-1" } });
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? String(e));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** A package read as plain JSON, to take a key away or give it a wrong form. */
const loose = (x: object) => x as Record<string, unknown>;

type Row = Extract<ChangeBundle["items"][number], { kind: "row" }>;
const bundleRows = (bundle: ChangeBundle, table: string): Row[] => bundle.items.filter((i): i is Row => i.kind === "row" && i.table === table);
const star = (stamps: WireStamp[]) => stamps.find((s) => s.field === "*")!;
/** A `sealing` stamp on a space row: a copy of the row's `*` (the same write: allowed) or, with `seq`, a write with another number of the same origin. */
const sealingStamp = (row: { stamps: WireStamp[] }, seq?: number): WireStamp => {
  const s = star(row.stamps);
  return { ...s, field: "sealing", saw: {}, meta: null, heads: [], deleted: false, ...(seq === undefined ? {} : { seq, wall: s.wall + 1 }) };
};
/** A number the sender used for another write than the space's creation (the note it wrote after it). */
const otherSeq = (bundle: ChangeBundle, space: Row): number => {
  const mine = star(space.stamps);
  return bundle.items.flatMap((i) => (i.kind === "row" ? i.stamps : [i.stamp])).find((s) => s.origin === mine.origin && s.seq !== mine.seq)!.seq;
};

describe.skipIf(!isTestDb)("a change bundle: the places of a sealed space are refused today, nothing written", () => {
  /** A and B hold the same world; A then makes a space and a note in it, which B has not taken. */
  async function pending(): Promise<{ b: Peer; bundle: ChangeBundle; space: Row }> {
    const [na, nb] = [await track("a"), await track("b")];
    const world = await buildSourceWorld(na);
    await fillFrom(nb, world, await capture(na, world, 1_000_000));
    const a = peerOf("A", na, world), b = peerOf("B", nb, world);
    await admit(a, b);
    await onNode(a.node, () => a.call("POST", "/api/spaces", { name: "Sealed probe" }));
    const made = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND name = 'Sealed probe'`, [a.ws])).rows[0]!.id);
    await onNode(a.node, () => a.call("POST", "/api/nodes", { title: "Plain title", markdown: "plain body", space_id: made }));
    const bundle = await bundleFor(a, b);
    const space = bundleRows(bundle, "spaces").find((r) => r.texts.name === "Sealed probe")!;
    return { b, bundle, space };
  }

  it("each place refuses with its own code, and B holds after each refusal what it held before; the bundle unchanged (and one whose sealing stamp is the creation's copy) is taken", async () => {
    const { b, bundle, space } = await pending();
    // the bundle as it was read: the outer declaration says no sealed space, and the space carries `sealing = none` as the value of its creation
    expect(bundle.sealing).toEqual({});
    expect(bundle.dataShape).toBe(SYNC_DATA_SHAPE_VERSION);
    expect(space.texts.sealing).toBe("none");
    expect(space.stamps.filter((s) => s.field === "sealing").every((s) => s.origin === star(space.stamps).origin && s.seq === star(space.stamps).seq)).toBe(true);

    const spaceOf = (x: ChangeBundle) => bundleRows(x, "spaces").find((r) => r.texts.name === "Sealed probe")!;
    const noteOf = (x: ChangeBundle) => bundleRows(x, "content_nodes").find((r) => r.texts.title === "Plain title")!;
    const titleStamp = (x: ChangeBundle) => { const r = noteOf(x); return r.stamps.find((s) => s.field === "title") ?? star(r.stamps); };
    const CASES: Array<{ name: string; code: string; spoil: (x: ChangeBundle & Record<string, unknown>) => void }> = [
      { name: "a bundle of the data shape before (10)", code: "bundle_data_shape", spoil: (x) => { x.dataShape = 10; } },
      { name: "no outer sealing", code: "bundle_malformed", spoil: (x) => { delete loose(x).sealing; } },
      { name: "an outer sealing that is not an object", code: "bundle_malformed", spoil: (x) => { loose(x).sealing = []; } },
      { name: "an outer sealing that names a sealed space", code: "bundle_sealed_space", spoil: (x) => { x.sealing = SEALED_OUTER(space.stamps[0]!.rowKey); } },
      { name: "a unit's text that is an envelope", code: "bundle_sealed_value", spoil: (x) => { (noteOf(x).texts as Record<string, unknown>).title = ENVELOPE; } },
      { name: "a row's value that is an envelope", code: "bundle_sealed_value", spoil: (x) => { noteOf(x).values.title = ENVELOPE; } },
      { name: "another head whose value is an envelope", code: "bundle_sealed_value", spoil: (x) => {
        const s = titleStamp(x);
        s.heads.push({ origin: s.origin, seq: s.seq - 1, contentHash: "0".repeat(64), wall: s.wall - 1, counter: 0, author: s.author, device: s.device, deleted: false, saw: {}, meta: null, value: ENVELOPE as never });
      } },
      { name: "a kept value that is an envelope", code: "bundle_sealed_value", spoil: (x) => { titleStamp(x).kept = { text: ENVELOPE as never }; } },
      { name: "a space whose sealing is not none (its text)", code: "space_sealed_unsupported", spoil: (x) => { spaceOf(x).texts.sealing = "e2e-1"; } },
      { name: "a space whose sealing is not none (its value)", code: "space_sealed_unsupported", spoil: (x) => { spaceOf(x).values.sealing = "e2e-1"; } },
      { name: "a sealing write that is not the space's creation (value none)", code: "space_sealed_unsupported", spoil: (x) => { const r = spaceOf(x); r.stamps.push(sealingStamp(r, otherSeq(x, r))); } },
      { name: "a head of sealing whose value is not none", code: "space_sealed_unsupported", spoil: (x) => {
        const r = spaceOf(x), s = sealingStamp(r);
        s.heads = [{ origin: s.origin, seq: s.seq, contentHash: "0".repeat(64), wall: s.wall, counter: s.counter, author: s.author, device: s.device, deleted: false, saw: {}, meta: null, value: "e2e-1" }];
        r.stamps.push(s);
      } },
    ];
    const before = await peerStateOf(b);
    for (const c of CASES) {
      const spoiled = clone(bundle) as ChangeBundle & Record<string, unknown>;
      c.spoil(spoiled);
      expect(await codeOf(take(b, spoiled)), c.name).toBe(c.code);
      expect(await peerStateOf(b), `${c.name}: B holds what it held`).toEqual(before);
    }
    // the control: a `sealing` stamp that IS the creation's copy (same origin and number) is no refusal; the bundle is taken and B then holds the space, `none`
    const withCopy = clone(bundle);
    spaceOf(withCopy).stamps.push(sealingStamp(spaceOf(withCopy)));
    await take(b, withCopy);
    const taken = await onNode(b.node, async () => (await q<{ sealing: string }>(`SELECT sealing FROM spaces WHERE workspace_id = $1 AND name = 'Sealed probe'`, [b.ws])).rows);
    expect(taken).toEqual([{ sealing: "none" }]);
    expect(await peerStateOf(b)).not.toEqual(before);
  }, 300_000);
});

describe.skipIf(!isTestDb)("a snapshot: the places of a sealed space are refused today, nothing written", () => {
  /** A source world and an empty shell to join it into. */
  async function source(): Promise<{ world: SourceWorld; cap: Capture; shell: RealNode }> {
    const na = await track("src");
    const world = await buildSourceWorld(na);
    return { world, cap: await capture(na, world, 12_000), shell: await track("shell") };
  }
  type Item = StampedPage["items"][number];
  type SnapRow = Extract<Item, { kind: "row" }>;
  /** The first page with a row item of `table` that `pick` accepts, and that item. */
  const find = (pages: StampedPage[], table: string, pick: (r: SnapRow) => boolean = () => true): { at: number; row: SnapRow } => {
    for (const [at, page] of pages.entries()) {
      const row = page.items.find((i): i is SnapRow => i.kind === "row" && i.table === table && pick(i));
      if (row) return { at, row };
    }
    throw new Error(`no ${table} row in the snapshot`);
  };

  it("each place refuses with its own code, the page writes nothing, and the same page unchanged is then taken; the whole snapshot fills the shell", async () => {
    const { world, cap, shell } = await source();
    expect(cap.pages.every((p) => JSON.stringify(p.sealing) === "{}")).toBe(true);
    const aSpace = find(cap.pages, "spaces").row;
    expect(aSpace.values.sealing).toBe("none");
    const someNote = (r: SnapRow) => typeof r.values.title === "string" && r.values.node_type !== "class_tag";
    const CASES: Array<{ name: string; code: string; table: string; pick?: (r: SnapRow) => boolean; spoil: (page: StampedPage & Record<string, unknown>, row: SnapRow) => void }> = [
      { name: "a page of the data shape before (10)", code: "join_data_shape", table: "spaces", spoil: (p) => { p.dataShape = 10; } },
      { name: "a page without the outer sealing", code: "join_bad_page", table: "spaces", spoil: (p) => { delete loose(p).sealing; } },
      { name: "a page whose outer sealing names a sealed space", code: "join_sealed_space", table: "spaces", spoil: (p, r) => { p.sealing = SEALED_OUTER(String(r.values.id)); } },
      // before batch A this one was taken: jsonb_populate_recordset wrote the envelope's JSON as the note's plain title
      { name: "a note's title (a text column) that is an envelope", code: "join_sealed_value", table: "content_nodes", pick: someNote, spoil: (_p, r) => { r.values.title = ENVELOPE; } },
      { name: "a head's value that is an envelope", code: "join_sealed_value", table: "spaces", spoil: (_p, r) => {
        const s = star(r.stamps);
        r.stamps.push({ ...s, field: "name", saw: {}, meta: null, heads: [{ origin: s.origin, seq: s.seq, contentHash: s.origin === "genesis" ? "0".repeat(64) : "", wall: s.wall, counter: s.counter, author: s.author, device: s.device, deleted: false, saw: {}, meta: null, value: ENVELOPE as never }] });
      } },
      { name: "a space whose sealing is not none", code: "join_sealed_space", table: "spaces", spoil: (_p, r) => { r.values.sealing = "e2e-1"; } },
      { name: "a sealing write that is not the space's creation (value none)", code: "join_sealed_space", table: "spaces", spoil: (_p, r) => { r.stamps.push(sealingStamp(r, star(r.stamps).seq + 1)); } },
    ];
    await onNode(shell, () => startJoin({ workspaceId: world.ws, sourceNode: cap.summary.source, cutSeq: cap.summary.cut, personActorId: world.owner.id, former: cap.summary.former, brought: cap.summary.brought }));
    for (const c of CASES) {
      const { at } = find(cap.pages, c.table, c.pick);
      const page = clone(cap.pages[at]!) as StampedPage & Record<string, unknown>;
      c.spoil(page, find([page], c.table, c.pick).row);
      for (const earlier of cap.pages.slice(0, at)) await onNode(shell, () => applyJoinPage(earlier));
      const held = await tableRowsOf(shell, world);
      expect(await codeOf(onNode(shell, () => applyJoinPage(page))), c.name).toBe(c.code);
      expect(await tableRowsOf(shell, world), `${c.name}: the shell holds what it held`).toEqual(held);
      // the control: the same page as it was read is taken
      await onNode(shell, () => applyJoinPage(cap.pages[at]!));
      await onNode(shell, () => abandonJoin(world.ws));
      await onNode(shell, () => startJoin({ workspaceId: world.ws, sourceNode: cap.summary.source, cutSeq: cap.summary.cut, personActorId: world.owner.id, former: cap.summary.former, brought: cap.summary.brought }));
    }
    await onNode(shell, () => abandonJoin(world.ws));
    await fillFrom(shell, world, cap);
    expect((await tableRowsOf(shell, world)).spaces!.every((r) => (JSON.parse(r) as { sealing: string }).sealing === "none")).toBe(true);
  }, 600_000);

  it("the first line of a snapshot stream: without the outer sealing (join_bad_line) or with a sealed space (join_sealed_space) nothing is taken; unchanged, the file fills the database", async () => {
    const src = await track("stream-src");
    const world = await buildSourceWorld(src);
    const text = await onNode(src, async () => { const response = await exportAs(world.owner); expect(response.status).toBe(200); return response.text(); });
    const [hello, ...rest] = text.trim().split("\n");
    expect(JSON.parse(hello!)).toMatchObject({ kind: "hello", sealing: {} });
    const dst = await track("stream-dst");
    const local = await onNode(dst, async () => {
      const ws = (await q<{ id: string }>(`SELECT id::text FROM workspaces WHERE slug = 'default'`)).rows[0]!.id;
      const actor = await persistActor(ws, { id: "", name: "Local", role: "admin", type: "human" });
      await seedQ(`UPDATE actors SET external_id = 'login-of-local' WHERE id = $1`, [actor.id]);
      return actor;
    });
    const post = (first: Record<string, unknown>) => onNode(dst, async () => {
      const res = await snapshotApp(local).request("/api/snapshot", { method: "POST", body: [JSON.stringify(first), ...rest].join("\n") + "\n" });
      return { status: res.status, error: res.status === 200 ? null : ((await res.json()) as { error: string }).error };
    });
    const notesOn = () => onNode(dst, async () => (await q<{ n: string }>(`SELECT count(*)::text AS n FROM content_nodes`)).rows[0]!.n);
    const before = await notesOn();
    const { sealing: _dropped, ...withoutSealing } = JSON.parse(hello!) as Record<string, unknown>;
    expect(await post(withoutSealing)).toEqual({ status: 422, error: "join_bad_line" });
    expect(await post({ ...withoutSealing, sealing: SEALED_OUTER(world.spaceA) })).toEqual({ status: 422, error: "join_sealed_space" });
    expect(await notesOn()).toBe(before);
    expect(await post(JSON.parse(hello!) as Record<string, unknown>)).toEqual({ status: 200, error: null });
    expect(Number(await notesOn())).toBeGreaterThan(Number(before));
  }, 300_000);
});

describe.skipIf(!isTestDb)("a JSON column is not a place of an envelope: its keys are the user's, and `{ sealed: … }` there is taken as before", () => {
  // FOUND in review: the envelope check read every column of a row's values, so a feature reference's config a person can write through the API
  // (`function_refs.config` takes any object) whose top-level key is `sealed` made the whole bundle, and a snapshot, refused, and the workspace could not sync again
  registerStandInFunction();
  it("a feature reference's config `{ sealed: {…} }` written through the API: A's bundle is taken by B, and A's snapshot fills a shell, each holding it", async () => {
    const [na, nb] = [await track("a"), await track("b")];
    const world = await buildSourceWorld(na);
    await fillFrom(nb, world, await capture(na, world, 1_000_000));
    const a = peerOf("A", na, world), b = peerOf("B", nb, world);
    await admit(a, b);
    const config = { sealed: { by: "me" } };
    const tag = await onNode(a.node, async () => (await a.call("POST", "/api/tags", { name: "sealed-looking config" })) as { id: string });
    await onNode(a.node, () => a.call("PUT", `/api/tags/${tag.id}/functions/review`, { config }));
    const configOf = (node: RealNode) => onNode(node, async () => (await q<{ config: unknown }>(`SELECT config FROM function_refs WHERE holder_node_id = $1 AND function_id = 'review'`, [tag.id])).rows);
    expect(await configOf(na)).toEqual([{ config }]);
    const bundle = await bundleFor(a, b);
    expect(bundle.items.some((i) => i.kind === "row" && i.table === "function_refs" && JSON.stringify(i.values.config) === JSON.stringify(config))).toBe(true);
    // the negative control: the same object in a text column of the same row is still an envelope (the check still looks at the places it is declared for)
    const spoiled = clone(bundle);
    bundleRows(spoiled, "function_refs").find((i) => JSON.stringify(i.values.config) === JSON.stringify(config))!.values.function_id = ENVELOPE;
    const before = await peerStateOf(b);
    expect(await codeOf(take(b, spoiled))).toBe("bundle_sealed_value");
    expect(await peerStateOf(b)).toEqual(before);
    await take(b, bundle);
    expect(await configOf(nb)).toEqual([{ config }]);
    const shell = await track("shell");
    await fillFrom(shell, world, await capture(na, world, 12_000));
    expect(await configOf(shell)).toEqual([{ config }]);
  }, 600_000);
});

describe.skipIf(!isTestDb)("a sealing write that is not the space's creation, refused in either order: the order does not change the result", () => {
  it("C takes A's creation of a space, then a bundle with such a write (refused); D takes that bundle first (refused), then the creation: C and D hold the same", async () => {
    const [na, nc, nd] = [await track("a"), await track("c"), await track("d")];
    const world = await buildSourceWorld(na);
    const cap = await capture(na, world, 12_000);
    for (const n of [nc, nd]) await fillFrom(n, world, cap);
    const [a, c, d] = [peerOf("A", na, world), peerOf("C", nc, world), peerOf("D", nd, world)];
    for (const x of [c, d]) await admit(x, a);
    await onNode(a.node, () => a.call("POST", "/api/spaces", { name: "Order probe" }));
    const made = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND name = 'Order probe'`, [a.ws])).rows[0]!.id);
    await onNode(a.node, () => a.call("POST", "/api/nodes", { title: "After the space", markdown: "body", space_id: made }));
    const good = await bundleFor(a, c);
    const bad = clone(good);
    const r = bundleRows(bad, "spaces").find((x) => x.texts.name === "Order probe")!;
    r.stamps.push(sealingStamp(r, otherSeq(bad, r)));
    // C: the creation, then the bad bundle
    await take(c, good);
    const cHeld = await peerStateOf(c);
    expect(await codeOf(take(c, bad))).toBe("space_sealed_unsupported");
    expect(await peerStateOf(c)).toEqual(cHeld);
    // D: the bad bundle, then the creation
    const dHeld = await peerStateOf(d);
    expect(await codeOf(take(d, bad))).toBe("space_sealed_unsupported");
    expect(await peerStateOf(d)).toEqual(dHeld);
    // the negative control: before D takes the creation, the two hold different things (the comparison below can see a difference)
    expect(await peerStateOf(d)).not.toEqual(await peerStateOf(c));
    await take(d, await bundleFor(a, d));
    const [sc, sd] = [await peerStateOf(c), await peerStateOf(d)];
    expect(sd.digest).toEqual(sc.digest);
    expect(sd.stamps).toEqual(sc.stamps);
    expect(sd.heads).toEqual(sc.heads);
  }, 600_000);
});

describe.skipIf(!isTestDb)("two creations of one space made apart, each with sealing = none: the order they arrive in does not change the result", () => {
  it("C takes A's then B's, D takes B's then A's: both take them, and C and D hold the same rows, stamps and heads", async () => {
    const [na, nb, nc, nd] = [await track("a"), await track("b"), await track("c"), await track("d")];
    const world = await buildSourceWorld(na);
    const cap = await capture(na, world, 12_000);
    for (const n of [nb, nc, nd]) await fillFrom(n, world, cap);
    const [a, b, c, d] = [peerOf("A", na, world), peerOf("B", nb, world), peerOf("C", nc, world), peerOf("D", nd, world)];
    for (const [x, y] of [[c, a], [c, b], [d, a], [d, b]] as const) await admit(x, y);
    // the same space, made on A and on B apart (one id: what a derived id gives two nodes), each with its own name
    const twin = "5ea1ed00-0000-4000-8000-000000000001";
    for (const [p, name] of [[a, "Twin on A"], [b, "Twin on B"]] as const) {
      // with the owner as its member, so the owner's bundle carries it (a space is carried to those who may read it)
      await onNode(p.node, () => writeAsOwner(p, `WITH s AS (INSERT INTO spaces (id, workspace_id, name, kind) VALUES ($1, $2, $3, 'shared') RETURNING id)
        INSERT INTO space_members (space_id, actor_id, permission) SELECT id, $4, 'edit' FROM s`, [twin, p.ws, name, p.owner.id]));
    }
    const fromA = await bundleFor(a, c), fromB = await bundleFor(b, c);
    for (const x of [fromA, fromB]) {
      const row = bundleRows(x, "spaces").find((r) => r.values.id === twin)!;
      expect(row.texts.sealing).toBe("none");
      const creation = star(row.stamps);
      expect(row.stamps.filter((s) => s.field === "sealing").every((s) => s.origin === creation.origin && s.seq === creation.seq)).toBe(true);
    }
    await take(c, fromA);
    await take(c, await bundleFor(b, c));
    await take(d, await bundleFor(b, d));
    // the negative control: after one bundle each, the two hold different things (the comparison below can see a difference)
    expect(await peerStateOf(d)).not.toEqual(await peerStateOf(c));
    await take(d, await bundleFor(a, d));
    const [sc, sd] = [await peerStateOf(c), await peerStateOf(d)];
    expect(sd.digest).toEqual(sc.digest);
    expect(sd.stamps).toEqual(sc.stamps);
    expect(sd.heads).toEqual(sc.heads);
    const sealing = (p: Peer) => onNode(p.node, async () => (await q<{ sealing: string }>(`SELECT sealing FROM spaces WHERE id = $1`, [twin])).rows);
    expect(await sealing(c)).toEqual([{ sealing: "none" }]);
    expect(await sealing(d)).toEqual([{ sealing: "none" }]);
  }, 600_000);
});
