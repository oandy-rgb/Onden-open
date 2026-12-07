// An agent call whose own work committed, but whose AGENT_TOOL_CALLED record then fails to write, still answers with its result
// (services/agentTools/registry.ts runRecorded). The record is a separate transaction after the tool's writes; answering "failed" here
// would tell the agent a note it created was not created, and its retry would create a second one. The record's failure is logged
// (tool name and token id, never the arguments) and no AGENT_TOOL_FAILED is written. A tool and a prompt go through the same function.
// Kept: a handler that throws still records AGENT_TOOL_FAILED and throws.
//
// The record's failure is injected by wrapping the real appendEventAsCurrentActor: it throws for the next AGENT_TOOL_CALLED only.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { q, getWorkspaceId } from "../db.js";
import { callPrompt, callTool } from "../services/agentTools/index.js";
import { AuthorityError } from "../spine/authority.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();

/** When true, the next AGENT_TOOL_CALLED record write throws (then the flag clears). */
let failNextSuccessRecord = false;
vi.mock("../spine/currentActor.js", async (original) => {
  const real = await original<typeof import("../spine/currentActor.js")>();
  return {
    ...real,
    appendEventAsCurrentActor: async (...args: Parameters<typeof real.appendEventAsCurrentActor>) => {
      if (args[2] === "AGENT_TOOL_CALLED" && failNextSuccessRecord) {
        failNextSuccessRecord = false;
        throw new Error("audit store unavailable");
      }
      return real.appendEventAsCurrentActor(...args);
    },
  };
});

describe.skipIf(!isTestDatabase())("an agent call's success record fails after its work committed", () => {
  let WS = "";
  let logged: string[] = [];
  let spy: ReturnType<typeof vi.spyOn>;
  const agent = () => persistActor(WS, {
    id: "agent", name: `Bot ${randomUUID()}`, type: "agent",
    tokenScope: { tokenId: "fixture", allowedTools: null, access: "write", writeMode: "apply", expiresAt: null },
  });
  const recordsOf = (actor: ActorCtx) => q<{ event_type: string }>(
    `SELECT event_type FROM domain_events WHERE workspace_id = $1 AND event_type IN ('AGENT_TOOL_CALLED', 'AGENT_TOOL_FAILED')
       AND tx_meta->>'token_id' = $2 ORDER BY id`, [WS, actor.tokenScope!.tokenId]);

  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    WS = await getWorkspaceId();
    spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
  });
  afterAll(() => spy.mockRestore());

  it("a write tool answers with the note it created, the note exists, and nothing records the call as failed", async () => {
    const bot = await agent();
    const title = `Created once ${randomUUID()}`;
    logged = [];
    failNextSuccessRecord = true;

    const res = await callTool("createNode", { title, markdown: "secret body text" }, { actor: bot, workspaceId: WS }) as { id: string };

    expect(failNextSuccessRecord, "the injected failure ran").toBe(false);
    expect(res.id).toBeTruthy();
    expect((await q(`SELECT 1 FROM content_nodes WHERE id = $1 AND title = $2`, [res.id, title])).rowCount).toBe(1);
    expect((await recordsOf(bot)).rows.map((r) => r.event_type)).toEqual([]);
    const line = logged.filter((l) => l.includes("[agent-tools]"));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain("createNode");
    expect(line[0]).toContain(bot.tokenScope!.tokenId);
    expect(line[0]).not.toContain(title);
    expect(line[0]).not.toContain("secret body text");
  });

  it("a prompt answers with what it rendered, and nothing records it as failed", async () => {
    const bot = await agent();
    logged = [];
    failNextSuccessRecord = true;

    const rendered = await callPrompt("daily-review", { actor: bot, workspaceId: WS }, async () => ({ text: "rendered prompt" }));

    expect(failNextSuccessRecord, "the injected failure ran").toBe(false);
    expect(rendered).toEqual({ text: "rendered prompt" });
    expect((await recordsOf(bot)).rows.map((r) => r.event_type)).toEqual([]);
    const line = logged.filter((l) => l.includes("[agent-tools]"));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain("prompt:daily-review");
    expect(line[0]).toContain(bot.tokenScope!.tokenId);
  });

  it("with the record working, a successful call is recorded once as called", async () => {
    const bot = await agent();
    await callTool("createNode", { title: `Recorded ${randomUUID()}` }, { actor: bot, workspaceId: WS });
    expect((await recordsOf(bot)).rows.map((r) => r.event_type)).toEqual(["AGENT_TOOL_CALLED"]);
  });

  it("a handler that throws still records AGENT_TOOL_FAILED and throws", async () => {
    const bot = await agent();
    await q(`DELETE FROM space_members WHERE actor_id = $1`, [bot.id]);
    await expect(callTool("createNode", { title: `Nowhere ${randomUUID()}` }, { actor: bot, workspaceId: WS }))
      .rejects.toBeInstanceOf(AuthorityError);
    expect((await recordsOf(bot)).rows.map((r) => r.event_type)).toEqual(["AGENT_TOOL_FAILED"]);
  });

  it("a prompt whose render throws records AGENT_TOOL_FAILED and throws", async () => {
    const bot = await agent();
    await expect(callPrompt("broken", { actor: bot, workspaceId: WS }, async () => { throw new Error("render failed"); }))
      .rejects.toThrow("render failed");
    expect((await recordsOf(bot)).rows.map((r) => r.event_type)).toEqual(["AGENT_TOOL_FAILED"]);
  });
});
