// The AI's two listing tools answer only what the caller's scope and permission allow (query unification step 2):
// queryView (through runWorkspaceQuery, with its total and pages) and searchNodes, for an AI token and for a temporary
// session opened on one space.
//
// SAFETY: only runs against a *_test database; skips otherwise. Each run makes its own workspace.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { pool, q } from "../db.js";
import { queryView } from "../services/agentTools/queryView.js";
import { searchNodes } from "../services/agentTools/searchNodes.js";
import { createTagView, viewCreateSchema } from "../services/tagViews.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { resolveTemporarySessionActor } from "../services/participantSessions.js";
import type { ActorCtx } from "../types.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { newNote, openAs, standardWorld } from "./helpers/sessionWorld.js";
import { seedClassTag } from "./helpers/seedClassTag.js";
import { seedQ } from "./helpers/seedQ.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDatabase())("the AI's listing tools keep to the caller's scope", () => {
  let w: Awaited<ReturnType<typeof standardWorld>>;
  let viewId = "";
  const word = `scopeword${randomUUID().slice(0, 6)}`;
  const inA: string[] = [], inB: string[] = [];
  let readers: Array<{ name: string; actor: ActorCtx; sees: () => string[] }> = [];

  beforeAll(async () => {
    w = await standardWorld("ai-query-scope");
    ownWorkspace = w.ws;
    const tagId = (await seedClassTag(w.ws, { name: `t-${randomUUID().slice(0, 6)}` })).tagId;
    for (const [list, space] of [[inA, w.spaceA], [inA, w.spaceA], [inB, w.spaceB]] as const) {
      const id = await newNote(w.ws, `${word} ${list.length} ${space.slice(0, 4)}`, space);
      await seedQ(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1,$2)`, [id, tagId]);
      list.push(id);
    }
    viewId = (await createTagView(w.owner.ctx, w.ws, tagId, viewCreateSchema.parse({ name: "all" })))!.id;
    // Space B does not let external AI in.
    await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": true}'::jsonb WHERE id = $1`, [w.spaceA]);
    await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": false}'::jsonb WHERE id = $1`, [w.spaceB]);
    const ai = (await resolveBearerActor((await createToken(w.owner.id, { access: "read", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).plaintext, w.ws))!;
    const opened = await openAs(w.owner, w.ws, { spaces: [{ spaceId: w.spaceA, permission: "view" }] });
    const session = (await resolveTemporarySessionActor(opened.credential, w.ws))!;
    readers = [
      { name: "owner", actor: w.owner.ctx, sees: () => [...inA, ...inB] },
      { name: "AI token of the owner", actor: ai, sees: () => inA },
      { name: "temporary session on space A", actor: session, sees: () => inA },
    ];
  });

  afterAll(async () => {
    if (w?.ws) await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [w.ws]);
  });

  it("queryView: every page, and the total, hold only what the caller may read", async () => {
    for (const { name, actor, sees } of readers) {
      const seen: string[] = [];
      for (let offset: number | null = 0; offset !== null;) {
        const page: Awaited<ReturnType<typeof queryView.handler>> = await queryView.handler({ viewId, limit: 1, offset }, { actor, workspaceId: w.ws });
        expect(page.total, name).toBe(sees().length);
        seen.push(...page.rows.map((r) => r.id));
        offset = page.next;
      }
      expect(seen.sort(), name).toEqual([...sees()].sort());
    }
  });

  it("searchNodes: finds only what the caller may read", async () => {
    for (const { name, actor, sees } of readers) {
      const found = await searchNodes.handler({ query: word, limit: 50 }, { actor, workspaceId: w.ws });
      expect(found.map((r) => r.id).sort(), name).toEqual([...sees()].sort());
    }
  });
});
