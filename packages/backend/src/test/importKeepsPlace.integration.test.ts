// A note's place goes out in the Markdown export as `location: [lat, lng]` (@onden/markdown place.ts). Importing that
// file has to give the protected place back (_place): left as an ordinary attribute, the AI reads it and the website can
// show it. Also a doubtful pair of coordinates from anywhere else, and every import that makes a note of a file.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { encodePlace, PLACE_ATTR } from "@onden/markdown/place";
import { q } from "../db.js";
import { workspaceSwitch } from "./helpers/workspaceSwitch.js";

vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => (await import("./helpers/workspaceSwitch.js")).workspaceSwitch.ws }));

import { exportMarkdown, importFiles, zipFiles } from "./helpers/roundTripApi.js";
import { createNote } from "../services/noteCreate.js";
import { setNodeAttribute } from "../services/attributeWrites.js";
import { callTool } from "../services/agentTools/index.js";
import { buildAndEnqueueSnapshot } from "../modules/website/publishing/snapshot.js";
import { loadServedSite } from "../modules/website/publishing/servedSite.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { turnModuleOn } from "./helpers/setModulesOn.js";
import { seedQ } from "./helpers/seedQ.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";

const PLACE = { name: "台北101", lat: 25.033964, lng: 121.564472 };
const LEAK = /121\.564472|25\.033964/;

describe.skipIf(!isTestDatabase())("an imported place stays private", () => {
  let ws = "";
  let actor: ActorCtx = { id: "import-place", name: "Place", role: "admin", type: "human" };
  const stamp = randomUUID().slice(0, 8);

  beforeAll(async () => {
    registerShippedModules();
    ws = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Import place',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    workspaceSwitch.ws = ws;
    actor = await persistActor(ws, actor);
    await turnModuleOn(ws, "ai");
  });

  const attributes = async (id: string) => Object.fromEntries((await q<{ key: string; value: string }>(
    `SELECT key, value FROM node_attributes WHERE node_id = $1`, [id])).rows.map((r) => [r.key, r.value]));
  const noteOf = async (title: string) => (await q<{ id: string; markdown: string; hidden: boolean }>(
    `SELECT id::text, markdown, hidden FROM content_nodes WHERE workspace_id = $1 AND title = $2 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`, [ws, title])).rows[0]!;

  async function expectPrivate(title: string) {
    const note = await noteOf(title);
    const attrs = await attributes(note.id);
    expect(attrs[PLACE_ATTR], title).toContain("25.033964");
    expect(attrs.location, title).toBeUndefined();
    expect(note.markdown, title).not.toMatch(LEAK);
    return note;
  }

  async function expectUnseen(noteId: string, title: string) {
    // AI: the note's own tool result.
    const seen = JSON.stringify(await callTool("getNode", { id: noteId }, { actor, workspaceId: ws, dryRun: false }));
    expect(seen).toContain(title);
    expect(seen).not.toMatch(LEAK);
    // Website.
    const space = await makeSpace(ws, `Site ${randomUUID().slice(0, 6)}`, [{ id: actor.id, role: "manager" }], { publish: true, external_ai: false, backup: true });
    await putInSpace(noteId, space);
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'_published','true','text') ON CONFLICT DO NOTHING`, [ws, noteId]);
    await buildAndEnqueueSnapshot(ws, actor, { title: "Site", expectedHash: undefined });
    const served = JSON.stringify((await loadServedSite(ws)).payload);
    expect(served).toContain(title);
    expect(served).not.toMatch(LEAK);
  }

  it("export → import gives `_place` back; neither the AI nor the website sees it", async () => {
    const title = `Visited ${stamp}`;
    const made = await createNote({ actor, workspaceId: ws, title, markdown: "We went.\n", parentId: null, event: { uiContext: "test.place" } });
    await setNodeAttribute({ workspaceId: ws, actor, nodeId: String(made.node.id), attribute: { key: PLACE_ATTR, value: encodePlace(PLACE) } });
    const zip = await exportMarkdown(ws, actor);
    const file = zipFiles(zip).find((f) => "content" in f && f.content.includes(title)) as { path: string; content: string };
    expect(file.content).toContain("location: [25.033964, 121.564472]");
    await seedQ(`UPDATE content_nodes SET deleted_at = now() WHERE id = $1`, [made.node.id]);

    await importFiles(ws, actor, [file]);
    await expectUnseen((await noteOf(title)).id, title);
    await expectPrivate(title);
    // Stable: the copy exports the same line.
    const again = zipFiles(await exportMarkdown(ws, actor)).find((f) => "content" in f && f.content.includes(title)) as { content: string };
    expect(again.content).toContain("location: [25.033964, 121.564472]");
  });

  it.each([
    ["an Obsidian list", "location:\n  - 25.033964\n  - 121.564472"],
    ["quoted text", 'location: "25.033964, 121.564472"'],
    ["GeoJSON order", "location: [121.564472, 25.033964]"],
  ])("a pair from any vault is private (%s)", async (name, line) => {
    const title = `Vault ${name} ${stamp}`;
    await importFiles(ws, actor, [{ path: `${title}.md`, content: `---\n${line}\nmood: fine\n---\n\nText.\n` }]);
    const note = await expectPrivate(title);
    expect((await attributes(note.id)).mood).toBe("fine");
  });

  it("an author's own `location` that is no pair stays theirs", async () => {
    const title = `Home ${stamp}`;
    await importFiles(ws, actor, [{ path: `${title}.md`, content: "---\nlocation: 台北\n---\n\nText.\n" }]);
    const attrs = await attributes((await noteOf(title)).id);
    expect(attrs.location).toBe("台北");
    expect(attrs[PLACE_ATTR]).toBeUndefined();
  });

  it("an upsert repairs a note an earlier import left exposed", async () => {
    const title = `Earlier ${stamp}`;
    const source = { id: randomUUID(), name: "vault" };
    const file = { path: `${title}.md`, content: "---\nmood: fine\n---\n\nText.\n" };
    await importFiles(ws, actor, [file], source);
    // What the old import did with the line: an ordinary attribute, under the baseline it stamped.
    const id = (await noteOf(title)).id;
    const exposed = { path: file.path, content: "---\nlocation: [25.033964, 121.564472]\nmood: fine\n---\n\nText.\n" };
    await importFiles(ws, actor, [exposed], source, { upsert: true });
    await expectPrivate(title);
    expect((await noteOf(title)).id).toBe(id);
    expect(await importFiles(ws, actor, [exposed], source, { upsert: true })).toMatchObject({ imported: 0, skipped: 0 });
    // The person takes the place off: importing the same file again leaves it off.
    await seedQ(`DELETE FROM node_attributes WHERE node_id = $1 AND key = $2`, [id, PLACE_ATTR]);
    await importFiles(ws, actor, [exposed], source, { upsert: true });
    expect((await attributes(id))[PLACE_ATTR]).toBeUndefined();
  });

  it("a task's note file and a database row's page do the same", async () => {
    const task = `Task ${stamp}`;
    const row = `Row ${stamp}`;
    const front = "---\nlocation: [25.033964, 121.564472]\n---\n\n";
    await importFiles(ws, actor, [
      { path: "任務/任務.md", content: `---\nonden_export: tasks\n---\n\n- [ ] ${task} [[任務/${task}]]\n` },
      { path: `任務/${task}.md`, content: `${front}Task text.\n` },
      { path: `Places ${stamp}.csv`, content: `Name,Kind\n${row},walk\n` },
      { path: `Places ${stamp}/${row}.md`, content: `${front}Row text.\n` },
    ]);
    expect((await noteOf(task)).hidden).toBe(true);
    await expectPrivate(task);
    await expectPrivate(row);
  });
});
