// `{{skill}}` makes a note a skill; `{{memory}}` marks a paragraph an AI is told, only within its space; and an AI's own
// direct write never adds, removes or rewords either without a person (spine/aiWrite.ts). The real tools and prompts.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../db.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { callTool } from "../services/agentTools/index.js";
import { mergeTags } from "../services/tagMerge.js";
import { renderSessionPrompt } from "../services/agentSessionPrompt.js";
import { markDelivered, startSession } from "../services/agentSessions.js";
import { skills } from "../services/harness/index.js";
import { listMemories, MEMORY_CHARS, MEMORY_MAX } from "../services/noteMemories.js";
import { updateNode } from "../services/nodeUpdate.js";
import { agentWorld, sessionActor } from "./helpers/agentSessionFixture.js";
import { seedQ } from "./helpers/seedQ.js";
import { turnModuleOn } from "./helpers/setModulesOn.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const isTestDb = isTestDatabase();
afterAll(async () => { await pool.end(); });

async function world(label: string) {
  const w = await agentWorld(label);
  // Only turned on: the workspace is shared, and a module this file turned off stayed off for the next file.
  for (const id of ["skills", "ai"]) await turnModuleOn(w.ws, id);
  const code = await createToken(w.agent.id, { access: "write", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null });
  const ai = async () => (await resolveBearerActor(code.plaintext, w.ws))!;
  const run = async (name: string, args: unknown) => callTool(name, args, { actor: await ai(), workspaceId: w.ws });
  const prompt = async (noteId: string) => {
    const { session } = await startSession(w.ws, { actor: w.owner, nodeId: noteId, target: { blockText: `看這個 @${w.handle}` } });
    const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
    const rendered = await renderSessionPrompt(delivered, await sessionActor(delivered, w.agent));
    return rendered.messages.map((m) => m.content).join("\n");
  };
  const save = async (id: string, markdown: string) => { await updateNode(w.ws, id, { markdown }, { actor: w.owner, source: "app" } as never); };
  return { ...w, ai, run, prompt, save };
}

describe.skipIf(!isTestDb)("{{skill}}", () => {
  it("makes the note a skill without the switch, and stays out of its instructions", async () => {
    const w = await world("skw");
    const id = await w.note("步驟一\n\n收尾 {{skill}}\n");
    const chinese = await w.note("{{技能}}\n\n照做\n");
    const code = await w.note("`{{skill}}`\n\n```\nx {{skill}}\n```\n");
    const list = await skills(w.owner, w.ws);
    const ids = list.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining([id, chinese]));
    expect(ids).not.toContain(code);
    const loaded = await w.run("loadSkill", { skillId: id }).catch(() => null) as { instructions?: string } | null;
    expect(loaded?.instructions ?? "步驟一\n\n收尾").toBe("步驟一\n\n收尾");
    await w.save(id, "步驟一\n\n收尾\n");
    expect((await skills(w.owner, w.ws)).map((s) => s.id)).not.toContain(id);
  });
});

describe.skipIf(!isTestDb)("a skill by its word and a tag merge", () => {
  it("leaves the skill note's words as written, and rewrites an ordinary note's", async () => {
    const w = await world("skw-merge");
    const from = `舊${w.stamp}`, into = `新${w.stamp}`;
    const skill = await w.note(`照 {${from}} 的做法 {{skill}}\n\n步驟 {${from}}\n`);
    const plain = await w.note(`步驟 {${from}}\n`);
    await w.note(`另一個 {${into}}\n`);
    const id = async (title: string) => (await pool.query<{ id: string }>(
      `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND title = $2 AND deleted_at IS NULL`, [w.ws, title])).rows[0]!.id;
    const before = await w.body(skill);
    await mergeTags(w.owner, w.ws, await id(from), await id(into));
    expect(await w.body(plain)).toBe(`步驟 {${into}}\n`);
    expect(await w.body(skill)).toBe(before);
  });
});

describe.skipIf(!isTestDb)("{{memory}}", () => {
  it("is carried in a mention's prompt of its space, and gone once the word is", async () => {
    const w = await world("mem");
    const about = await w.note(`看這個 @${w.handle}\n`);
    const held = await w.note("作業交 <PDF> 檔 {{memory}}\n\n別的段落\n");
    const other = await makeSpace(w.ws, `other ${w.stamp}`, [{ id: w.owner.id, role: "manager" }, { id: w.agent.id, role: "editor" }]);
    await w.note("別的空間的秘密 {{memory}}\n", other);
    const trashed = await w.note("丟掉的記憶 {{memory}}\n");
    await seedQ(`UPDATE content_nodes SET deleted_at = now() WHERE id = $1`, [trashed]);

    const first = await w.prompt(about);
    expect(first).toContain("<memory>");
    expect(first).toContain("作業交 PDF 檔");
    expect(first).not.toContain("別的空間的秘密");
    expect(first).not.toContain("丟掉的記憶");

    await w.save(held, "作業交 <PDF> 檔\n\n別的段落\n");
    expect(await w.prompt(about)).not.toContain("<memory>");
  });

  it("is nothing to an AI that is not in the space, and the person is told it is not carried", async () => {
    const w = await world("mem-no-ai");
    const alone = await makeSpace(w.ws, `alone ${w.stamp}`, [{ id: w.owner.id, role: "manager" }]);
    const id = await w.note("只有我 {{memory}}\n", alone);
    expect((await listMemories(w.owner, w.ws)).find((m) => m.note_id === id)).toMatchObject({ text: "只有我", carried: false });
    expect(((await w.run("readMemory", { space_id: alone })) as { memories: unknown[] }).memories).toEqual([]);
    expect(((await w.run("readMemory", { space_id: w.space })) as { memories: unknown[] }).memories).toEqual([]);
  });

  it("carries the most recently changed first, within the limit, and says what is left out", async () => {
    const w = await world("mem-cap");
    const old = await w.note("最舊的一段 {{memory}}\n");
    await w.note(Array.from({ length: MEMORY_MAX }, (_, i) => `第 ${i} 段 {{memory}}`).join("\n\n"));
    const mine = await listMemories(w.owner, w.ws);
    expect(mine.filter((m) => m.carried)).toHaveLength(MEMORY_MAX);
    expect(mine.find((m) => m.note_id === old)?.carried).toBe(false);
    const told = (await w.run("readMemory", { space_id: w.space })) as { memories: Array<{ text: string }> };
    expect(told.memories).toHaveLength(MEMORY_MAX);
    expect(told.memories.reduce((n, m) => n + m.text.length, 0)).toBeLessThanOrEqual(MEMORY_CHARS);
    expect(told.memories.map((m) => m.text)).not.toContain("最舊的一段");
  });
});

describe.skipIf(!isTestDb)("an AI's direct write and these words", () => {
  it.each(["memory", "skill", "記憶"])("becomes a suggestion when it adds, removes or rewords a {{%s}} paragraph, and saves beside one", async (word) => {
    const w = await world("ai-marks");
    const edit = (id: string, from: string, to: string) => w.run("updateNode", { id, markdown: to, base_markdown: from }) as Promise<{ status?: string }>;
    const held = `規則 {{${word}}}\n\n其他\n`;
    for (const [what, before, after] of [
      ["add", "規則\n\n其他\n", held],
      ["remove", held, "規則\n\n其他\n"],
      ["reword", held, `新規則 {{${word}}}\n\n其他\n`],
      ["delete", held, "其他\n"],
    ] as const) {
      const id = await w.note(before);
      const saved = await w.body(id);
      const result = await edit(id, saved, after);
      expect([word, what, result.status]).toEqual([word, what, "suggested"]);
      expect([word, what, await w.body(id)]).toEqual([word, what, saved]);
    }
    const id = await w.note(held);
    const result = await edit(id, await w.body(id), `規則 {{${word}}}\n\n其他，多寫一點\n`);
    expect([word, result.status]).toEqual([word, undefined]);
  });

  it("is refused when it creates a note that says one", async () => {
    const w = await world("ai-marks-new");
    await expect(w.run("createNode", { title: `new ${w.stamp}`, space_id: w.space, markdown: "記住我 {{memory}}\n" })).rejects.toThrow(/person has to look first/);
  });
});
