// The AI panel and @mentions read a PDF note's text (services/noteTextForAi.ts through services/harness/scope.ts): a note whose
// pages are a PDF keeps the extracted text in `pdf_text`, not the body, and a model shown only the body said the note was empty.
// The prompts are rendered the way every runtime renders them (agentSessionPrompt.renderSessionPrompt); no model is called.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";

import { pool } from "../db.js";
import { renderSessionPrompt } from "../services/agentSessionPrompt.js";
import type { AgentSession } from "../services/agentSessionStore.js";
import { FOCUS_NOTE_BLOCK_UNITS, NOTE_BLOCK_UNITS } from "../services/noteTextForAi.js";

// The heading noteTextForAi puts before a PDF's text (kept private there; the words are what a model reads).
const PDF_TEXT_HEADING = "--- Text extracted from this note's PDF pages (the file, not the person's own writing) ---";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

type World = Awaited<ReturnType<typeof agentWorld>>;
const PAGES = JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: "/api/media/hw.pdf", from: 1, to: null }] });

async function setAttr(w: World, nodeId: string, key: string, value: string): Promise<void> {
  await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1, $2, $3, $4, 'text')`, [w.ws, nodeId, key, value]);
}
/** A note made from a PDF after the PDF became the note's pages: `note_pages` with a PDF run, the text in `pdf_text`. */
async function pdfNote(w: World, body: string, pageTexts: string[] | null, spaceId?: string): Promise<string> {
  const id = await w.note(body, spaceId);
  await setAttr(w, id, "note_pages", PAGES);
  if (pageTexts) await setAttr(w, id, "pdf_text", JSON.stringify(Object.fromEntries(pageTexts.map((t, i) => [`r1:${i + 1}`, t]))));
  return id;
}

function session(w: World, nodeId: string, kind: AgentSession["kind"]) {
  const id = randomUUID();
  return {
    id, workspace_id: w.ws, node_id: nodeId, initiator_id: w.owner.id, created_at: new Date().toISOString(),
    prompt: "怎麼寫", kind, skill_node_id: null, skill_ref: null, lead_in: "",
  };
}
/** The panel_chat prompt for a turn on `nodeId` (with notes the person added), as one string. */
async function panelPrompt(w: World, nodeId: string, added: string[] = []): Promise<string> {
  const s = session(w, nodeId, "panel_chat");
  if (added.length) {
    await seedQ(
      `INSERT INTO agent_sessions (id, workspace_id, agent_actor_id, initiator_id, node_id, space_id, prompt, kind, runtime, scope_node_ids, deadline_at)
       VALUES ($1, $2, $3, $4, $5, $6, '怎麼寫', 'panel_chat', 'mcp', $7::uuid[], now() + interval '1 hour')`,
      [s.id, w.ws, w.agent.id, w.owner.id, nodeId, w.space, added]);
  }
  const rendered = await renderSessionPrompt(s, w.owner);
  return rendered.messages.map((m) => m.content).join("\n");
}
const count = (text: string, part: string) => text.split(part).length - 1;

describe.skipIf(!isTestDb)("the AI panel reads a PDF note's text", () => {
  it("a new PDF note with an empty body: the prompt carries pdf_text, marked as the PDF's", async () => {
    const w = await agentWorld("pdf-new");
    const id = await pdfNote(w, "", ["第一題：證明 P≠NP", "第二題：寫出遞迴式"]);
    const text = await panelPrompt(w, id);
    expect(text).toContain(PDF_TEXT_HEADING);
    expect(text).toContain("第一題：證明 P≠NP\n第二題：寫出遞迴式");
  });

  it("body and pdf_text: both, the person's writing first", async () => {
    const w = await agentWorld("pdf-both");
    const id = await pdfNote(w, "我的解法草稿", ["題目本文"]);
    const text = await panelPrompt(w, id);
    const body = text.indexOf("我的解法草稿");
    const heading = text.indexOf(PDF_TEXT_HEADING);
    const pdf = text.indexOf("題目本文");
    expect(body).toBeGreaterThanOrEqual(0);
    expect(body).toBeLessThan(heading);
    expect(heading).toBeLessThan(pdf);
  });

  it("the open note holds more than an added note, and a cut says so and points at getNode", async () => {
    const w = await agentWorld("pdf-cut");
    const homework = "甲".repeat(10_000); // a homework's text: over the 4,000 of an added note, within the open note's limit
    const open = await pdfNote(w, "", [homework]);
    const added = await pdfNote(w, "", ["乙".repeat(10_000)]);
    const text = await panelPrompt(w, open, [added]);
    expect(text).toContain(homework);
    expect(count(text, "乙")).toBeLessThan(NOTE_BLOCK_UNITS);
    expect(text).toMatch(/\[\d+ more characters of this note are not shown here\. Call getNode on this note: its pdf_text holds the PDF's whole text\.\]/);

    const huge = await pdfNote(w, "", ["丙".repeat(FOCUS_NOTE_BLOCK_UNITS + 5_000)]);
    const cut = await panelPrompt(w, huge);
    expect(count(cut, "丙")).toBeLessThan(FOCUS_NOTE_BLOCK_UNITS);
    expect(cut).toContain("more characters of this note are not shown here");
  });

  it("a scan (no pdf_text): the sentence that no text could be extracted, not an empty note", async () => {
    const w = await agentWorld("pdf-scan");
    const id = await pdfNote(w, "", null);
    expect(await panelPrompt(w, id)).toContain("no text could be extracted from it (a scan or pictures only)");
  });

  it("an older PDF note (pdf_url, the text in its body): the text appears once", async () => {
    const w = await agentWorld("pdf-old");
    const id = await w.note("舊形狀的抽出文字OLDMARK");
    await setAttr(w, id, "pdf_url", "/api/media/old.pdf");
    await setAttr(w, id, "pdf_text", JSON.stringify({ "1": "舊形狀的抽出文字OLDMARK" }));
    const text = await panelPrompt(w, id);
    expect(count(text, "OLDMARK")).toBe(1);
    expect(text).not.toContain(PDF_TEXT_HEADING);
  });

  it("a note in a space that keeps its notes from outside AI: its pdf_text never reaches the prompt", async () => {
    const w = await agentWorld("pdf-local");
    const local = await makeSpace(w.ws, `local ${w.stamp}`, [{ id: w.owner.id, role: "manager" }], { publish: false, external_ai: false, backup: true });
    const open = await pdfNote(w, "", ["可以送出的題目"]);
    const kept = await pdfNote(w, "", ["LOCALONLY 不能送出的文字"], local);
    const text = await panelPrompt(w, open, [kept]);
    expect(text).toContain("可以送出的題目");
    expect(text).not.toContain("LOCALONLY");
  });
});

describe.skipIf(!isTestDb)("an @mention reads a PDF note's text", () => {
  it("the mention's note carries its pdf_text, with the open note's larger limit", async () => {
    const w = await agentWorld("pdf-mention");
    const homework = "丁".repeat(10_000);
    const id = await pdfNote(w, "@ai 幫我看", [homework]);
    const rendered = await renderSessionPrompt(session(w, id, "mention"), w.owner);
    const text = rendered.messages.map((m) => m.content).join("\n");
    expect(text).toContain(PDF_TEXT_HEADING);
    expect(text).toContain(homework);
  });
});
