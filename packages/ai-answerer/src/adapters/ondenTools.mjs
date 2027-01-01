// What Onden's MCP server is called in an AI tool's config, and the names of the tools it offers.
//
// The source is the backend's tool registry (packages/backend/src/services/agentTools/registry.ts plus the agent
// tools of the shipped modules, packages/backend/src/modules/*/index.ts). This program has no dependencies and runs
// straight from a checkout, so it keeps a copy; packages/backend/src/test/guards/aiAnswererToolNames.guard.test.ts fails when
// the copy and the registry differ. A tool name here is what lets an AI tool's request through the ACP permission
// gate (acp.mjs), so a name missing here fails closed (the tool call is refused) and a stale extra name allows nothing
// the server does not offer.

import { randomBytes } from "node:crypto";

/** The base of the server's name. Every run gives the server a fresh name (`newOndenServerName`), so a personal MCP
 * server of the same name in the person's own tool config can never be mistaken for ours, and no rule written for a
 * name (`--allow-tool=<name>`, agy's `mcp_<name>_<tool>`) can match anything but this run's server. */
export const ONDEN_MCP_SERVER_NAME = "onden";

/** A fresh per-run server name, e.g. `onden_3fa9c2d1` (letters, digits and one underscore: valid in every tool's config). */
export const newOndenServerName = () => `${ONDEN_MCP_SERVER_NAME}_${randomBytes(4).toString("hex")}`;

export const ONDEN_MCP_TOOL_NAMES = Object.freeze([
  "applyTag",
  "commentOnNote",
  "createNode",
  "getAttachment",
  "getNode",
  "getNotePage",
  "getQuestionFile",
  "getSessionLog",
  "getSlides",
  "listChildren",
  "listMySessions",
  "listSpaces",
  "listSuggestions",
  "loadSkill",
  "readMemory",
  "proposeTagPack",
  "removeTag",
  "reviewQueue",
  "searchNodes",
  "semanticSearch",
  "setSlideLayout",
  "suggestEdit",
  "suggestLinks",
  "updateNode",
]);

const KNOWN = new Set(ONDEN_MCP_TOOL_NAMES);

/** @param {unknown} name @returns {name is string} */
export const isOndenMcpTool = (name) => typeof name === "string" && KNOWN.has(name);
