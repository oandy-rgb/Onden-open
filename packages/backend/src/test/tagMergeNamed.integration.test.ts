// Merging a tag takes along what names it in words: a paragraph's `{…}` and a calculated field's tag. A skill note is left
// as it is (tagFollowTwoNodes.integration.test.ts says why, and shows it on two nodes).
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, vi } from "vitest";
import { q, getWorkspaceId } from "../db.js";
import { seedQ } from "./helpers/seedQ.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));

const { app } = await import("../app.js");
const { registerShippedModules } = await import("./helpers/registerShippedModules.js");
registerShippedModules();
const { giveFunction } = await import("./helpers/seedClassTag.js");
const { turnModuleOn, setModulesOn } = await import("./helpers/setModulesOn.js");

async function req(path: string, method = "GET", body?: Record<string, unknown>): Promise<Response> {
  if (path === "/api/nodes" && method === "POST") {
    body = { space_id: (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [await getWorkspaceId()])).rows[0]!.id, ...body };
  }
  return app.request(path, {
    method, headers: { origin: "http://localhost", ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
const idOf = async (res: Response) => ((await res.json()) as { id: string }).id;
const bodyOf = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
const blockTags = async (noteId: string) => (await q<{ tag_id: string }>(
  `SELECT bt.tag_id::text FROM block_nodes b JOIN block_node_tags bt ON bt.block_node_id = b.id WHERE b.note_id = $1 ORDER BY b.label, bt.tag_id`, [noteId])).rows.map((r) => r.tag_id);
const liveTags = async (title: string) => (await q(`SELECT 1 FROM content_nodes WHERE node_type = 'class_tag' AND deleted_at IS NULL AND lower(title) = lower($1)`, [title])).rowCount;

describe.skipIf(!isTestDb)("tag merge takes along what names the tag", () => {
  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    await turnModuleOn(await getWorkspaceId(), "skills");
    // One tag holds the skills function for the whole file: a function has one holder.
    skillTag = await idOf(await req("/api/tags/import", "POST", { name: `技${Date.now()}`, fields: [] }));
    await giveFunction(await getWorkspaceId(), skillTag, "skills");
  });
  let skillTag = "";

  let n = 0;
  const pair = async (fields: unknown[] = []) => {
    const s = `${Date.now()}x${++n}`;
    const source = `舊類${s}`, target = `新類${s}`;
    const sourceId = await idOf(await req("/api/tags/import", "POST", { name: source, fields }));
    const targetId = await idOf(await req("/api/tags/import", "POST", { name: target, fields: [] }));
    return { s, source, target, sourceId, targetId };
  };
  const merge = (from: string, to: string) => req(`/api/tags/${from}/merge`, "POST", { target_id: to });

  it("a paragraph's {tag} moves to the target, and the next save does not bring the old tag back", async () => {
    const { s, source, target, sourceId, targetId } = await pair();
    const child = `子${s}`;
    const childId = await idOf(await req("/api/tags/import", "POST", { name: child, fields: [] }));
    await seedQ(`UPDATE content_nodes SET parent_id = $2 WHERE id = $1`, [childId, sourceId]);
    const note = await idOf(await req("/api/nodes", "POST", {
      title: `p ${s}`,
      markdown: `甲段 {${source}}\n\n- 乙 {${source.toUpperCase()}, ${target}}\n\n丙段 {${source}/${child}}\n\n\`code {${source}}\``,
    }));
    expect(await blockTags(note)).toContain(sourceId);

    expect((await merge(sourceId, targetId)).status).toBe(200);
    expect(await bodyOf(note)).toBe(`甲段 {${target}}\n\n- 乙 {${target}}\n\n丙段 {${target}/${child}}\n\n\`code {${source}}\``);
    expect((await blockTags(note)).sort()).toEqual([targetId, targetId, childId].sort());

    expect((await req(`/api/nodes/${note}`, "PATCH", { markdown: `${await bodyOf(note)}\n\n多一段` })).status).toBe(200);
    expect(await liveTags(source)).toBe(0);
  });

  it("a paragraph still written with a renamed tag's old name moves too, and a renamed tag beside it is not made again", async () => {
    const { s, source, target, sourceId, targetId } = await pair();
    const beside = `旁${s}`;
    const besideId = await idOf(await req("/api/tags/import", "POST", { name: beside, fields: [] }));
    const note = await idOf(await req("/api/nodes", "POST", { title: `r ${s}`, markdown: `甲段 {${source}}\n\n乙段 {${source}, ${beside}}` }));
    expect((await req(`/api/tags/${sourceId}`, "PATCH", { name: `改${s}` })).status).toBe(200);
    expect((await req(`/api/tags/${besideId}`, "PATCH", { name: `旁改${s}` })).status).toBe(200);
    // The old name is another tag's now; a paragraph that already said it still means the renamed one.
    await idOf(await req("/api/tags/import", "POST", { name: source, fields: [] }));
    const later = await idOf(await req("/api/nodes", "POST", { title: `n ${s}`, markdown: `新段 {${source}}` }));

    expect((await merge(sourceId, targetId)).status).toBe(200);
    // the order inside a `{…}` with two old names is not kept: which name stood for which tag is not stored
    expect((await bodyOf(note)).replace(/\{([^}]*)\}/g, (_, names: string) => `{${names.split(", ").sort().join(", ")}}`))
      .toBe(`甲段 {${target}}\n\n乙段 {${[target, `旁改${s}`].sort().join(", ")}}`);
    expect((await blockTags(note)).sort()).toEqual([targetId, targetId, besideId].sort());
    expect(await bodyOf(later)).toBe(`新段 {${source}}`);
    expect(await liveTags(beside)).toBe(0);
  });

  it("undoing the merge puts the paragraph's text and tag back", async () => {
    const { s, source, sourceId, targetId } = await pair();
    const note = await idOf(await req("/api/nodes", "POST", { title: `u ${s}`, markdown: `甲段 {${source}}` }));
    const { merge_event_id } = (await (await merge(sourceId, targetId)).json()) as { merge_event_id: string };
    expect((await req(`/api/events/${merge_event_id}/restore`, "POST", { cascade: true })).status).toBeLessThan(300);
    expect(await bodyOf(note)).toBe(`甲段 {${source}}`);
    expect(await blockTags(note)).toEqual([sourceId]);
  });

  it("a calculated field that names the source names the target; a skill note is left as it is", async () => {
    const { s, source, target, sourceId, targetId } = await pair();
    const holder = await idOf(await req("/api/tags/import", "POST", {
      name: `算${s}`, fields: [{ name: "count", type: "number", rollup: { op: "count", tag: `#${source}` } }],
    }));
    const skill = await idOf(await req("/api/nodes", "POST", { title: `skill ${s}`, markdown: `---\napplies_to: [${source}, 別的]\n---\n\n做事 {${source}}` }));
    expect((await req(`/api/nodes/${skill}/tags/${skillTag}`, "PUT", {})).status).toBe(200);

    expect((await merge(sourceId, targetId)).status).toBe(200);
    const schema = (await q<{ tag_schema: { fields: Array<{ rollup?: { tag?: string } }> } }>(`SELECT tag_schema FROM content_nodes WHERE id = $1`, [holder])).rows[0]!.tag_schema;
    expect(schema.fields[0]!.rollup!.tag).toBe(`#${target}`);
    expect(await bodyOf(skill)).toBe(`---\napplies_to: [${source}, 別的]\n---\n\n做事 {${source}}`);
  });

  it("renaming a tag takes its calculated fields along, leaves a skill note, and a cascade undo takes them back", async () => {
    const { s, source, sourceId } = await pair();
    const holder = await idOf(await req("/api/tags/import", "POST", {
      name: `算改${s}`, fields: [{ name: "count", type: "number", rollup: { op: "count", tag: source } }],
    }));
    const skill = await idOf(await req("/api/nodes", "POST", { title: `skill r ${s}`, markdown: `---\napplies_to: ${source}\n---\n\n做事` }));
    expect((await req(`/api/nodes/${skill}/tags/${skillTag}`, "PUT", {})).status).toBe(200);
    const counted = async () => (await q<{ tag_schema: { fields: Array<{ rollup?: { tag?: string } }> } }>(
      `SELECT tag_schema FROM content_nodes WHERE id = $1`, [holder])).rows[0]!.tag_schema.fields[0]!.rollup!.tag;

    expect((await req(`/api/tags/${sourceId}`, "PATCH", { name: `改名${s}` })).status).toBe(200);
    expect(await counted()).toBe(`改名${s}`);
    expect(await bodyOf(skill)).toContain(source);

    const event = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE event_type = 'TAG_UPDATED' AND target_id = $1 ORDER BY domain_events.id DESC LIMIT 1`, [sourceId])).rows[0]!.id;
    expect((await req(`/api/events/${event}/restore`, "POST", { cascade: true })).status).toBeLessThan(300);
    expect(await counted()).toBe(source);
    expect(await bodyOf(skill)).toContain(source);
  });

  it("a merge while skills are off leaves a skill note as it is", async () => {
    const { s, source, sourceId, targetId } = await pair();
    const markdown = `---\napplies_to: ${source}\n---\n\n做事 {${source}}`;
    const skill = await idOf(await req("/api/nodes", "POST", { title: `skill off ${s}`, markdown }));
    expect((await req(`/api/nodes/${skill}/tags/${skillTag}`, "PUT", {})).status).toBe(200);
    const ws = await getWorkspaceId();
    await setModulesOn(ws, []);
    try {
      expect((await merge(sourceId, targetId)).status).toBe(200);
    } finally {
      await setModulesOn(ws, null);
    }
    expect(await bodyOf(skill)).toBe(markdown);
  });

});
