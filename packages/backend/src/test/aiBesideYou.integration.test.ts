// An AI writing a note directly beside a person (issue #3863, second step), through the real tool surface: the paragraph someone
// is typing in is not changed under them, everything else is saved, long text goes in one paragraph at a time, and a live room
// shows who is writing.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ChangeSet } from "@codemirror/state";
import type { CollabFrame } from "@onden/contract";
import { pool, q } from "../db.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { rejectSuggestionItems } from "../services/aiSuggestions.js";
import { callTool, InMemoryRateLimiter, setRateLimiter } from "../services/agentTools/index.js";
import { patchRole } from "../services/aiRoles.js";
import { updateNode } from "../services/nodeUpdate.js";
import { undoAgentRun } from "../services/history/index.js";
import { agentRunsStartedBetween } from "../services/history/agentRuns.js";
import { collabRooms } from "../modules/collab/rooms.js";
import { splitParagraphs } from "@onden/markdown";
import { CollabEditorSim } from "./helpers/collabEditor.js";
import { random } from "./helpers/replayHistories.js";
import { PROPS_RUNS, seedFrom } from "./helpers/propsConfig.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { asSent, FOLLOWS } from "./helpers/engineTyping.js";

const isTestDb = isTestDatabase();
afterAll(async () => { await pool.end(); });
afterEach(async () => {
  vi.useRealTimers();
  await collabRooms.reactionsSettled();
  collabRooms.closeAll();
  collabRooms.stopListening();
});

async function world(label: string, mode: "apply" | "suggest" = "apply") {
  const w = await agentWorld(label);
  await patchRole(w.ws, w.agent.id, { spaceWrite: { spaceId: w.space, aiWrite: mode } }, { actor: w.owner });
  const code = await createToken(w.agent.id, { access: "write", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null });
  const ai = async () => (await resolveBearerActor(code.plaintext, w.ws))!;
  type Answer = { markdown?: string; held_back?: { places: number }; status?: string };
  const write = async (args: Record<string, unknown>) => (await callTool("updateNode", args, { actor: await ai(), workspaceId: w.ws })) as Answer;
  /** The owner saves the note the way an editor does. */
  const person = async (id: string, from: string, to: string) => { await updateNode(w.ws, id, { markdown: to }, { actor: w.owner, baseMarkdown: from }); };
  const suggested = async (id: string) => (await q<{ base_text: string; new_text: string | null; kind: string }>(
    `SELECT i.kind, i.base_text, i.new_text FROM ai_edit_suggestion_items i JOIN ai_edit_suggestions s ON s.id = i.suggestion_id
      WHERE s.node_id = $1 AND i.status = 'pending' ORDER BY s.created_at, i.seq`, [id])).rows;
  /** A note a person has just typed a second paragraph into. */
  const typedInto = async (first = "The first paragraph.", second = "What the person is typing.") => {
    const id = await w.note(`${first}\n`);
    await person(id, `${first}\n`, `${first}\n\n${second}\n`);
    return id;
  };
  return { ...w, ai, write, person, suggested, typedInto };
}

/** The owner's editor types `updates` (ChangeSets) made on the text it joined with. */
const submitTyping = (w: { ws: string; owner: Parameters<typeof collabRooms.submit>[0] }, id: string, joined: { client_id: string; version: number }, updates: unknown[]) =>
  collabRooms.submit(w.owner, w.ws, id, joined.client_id, joined.version,
    asSent(collabRooms.roomOf(w.ws, id)!.engine, joined.client_id, joined.version, updates) as Parameters<typeof collabRooms.submit>[5], undefined);

describe.skipIf(!isTestDb)("an AI writing beside a person", () => {
  it("does not change the paragraph a person just typed in: that change is suggested, the rest is saved", async () => {
    const w = await world("by-rewrite");
    const id = await w.typedInto();
    const read = await w.body(id);
    const answer = await w.write({ id, markdown: "The first paragraph, by the AI.\n\nThe AI's words instead.\n", base_markdown: read });
    expect(await w.body(id)).toBe("The first paragraph, by the AI.\n\nWhat the person is typing.\n");
    expect(answer.held_back?.places).toBe(1);
    expect(answer.markdown).toBe(await w.body(id));
    expect(await w.suggested(id)).toMatchObject([{ kind: "replace", base_text: "What the person is typing." }]);
  });

  const short = "Cats sleep most of the day.", long = "Dogs need walks, toys and company every day.";
  it.each([
    ["splits it", `${short} ${long}`, `${short}\n\n${long} Typed.`, false],
    ["splits it in a live room", `${short} ${long}`, `${short}\n\n${long} Typed.`, true],
    ["joins it to the one above", `${long}\n\n${short}`, `${long} ${short} Typed.`, false],
    ["joins it to the one below", `${short}\n\n${long}`, `${short} Typed. ${long}`, false],
  ])("saves neither half where it %s, so nothing is there twice", async (_name, before, proposed, live) => {
    const w = await world("by-halves");
    const id = await w.note(before);
    const read = before.replace(short, `${short} Typed.`);
    await w.person(id, before, read);
    if (live) { collabRooms.listen(); await collabRooms.join(w.owner, w.ws, id, () => {}, { admit: null, follows: FOLLOWS }); }
    const answer = await w.write({ id, markdown: proposed, base_markdown: read });
    await collabRooms.reactionsSettled();
    expect(await w.body(id)).toBe(read);
    expect(answer.held_back?.places).toBe(2);
  });

  it.each([
    ["out of it to the next", "Apples are sweet", "bread is fresh", "Apples are sweet\n\ntoday bread is fresh\n", "first"],
    ["into it from elsewhere", "然後天黑了", "我們先吃飯再回家", "天黑了\n\n我們然後先吃飯再回家\n", "second"],
  ])("keeps one word it moves %s where it was, also once the suggestion is turned down", async (_name, first, second, proposed, typed) => {
    const w = await world("by-one-word");
    // the person has just typed the end of one of the two paragraphs
    const before = `${first}\n\n${second}\n`;
    const read = typed === "first" ? `${first} today\n\n${second}\n` : `${first}\n\n${second}了\n`;
    const id = await w.note(before);
    await w.person(id, before, read);
    const answer = await w.write({ id, markdown: typed === "first" ? proposed : proposed.replace("回家", "回家了"), base_markdown: read });
    expect(answer.held_back?.places).toBe(2);
    const [suggestion] = (await q<{ id: string }>("SELECT id FROM ai_edit_suggestions WHERE node_id = $1", [id])).rows;
    await rejectSuggestionItems(w.ws, { actor: w.owner, suggestionId: suggestion!.id, itemIds: "all" });
    expect(await w.body(id)).toBe(read);
  });

  it("does not remove it, and a rewrite of the whole note leaves it standing", async () => {
    const w = await world("by-delete");
    const id = await w.typedInto();
    await w.write({ id, markdown: "The first paragraph.\n", base_markdown: await w.body(id) });
    expect(await w.body(id)).toContain("What the person is typing.");
    await w.write({ id, markdown: "# Outline\n\nAll new.\n", base_markdown: await w.body(id) });
    expect(await w.body(id)).toContain("What the person is typing.");
    expect((await w.suggested(id)).length).toBeGreaterThan(0);
  });

  it("changes it once the person has been away from it", async () => {
    const w = await world("by-later");
    const id = await w.typedInto();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31_000);
    const answer = await w.write({ id, markdown: "The AI's only paragraph.\n", base_markdown: await w.body(id) });
    expect(answer.held_back).toBeUndefined();
    expect(await w.body(id)).toBe("The AI's only paragraph.\n");
  });

  it("adds a paragraph at a time and changes one, without being sent the whole note", async () => {
    const w = await world("by-piece");
    const id = await w.typedInto();
    await w.write({ id, append: "A first section." });
    await w.write({ id, append: "A second section." });
    // sent again, as after a lost answer
    await w.write({ id, append: "A second section." });
    await w.write({ id, replace_paragraph: { old: "A first section.", new: "A first section, revised." } });
    expect(await w.body(id)).toBe("The first paragraph.\n\nWhat the person is typing.\n\nA first section, revised.\n\nA second section.\n");
    const held = await w.write({ id, replace_paragraph: { old: "What the person is typing.", new: "Not this." } });
    expect(held.held_back?.places).toBe(1);
    expect(await w.body(id)).toContain("What the person is typing.");
    await expect(w.write({ id, replace_paragraph: { old: "No such paragraph.", new: "x" } })).rejects.toThrow(/no paragraph/);
    await expect(w.write({ id, append: "x", markdown: "y", base_markdown: "z" })).rejects.toThrow();
  });

  it("where it only suggests, the one-paragraph forms are refused and nothing is written", async () => {
    const w = await world("by-suggest", "suggest");
    const id = await w.note("a\n");
    await expect(w.write({ id, append: "b" })).rejects.toThrow(/suggest/);
    expect(await w.body(id)).toBe("a\n");
    expect(await w.suggested(id)).toEqual([]);
  });

  it("keeps a person's words when all it wrote in the note is undone together", async () => {
    const w = await world("by-undo");
    const id = await w.note("Mine.\n");
    await w.write({ id, append: "AI one." });
    const between = await w.body(id);
    await w.person(id, between, between.replace("Mine.", "Mine, and more of mine."));
    await w.write({ id, append: "AI two." });
    const runs = await agentRunsStartedBetween(w.owner, w.ws, new Date(Date.now() - 60_000), new Date(Date.now() + 60_000));
    const run = runs.find((r) => r.agentActorId === w.agent.id)!;
    await undoAgentRun(w.ws, run.runId, [id], { actor: w.owner });
    expect(await w.body(id)).toBe("Mine, and more of mine.\n");
  });

  it("leaves the paragraph a caret is in, and the words not stored yet; the room shows who is writing", async () => {
    const w = await world("by-room");
    const text = "Top paragraph.\n\nCaret paragraph.\n\nEnd paragraph.";
    const id = await w.note(text);
    const timing = { ...collabRooms.timing };
    collabRooms.timing.writerShownMs = 400;
    try {
      collabRooms.listen();
      const frames: CollabFrame[] = [];
      const joined = await collabRooms.join(w.owner, w.ws, id, (f) => frames.push(f), { admit: null, follows: FOLLOWS });
      // the caret stands in the second paragraph; the third is typed into and not stored yet
      await collabRooms.cursor(w.owner, w.ws, id, { client_id: joined.client_id, version: joined.version, anchor: 20, head: 20 });
      await submitTyping(w, id, joined, [{ changes: ChangeSet.of({ from: text.length, insert: " typed" }, text.length).toJSON() }]);
      const answer = await w.write({ id, markdown: "Top by AI.\n\nCaret by AI.\n\nEnd by AI.", base_markdown: text });
      expect(answer.held_back?.places).toBe(2);
      await collabRooms.reactionsSettled();
      const room = collabRooms.roomOf(w.ws, id)!;
      expect(room.text).toBe("Top by AI.\n\nCaret paragraph.\n\nEnd paragraph. typed");
      await room.flush();
      expect(await w.body(id)).toBe(room.text);
      const named = () => [...frames].reverse().find((f) => f.kind === "participants")!;
      expect(named().kind === "participants" && named().participants.map((p) => p.name)).toContain(w.agent.name);
      await vi.waitFor(() => expect(named().kind === "participants" && named().participants.map((p) => p.name)).not.toContain(w.agent.name), { timeout: 5_000 });
    } finally {
      Object.assign(collabRooms.timing, timing);
    }
  });

  it("what it adds after the paragraph being typed does not come between the words typed", async () => {
    const w = await world("by-order");
    const id = await w.note("Person writes:");
    collabRooms.listen();
    const joined = await collabRooms.join(w.owner, w.ws, id, () => {}, { admit: null, follows: FOLLOWS });
    await submitTyping(w, id, joined, [{ changes: ChangeSet.of({ from: 14, insert: " alpha" }, 14).toJSON() }]);
    await w.write({ id, append: "An AI section." });
    await collabRooms.reactionsSettled();
    const room = collabRooms.roomOf(w.ws, id)!;
    await room.flush();
    expect(room.text).toBe("Person writes: alpha\n\nAn AI section.");
    expect(await w.body(id)).toBe(room.text);
  });

  // A person types in a room (each letter one of a kind) while an AI writes the same note from what it read some steps ago: rewriting,
  // removing and splitting paragraphs, adding its own. Every letter the person typed stays; a paragraph holding one that the room
  // knows of is word for word as it was after each of the AI's writes; the editor, the room and the note end up with the same text.
  it("keeps what a person types while the AI writes beside them", async () => {
    const runs = Math.max(6, Math.round(PROPS_RUNS / 20));
    try {
      // (one connection code writes far more often here than a person's AI may in a minute)
      setRateLimiter({ check: async () => {}, reset: async () => {} });
      const w = await world("by-random");
      collabRooms.listen();
      for (let run = 0; run < runs; run++) {
        const seed = seedFrom("AI_BESIDE_SEED") + run;
        const next = random(seed);
        const steps: string[] = [];
        const id = await w.note("one first mark\n\ntwo second mark\n\nthree third mark");
        await collabRooms.join(w.owner, w.ws, id, () => {}, { admit: null, follows: FOLLOWS });
        const room = collabRooms.roomOf(w.ws, id)!;
        const sim = new CollabEditorSim("typist", { join: (_p, canEdit, push) => room.join({ actorId: w.owner.id, name: w.owner.name, tokenId: undefined }, canEdit, push) } as typeof room);
        const typed: string[] = [];
        const mine = /[\uE000-\uF8FF]/;
        const settle = async () => { await collabRooms.reactionsSettled(); while (sim.deliver()); };
        const send = () => {
          const batch = sim.resend() ?? sim.nextBatch();
          if (!batch) return;
          room.submit(sim.clientId, batch.version, batch.changes, batch.key);
          sim.answered();
        };
        let read = await w.body(id);
        for (let step = 0; step < 30; step++) {
          const kind = next(6);
          steps.push(String(kind));
          if (kind <= 1) {
            const letter = String.fromCharCode(0xe000 + typed.length);
            typed.push(letter);
            const at = next(sim.text.length + 1);
            sim.type(at, next(8) === 0 ? `\n\n${letter}` : letter);
          } else if (kind === 2) { send(); while (sim.deliver()); }
          else if (kind === 3) { await room.flush(); await settle(); }
          else if (kind === 4) { read = await w.body(id); }
          else {
            send();
            await settle();
            const held = splitParagraphs(room.text).filter((p) => mine.test(p.body)).map((p) => p.body);
            const ps = splitParagraphs(read).map((p) => p.body);
            const at = next(ps.length + 1);
            const how = next(7);
            const cut = (p: string) => Math.max(1, p.indexOf(" ") + 1);
            const joined = (from: number) => (from < 0 || from + 1 >= ps.length ? ps : [...ps.slice(0, from), `${ps[from]} ${ps[from + 1]}`, ...ps.slice(from + 2)]);
            const proposed = how === 0 ? ps.filter((_, i) => i !== at) : how === 1 ? ps.flatMap((p, i) => (i === at ? [`ai rewrote ${step}`] : [p]))
              : how === 2 ? ps.flatMap((p, i) => (i === at ? [p.slice(0, cut(p)).trim(), p.slice(cut(p))] : [p]))
              : how === 3 ? ps.flatMap((p, i) => (i === at ? [p.slice(cut(p)), p.slice(0, cut(p)).trim()] : [p]))
              : how === 4 ? joined(at - 1) : how === 5 ? joined(at) : [...ps, `ai added ${step}`];
            const markdown = proposed.join("\n\n");
            if (markdown !== read) await w.write({ id, markdown, base_markdown: read });
            await settle();
            const after = splitParagraphs(room.text).map((p) => p.body);
            for (const body of held) expect(after, `seed ${seed} steps ${steps}`).toContain(body);
          }
        }
        for (let i = 0; i < 4; i++) { send(); await settle(); await room.flush(); }
        await settle();
        const stored = await w.body(id);
        // (exactly once: a split or a join saved by half would leave it twice)
        for (const letter of typed) expect(stored.split(letter).length - 1, `seed ${seed} steps ${steps}`).toBeLessThanOrEqual(1);
        for (const letter of typed) expect(stored, `seed ${seed} steps ${steps}`).toContain(letter);
        // (and what the note began with and the AI added)
        for (const mark of ["first", "second", "third", ...steps.keys()].map((m) => (typeof m === "number" ? new RegExp(`ai (added|rewrote|split) ${m}(?![0-9])`, "g") : new RegExp(m, "g")))) {
          expect(stored.match(mark)?.length ?? 0, `seed ${seed} steps ${steps} ${mark.source}`).toBeLessThanOrEqual(1);
        }
        expect(sim.text, `seed ${seed}`).toBe(room.text);
        expect(stored, `seed ${seed}`).toBe(room.text);
        // (and the count of joins with it: one person may join only so often)
        await collabRooms.reactionsSettled();
        collabRooms.closeAll();
      }
    } finally {
      setRateLimiter(new InMemoryRateLimiter());
    }
  }, 240_000);
});
