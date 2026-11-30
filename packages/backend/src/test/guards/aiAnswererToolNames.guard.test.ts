// The AI answering program (packages/ai-answerer) lets an AI tool on someone's computer call Onden's MCP tools only by
// name: its ACP permission gate (src/adapters/acp.mjs) allows a call only when the name is one of Onden's tools. That
// program has no dependencies and runs straight from a checkout, so it keeps a copy of the names
// (src/adapters/ondenTools.mjs). This keeps the copy equal to the one source: the tool registry with the shipped
// modules' tools. A tool added here without updating the copy fails closed on the computer (the call is refused).

import { describe, expect, it } from "vitest";
// @ts-expect-error — a plain .mjs program with no declaration file (same as aiAnswerer.integration.test.ts)
import { ONDEN_MCP_TOOL_NAMES } from "../../../../ai-answerer/src/adapters/ondenTools.mjs";
import { listTools } from "../../services/agentTools/index.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";

registerShippedModules();

describe("the AI answering program's copy of Onden's MCP tool names", () => {
  it("is exactly the registered tools", () => {
    const registered = listTools().map((tool) => tool.name).sort();
    expect([...(ONDEN_MCP_TOOL_NAMES as readonly string[])].sort()).toEqual(registered);
  });
});
