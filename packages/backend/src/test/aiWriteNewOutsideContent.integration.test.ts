// An AI that writes directly: a write after which a note fetches something from outside Onden that it did not before is
// not saved; a change of the body becomes an ordinary suggestion instead (spine/aiWrite.ts), through the real tools.
import { randomUUID } from "node:crypto";
import { outsideContentOf } from "@onden/markdown/outside-content";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { pool, q } from "../db.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { callTool } from "../services/agentTools/index.js";
import { updateNode } from "../services/nodeUpdate.js";
import { createNoteView } from "../services/noteViews.js";
import { setNodeAttribute } from "../services/attributeWrites.js";
import { AI_DIRECT_EVENTS } from "../spine/aiDirectEvents.js";
import { OutsideContentError } from "../spine/toolScope.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const isTestDb = isTestDatabase();
afterAll(async () => { await pool.end(); });

const X = "https://elsewhere.example";
const MINE = "/api/media/ab12.png";
const KINDS: Record<string, string> = {
  "a picture": `![p](${X}/a.png)`,
  "a picture by reference": `![p][r]\n\n[r]: ${X}/b.png`,
  "a picture in HTML": `<img src="${X}/c.png">`,
  "a picture set": `<picture><source srcset="${X}/d.png 2x"><img src="${MINE}"></picture>`,
  "a film": `![](${X}/e.mp4)`,
  "a film in HTML": `<video src="${MINE}" poster="${X}/f.png"></video>`,
  "a sound": `<audio><source src="${X}/g.mp3"></audio>`,
  "a video link on its own": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "an embedded frame": `<iframe src="https://player.vimeo.com/video/123456"></iframe>`,
  "a video written as a picture": "![](https://youtu.be/dQw4w9WgXcQ)",
  "a picture in a step": "````steps\n## one\n![p](" + X + "/h.png)\n````",
  "a cover in the front matter": `---\ncover: ${X}/i\n---\ntext`,
};

async function world(label: string) {
  const w = await agentWorld(label);
  const code = await createToken(w.agent.id, { access: "write", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null });
  const ai = async () => (await resolveBearerActor(code.plaintext, w.ws))!;
  const run = async (name: string, args: unknown) => callTool(name, args, { actor: await ai(), workspaceId: w.ws });
  const edit = async (id: string, from: string, to: string, more: object = {}) => run("updateNode", { id, markdown: to, base_markdown: from, ...more }) as Promise<{ status?: string; note?: string }>;
  const suggestions = async (id: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ai_edit_suggestions WHERE node_id = $1`, [id])).rows[0]!.n;
  const titled = async (title: string) => (await q(`SELECT 1 FROM content_nodes WHERE title = $1`, [title])).rows.length;
  return { ...w, ai, run, edit, suggestions, titled };
}

describe.skipIf(!isTestDb)("an AI's direct write that brings something from outside", () => {
  it("becomes a suggestion, the whole of it, for every kind of outside content", async () => {
    const w = await world("on-edit");
    for (const [kind, added] of Object.entries(KINDS)) {
      const id = await w.note("a\n");
      const result = await w.edit(id, "a\n", added.startsWith("---") ? `${added}\n` : `a, and more\n\n${added}\n`, { title: `new title ${kind} ${w.stamp}` });
      expect([kind, result.status]).toEqual([kind, "suggested"]);
      expect(result.note).toMatch(/outside Onden.*Do not send it again/);
      expect([kind, await w.body(id)]).toEqual([kind, "a\n"]);
      expect([kind, await w.titled(`new title ${kind} ${w.stamp}`)]).toEqual([kind, 0]);
      expect([kind, await w.suggestions(id)]).toEqual([kind, 1]);
      expect((await q(`SELECT 1 FROM domain_events WHERE event_type = 'NODE_UPDATED' AND target_id = $1 AND actor_id = $2`, [id, w.agent.id])).rows).toHaveLength(0);
    }
  });

  it("makes no new note holding it, in the body or in a property", async () => {
    const w = await world("on-create");
    const cases: Array<[string, object]> = [
      ...Object.entries(KINDS).map(([kind, markdown]): [string, object] => [kind, { markdown }]),
      ["a cover property", { attributes: [{ key: "cover", value: `${X}/j` }] }],
      ["a property that reads as a picture", { attributes: [{ key: "poster", value: `${X}/k.jpg` }] }],
    ];
    for (const [kind, args] of cases) {
      const title = `${kind} ${w.stamp} ${randomUUID().slice(0, 6)}`;
      await expect(w.run("createNode", { title, space_id: w.space, ...args }), kind).rejects.toBeInstanceOf(OutsideContentError);
      expect([kind, await w.titled(title)]).toEqual([kind, 0]);
      expect((await q(`SELECT 1 FROM domain_events WHERE event_type = 'NODE_CREATED' AND payload->>'title' = $1`, [title])).rows).toHaveLength(0);
    }
  });

  it("counts the property a view draws as its cover", async () => {
    const w = await world("on-view");
    const board = await w.note("v\n");
    await createNoteView(w.owner, w.ws, board, { layout: "gallery", name: "cards", filters: [], sorts: [], visible_fields: [], layout_config: { cover_field: `face${w.stamp}` } });
    await expect(w.run("createNode", { title: `c ${w.stamp}`, space_id: w.space, attributes: [{ key: `face${w.stamp}`, value: `${X}/l` }] })).rejects.toBeInstanceOf(OutsideContentError);
  });

  it("becomes a suggestion when what it adds would be drawn from a property the text gives", async () => {
    const w = await world("on-derived");
    const before = "---\nstatus: todo\n---\na\n";
    for (const added of [`---\nstatus: done\nbanner: ${X}/x.png\n---\na\n`, `---\nstatus: done\n---\na\n\ncover:: ${X}/y\n`, `---\nstatus: done\nlogo: ${X}/z.png\n---\na\n`]) {
      const id = await w.note(before);
      await w.edit(id, before, before.replace("a\n", "a, mine\n"));
      const held = await w.body(id);
      const result = await w.edit(id, held, added);
      expect([added, result.status]).toEqual([added, "suggested"]);
      expect([added, await w.body(id)]).toEqual([added, held]);
    }
  });

  it("saves directly beside a note whose brackets hold an address", async () => {
    const w = await world("on-brackets");
    const id = await w.note("[see https://a.example/x]\n");
    const result = await w.edit(id, await w.body(id), "[see https://a.example/x]\n\nmore words\n", { title: `brackets ${w.stamp}` });
    expect(result.status).toBeUndefined();
    expect(await w.body(id)).toContain("more words");
    await expect(w.run("createNode", { title: `mail ${w.stamp}`, space_id: w.space, markdown: "[me@a.example]\n" })).resolves.toBeTruthy();
  });

  it("becomes a suggestion when only a whiteboard card or a slide would load it", async () => {
    const w = await world("on-card-slide");
    const picture = `![p](${X}/a.png)`;
    for (const added of [`![p](${X}/a.png some words)`, "HTTPS://www.youtube.com/watch?v=dQw4w9WgXcQ\n", `    ${picture}\n`, `<div>\n## b\n${picture}\n</div>\n`, `<!--\n\n## b\n\n${picture}\n\n-->\n`]) {
      const id = await w.note("a\n");
      const result = await w.edit(id, "a\n", added);
      expect([added, result.status]).toEqual([added, "suggested"]);
      expect([added, await w.body(id)]).toEqual([added, "a\n"]);
    }
  });

  it("becomes a suggestion, and makes no new note, when only the website's card would load it", async () => {
    const w = await world("on-site-card");
    const picture = `![p](${X}/a.png)`;
    for (const added of [`<!-- ${picture} -->\n`, `Use \`${picture}\` here.\n`]) {
      const id = await w.note("a\n");
      const result = await w.edit(id, "a\n", added);
      expect([added, result.status]).toEqual([added, "suggested"]);
      expect([added, await w.body(id)]).toEqual([added, "a\n"]);
    }
    const title = `card ${w.stamp}`;
    await expect(w.run("createNode", { title, space_id: w.space, markdown: `<!-- ${picture} -->\n` })).rejects.toThrow(/outside Onden/);
    expect(await w.titled(title)).toBe(0);
  });

  it("becomes a suggestion when only publishing would make it a picture", async () => {
    const w = await world("on-publish");
    for (const added of [`[[No such note|!]][p](${X}/a.png)\n`, `a [[No such note|!]][p][r]\n\n[r]: ${X}/a.png\n`]) {
      const id = await w.note("a\n");
      const result = await w.edit(id, "a\n", added);
      expect([added, result.status]).toEqual([added, "suggested"]);
      expect([added, await w.body(id)]).toEqual([added, "a\n"]);
    }
  });

  it("becomes a suggestion when an address runs across what looks like a file of Onden's, and for a video site however it is spelt", async () => {
    const w = await world("on-nested");
    const before = `![own](${MINE})\n`;
    for (const added of [
      `![p](//![u@elsewhere.example/S](/api/media/y))\n`, `![p][r]\n\n[r]: //![u@elsewhere.example/S](/api/media/y)\n`,
      "[](https:youtu.be/dQw4w9WgXcQ)\n", "[](https://'@youtu.be/dQw4w9WgXcQ)\n", "[](https://youtu&period;be/dQw4w9WgXcQ)\n",
    ]) {
      const id = await w.note(before);
      const result = await w.edit(id, before, `${before}\n${added}`);
      expect([added, result.status]).toEqual([added, "suggested"]);
      expect([added, await w.body(id)]).toEqual([added, before]);
      await expect(w.run("createNode", { title: `nested ${randomUUID()}`, space_id: w.space, markdown: added }), added).rejects.toBeInstanceOf(OutsideContentError);
    }
  });

  it("becomes a suggestion when a link the note had is made a picture", async () => {
    const w = await world("on-link-to-picture");
    const before = `[own](${MINE}) ![own](${MINE}) and [more](${X}/a.png)\n`;
    const id = await w.note(before);
    const result = await w.edit(id, before, before.replace("[more]", "![more]"));
    expect(result.status).toBe("suggested");
    expect(await w.body(id)).toBe(before);
  });

  it("saves directly a word changed right after a picture's or a link's address, with no space between", async () => {
    const w = await world("on-chinese");
    for (const [before, after] of [
      [`![圖](${X}/a.png)這是舊的說明。\n`, `![圖](${X}/a.png)這是新的說明。\n`],
      [`![圖](${MINE})\n見[文件](${X}/b)，先讀第一章。\n`, `![圖](${MINE})\n見[文件](${X}/b)，先讀第二章。\n`],
      [`![圖](${MINE})\n`, `![圖](${MINE}) [文件](${X}/b)\n`],
      ["看影片。\n", "看[*這支影片*](https://youtu.be/dQw4w9WgXcQ)。\n"],
    ] as const) {
      const id = await w.note(before);
      const result = await w.edit(id, before, after);
      expect([after, result.status]).toEqual([after, undefined]);
      expect(await w.body(id)).toBe(after);
    }
  });

  it("may not write a view or a note's functions: no tool of its does, and a view can turn a stored address into a picture", () => {
    for (const type of ["COLLECTION_VIEW_CREATED", "COLLECTION_VIEW_UPDATED", "FUNCTION_REF_ADDED", "FUNCTION_REF_REMOVED", "FUNCTION_REF_CONFIG_CHANGED"]) {
      expect([type, AI_DIRECT_EVENTS[type]]).toEqual([type, false]);
    }
  });

  it("saves directly what the note already fetched, moved, or with words changed beside it", async () => {
    const w = await world("on-had");
    const had = Object.values(KINDS).slice(0, 4).join("\n\n");
    const id = await w.note(`one\n\n${had}\n`);
    await setNodeAttribute({ workspaceId: w.ws, actor: w.owner, nodeId: id, attribute: { key: "cover", value: `${X}/m`, value_type: "text" } });
    const moved = `${had}\n\none, changed\n\n![again](${X}/a.png)\n`;
    const result = await w.edit(id, `one\n\n${had}\n`, moved);
    expect(result.status).toBeUndefined();
    expect(await w.body(id)).toContain("one, changed");
    expect(await w.suggestions(id)).toBe(0);
    await expect(w.run("setSlideLayout", { id, theme: "dark" }).catch((error: Error) => error.message)).resolves.not.toMatch(/outside Onden/);
  });

  it("saves directly Onden's own files, plain links, and lists and tables of links", async () => {
    const w = await world("on-own");
    const id = await w.note("a\n");
    const own = `![p](${MINE})\n\n<video src="/api/media/v.mp4"></video>\n\n[read](${X}/page) ${X}/other\n\n- [one](${X}/1)\n- ${X}/2\n\n| a | b |\n|---|---|\n| [l](${X}/3) | ${X}/4 |\n`;
    await w.edit(id, "a\n", own);
    expect(await w.suggestions(id)).toBe(0);
    expect(await w.body(id)).toContain("[read]");
    const title = `links ${w.stamp}`;
    await expect(w.run("createNode", { title, space_id: w.space, markdown: own, attributes: [{ key: "source", value: `${X}/page` }] })).resolves.toBeTruthy();
    expect(await w.titled(title)).toBe(1);
  });

  it("becomes a suggestion for a picture shown as code, and for a word changed beside a tag that fetches", async () => {
    const w = await world("on-over");
    const tag = `<img src="${X}/a.png">`;
    for (const [before, added] of [["a\n", `\`\`\`\n![p](${X}/a.png)\n\`\`\`\n`], [`${tag} one\n`, `${tag} two\n`]] as const) {
      const id = await w.note(before);
      const result = await w.edit(id, await w.body(id), added);
      expect([added, result.status]).toEqual([added, "suggested"]);
    }
  });

  it("leaves a person's own writes as they were", async () => {
    const w = await world("on-person");
    const id = await w.note("a\n");
    await updateNode(w.ws, id, { markdown: `![p](${X}/a.png)\n` }, { actor: w.owner, baseMarkdown: "a\n" });
    expect(await w.body(id)).toContain(X);
  });

  it("never stores an address the note did not have, whatever the AI writes", async () => {
    const w = await world("on-random");
    const piece = fc.oneof(
      fc.constantFrom("words", "- [ ] a task", `![p](${MINE})`, `[l](${X}/1.png)`),
      fc.tuple(fc.constantFrom(...Object.values(KINDS)), fc.nat(2)).map(([kind, n]) => kind.replaceAll("elsewhere.example", `e${n}.example`)),
    );
    const text = fc.array(piece, { maxLength: 4 }).map((parts) => `${parts.join("\n\n")}\n`);
    await fc.assert(fc.asyncProperty(text, text, async (before, after) => {
      const id = await w.note(before);
      const had = outsideContentOf(await w.body(id));
      await w.edit(id, await w.body(id), after);
      for (const address of outsideContentOf(await w.body(id))) expect(had).toContain(address);
    }), { numRuns: 25, seed: PROPS_SEED });
  }, 120_000);
});
