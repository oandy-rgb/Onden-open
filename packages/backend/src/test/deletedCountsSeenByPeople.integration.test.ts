// Counts a person reads about notes, not about rows: 「最近刪除」 says how many notes went in with a deleted one, and
// 「帶過來」 says how many notes a device holds. A task written as a line of a note is part of that note in both.
import { afterAll, describe, expect, it, vi } from "vitest";
import { pool } from "../db.js";
import { createNote } from "../services/noteCreate.js";
import { recentlyDeleted } from "../services/history/activity.js";
import { trashNode } from "../services/nodeTrash.js";
import { readJoinRemoval } from "../spine/stampedImport.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDb)("counts of notes a person sees", () => {
  it("a deleted note says how many notes went in under it, task lines not among them", async () => {
    const w = await agentWorld("under", { ownWorkspace: { modules: ["tasks"] } });
    WS = w.ws;
    const make = async (title: string, parentId?: string, markdown = "") =>
      (await createNote({ actor: w.owner, workspaceId: w.ws, title, markdown, ...(parentId ? { parentId } : { spaceId: w.space }), event: { uiContext: "test" } })).node.id as string;
    const parent = await make("父");
    const child = await make("子", parent, "- [ ] 一件事 {task}\n");
    await make("孫", child);
    const alone = await make("單獨");
    await trashNode(w.owner, w.ws, parent);
    await trashNode(w.owner, w.ws, alone);
    const { notes } = await recentlyDeleted(w.owner, w.ws, { days: 30 });
    expect(Object.fromEntries(notes.map((n) => [n.title, n.under]))).toEqual({ 父: 2, 單獨: 0 });
  });

  it("what a join would erase counts a note with task lines once", async () => {
    const w = await agentWorld("joincount", { ownWorkspace: { modules: ["tasks"] } });
    WS = w.ws;
    const before = await readJoinRemoval();
    await w.note("- [ ] 甲 {task}\n- [x] 乙 {task}\n");
    expect((await readJoinRemoval()).own_notes - before.own_notes).toBe(1);
  });
});
