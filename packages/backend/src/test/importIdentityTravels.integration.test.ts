// Where an import found a note travels with the note (migration 251; own-node transport §2.12.5, batch 4b). A re-import finds the notes and folders it made
// before by their `_import_*` values; those are source `import`, stamped and carried, so importing the same folder on a node that took the notes (by snapshot or
// by change bundle) updates them in place instead of making every note a second time. Two real databases, the routes a person uses.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import importRouter from "../modules/importers/routes.js";
import { listImportSources } from "../modules/importers/shared/identity.js";
import type { ActorCtx } from "../types.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, markWorld, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** A (the centre) holds a world, `before` runs on it, then B joins it by snapshot and A admits B. Every module on in both. */
async function pair(before: (a: Peer) => Promise<void> = async () => undefined): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  await onNode(na, () => setModulesOn(a.ws, null));
  await before(a);
  const cap = await capture(na, world, 12_000);
  await fillFrom(nb, world, cap);
  const b = peerOf("B", nb, world);
  await admit(a, b);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  return { a, b };
}

type Source = { id: string; name: string };
type Result = { imported: number; updated?: number; skipped?: number; folders?: number; folders_reused?: number };
/** POST /api/import/obsidian on `p`'s database as its owner, the dispatcher's work after commit done before it returns. */
async function importOn(p: Peer, source: Source, files: Array<{ path: string; content: string }>): Promise<Result> {
  const server = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  server.onError(apiOnError);
  server.use("*", async (c, next) => { c.set("actor", p.owner); await next(); });
  server.route("/api/import", importRouter);
  return onNode(p.node, async () => {
    const res = await server.request("/api/import/obsidian", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ source, files, upsert: true }) });
    const text = await res.text();
    if (res.status >= 300) throw new Error(`import → ${res.status}: ${text}`);
    await awaitAllDispatchers();
    return JSON.parse(text) as Result;
  });
}

/** The live notes and folders of `p` whose title is one of `titles`, by title: how many of each. */
const countsOf = (p: Peer, titles: readonly string[]) => onNode(p.node, async () => Object.fromEntries((await q<{ title: string; n: number }>(
  `SELECT title, count(*)::int AS n FROM content_nodes WHERE workspace_id = $1 AND deleted_at IS NULL AND title = ANY($2::text[]) GROUP BY title ORDER BY title`,
  [p.ws, titles])).rows.map((r) => [r.title, r.n])));

/** One vault folder of two notes, one in a subfolder; unique names so nothing else in the database matches. */
function vault() {
  const root = `vault-${randomUUID().slice(0, 8)}`;
  const files = [{ path: `${root}/first.md`, content: "# first\n\nalpha" }, { path: `${root}/inner/second.md`, content: "# second\n\nbeta" }];
  return { source: { id: randomUUID(), name: `My vault ${root}` }, files, titles: [root, "inner", "first", "second"] };
}

describe.skipIf(!isTestDb)("an import's identity travels with its notes (migration 251)", () => {
  it("imported before the other node joined (it took the notes by snapshot): importing the same folder there again makes nothing twice", async () => {
    const v = vault();
    const { a, b } = await pair(async (a) => { expect(await importOn(a, v.source, v.files)).toMatchObject({ imported: 2 }); });
    const before = await countsOf(b, v.titles);
    expect(before, "B took the notes and folders").toEqual(await countsOf(a, v.titles));
    const again = await importOn(b, v.source, v.files);
    expect(again.imported, "nothing new on B").toBe(0);
    expect(again.folders ?? 0, "no folder new on B").toBe(0);
    expect(await countsOf(b, v.titles)).toEqual(before);
  }, 600_000);

  it("imported after (it took them by bundle): the same, the import list there names the source, and a changed file updates the note in place", async () => {
    const v = vault();
    const { a, b } = await pair();
    expect(await importOn(a, v.source, v.files)).toMatchObject({ imported: 2 });
    await exchange(a, b);
    const before = await countsOf(b, v.titles);
    expect(before).toEqual(await countsOf(a, v.titles));
    expect(await onNode(b.node, () => listImportSources(b.owner, b.ws)), "B's import list").toContainEqual(v.source);
    const changed = [{ ...v.files[0]!, content: "# first\n\nalpha, changed" }, v.files[1]!];
    const again = await importOn(b, v.source, changed);
    expect(again.imported, "nothing new on B").toBe(0);
    expect(again.updated, "the changed file updates the note B took").toBe(1);
    expect(await countsOf(b, v.titles)).toEqual(before);
    // and back on A: the update is A's note, not a second one
    await exchange(b, a);
    expect(await countsOf(a, v.titles)).toEqual(before);
  }, 600_000);

  it("another source of the same paths on the other node is still a new import (identity is the source and the path)", async () => {
    const v = vault();
    const { a, b } = await pair();
    await importOn(a, v.source, v.files);
    await exchange(a, b);
    expect(await importOn(b, { id: randomUUID(), name: "Another vault" }, v.files)).toMatchObject({ imported: 2 });
  }, 600_000);
});
