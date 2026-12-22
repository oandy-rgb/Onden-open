// An `aliases` value that starts with `[` and is no JSON array must not fail a statement that reads aliases: the one definition of how a value is read
// as a list (wikilinkEdges.ts aliasListSql) raises on nothing, because Postgres may run it for every `aliases` row of the table whichever note was asked
// about (a hashed sub-plan of linkMatchesNodeSql's alias rule reads them all). Before it, one such value anywhere failed the save of an unrelated note
// ("invalid input syntax for type json") whenever the planner took that plan, and the value itself could not be written (the relink of its own note).
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { q, withTransaction } from "../db.js";
import { createNote } from "../services/noteCreate.js";
import { setNodeAttribute } from "../services/attributeWrites.js";
import { nodeAliasesSql, relinkTarget, syncWikilinkEdges } from "../services/wikilinkEdges.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));

describe.skipIf(!isTestDb)("an aliases value that is no JSON array", () => {
  let actor: ActorCtx = { id: "alias-list-admin", name: "Aliaser", role: "admin", type: "human" };
  let space = "";
  const stamp = () => randomUUID().replace(/-/g, "").slice(0, 8);
  const note = async (title: string, markdown: string) =>
    (await createNote({ actor, workspaceId, title, markdown, spaceId: space, event: { uiContext: "test.aliasList" } })).node.id as string;
  const linksOut = async (source: string) => (await q<{ id: string }>(
    `SELECT target_node_id::text AS id FROM node_edges WHERE workspace_id = $1 AND source_node_id = $2 AND origin = 'wikilink' AND status = 'active' ORDER BY 1`,
    [workspaceId, source])).rows.map((r) => r.id);

  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('AliasList', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
    space = await makeSpace(workspaceId, `A ${stamp()}`, [{ id: actor.id, role: "manager" }]);
  });

  it("is read as a list: an array element by element, a bare value as one alias, a value that starts with [ and is no array as none, and none raises", async () => {
    const cases: Array<[string, string[]]> = [
      [`["a","B c"]`, ["a", "B c"]], [`[]`, []], [`["x"]`, ["x"]], [`plain`, ["plain"]], [``, [""]],
      [`[draft`, []], [`[WIP] plan`, []], [`[1, 2`, []], [`[{"a":1}]`, [`{"a": 1}`]],
    ];
    // Each value is the `aliases` attribute of a note of its own, read as the published site and relinkTarget read it (nodeAliasesSql, which reads every
    // value through aliasListSql).
    const s = stamp();
    const ids: string[] = [];
    for (const [k, [value]] of cases.entries()) {
      const id = await note(`List case ${k} ${s}`, "x");
      await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source) VALUES ($1,$2,'aliases',$3,'text','ui')`, [workspaceId, id, value]);
      ids.push(id);
    }
    const got = new Map((await q<{ id: string; aliases: string[] }>(`SELECT n.id::text, ${nodeAliasesSql("n")} AS aliases FROM content_nodes n WHERE n.id = ANY($1::uuid[])`, [ids])).rows.map((r) => [r.id, r.aliases]));
    cases.forEach(([value, list], k) => expect(got.get(ids[k]!), JSON.stringify(value)).toEqual(list));
  });

  it("a value that starts with [ and is no array can be written as an alias, and its note relinks (a write of it failed with a JSON error)", async () => {
    const s = stamp();
    const holder = await note(`Holder ${s}`, "x");
    await setNodeAttribute({ workspaceId, actor, nodeId: holder, attribute: { key: "aliases", value: `[WIP] ${s}` } as never });
    expect((await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = 'aliases'`, [holder])).rows.map((r) => r.value)).toEqual([`[WIP] ${s}`]);
    await withTransaction(() => relinkTarget(workspaceId, [holder]));
  });

  it("one such value anywhere does not fail the save of an unrelated note, whichever plan Postgres takes for the alias rule", async () => {
    const s = stamp();
    const named = await note(`Named ${s}`, "has an alias");
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source) VALUES ($1,$2,'aliases',$3,'text','ui')`, [workspaceId, named, JSON.stringify([`known as ${s}`])]);
    const odd = await note(`Odd ${s}`, "has a bad alias");
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source) VALUES ($1,$2,'aliases',$3,'text','ui')`, [workspaceId, odd, `[draft ${s}`]);
    const body = `see [[known as ${s}]]`;
    const linker = await note(`Linker ${s}`, body);
    // The plan that reads every `aliases` row (a hashed sub-plan, no index) is what a table of the size a real workspace has takes: asked for here by turning the
    // index plans off for this transaction, so the test does not depend on the table's statistics.
    const saved = await withTransaction(async () => {
      await q(`SET LOCAL enable_indexscan = off`);
      await q(`SET LOCAL enable_bitmapscan = off`);
      await syncWikilinkEdges(workspaceId, linker, body);
      await relinkTarget(workspaceId, [named]);
      return linksOut(linker);
    });
    expect(saved, "the link to the note with the alias is made").toEqual([named]);
    expect(await linksOut(linker)).toEqual([named]);
  });
});
