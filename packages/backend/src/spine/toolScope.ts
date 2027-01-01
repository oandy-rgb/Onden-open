// Tool scope of a bearer token: which agent tools a token may call, and the
// error every layer uses to refuse a token. Kept as a dependency-free leaf so
// the spine, currentActor and importers can use it without loading the tool
// registry (services/agentTools/, which itself depends on the spine).
//
//   tokenScope === undefined            → not gated (session / native / no bearer)
//   tokenScope.allowedTools  === null   → unrestricted tool surface
//   tokenScope.allowedTools  === []     → no tools allowed (lockdown)
//
// WHAT a token may read or write is decided by spaces (spine/spaceScope.ts).

import { AI_DIRECT_EVENTS } from "./aiDirectEvents.js";
import { createContextSlot } from "../requestContext.js";
import type { ActorCtx } from "../types.js";

/** Distinguishes scope rejection (403) from generic tool errors (500).
 *  Day 3 read-only tools only throw `tool_not_allowed`. Day 4+ write tools
 *  add `tag_not_allowed` when the target node carries no token-allowed tag. */
export class ScopeError extends Error {
  constructor(
    public code:
      | "tool_not_allowed"
      | "tag_not_allowed"
      | "token_expired"
      | "token_revoked"
      | "suggest_only",
    message: string,
  ) {
    super(message);
    this.name = "ScopeError";
  }
}

/** An AI's direct write that would make a note fetch something from outside Onden that it did not, or that adds, removes
 *  or rewords a `{{skill}}` or `{{memory}}` block (spine/aiWrite.ts):
 *  nothing of it is saved, and a person looks first. */
export class OutsideContentError extends ScopeError {
  constructor() {
    super("suggest_only", "This adds a picture, video or embed from outside Onden that the note did not have, or changes a {{skill}} or {{memory}} paragraph, so a person has to look first and nothing of this write was saved. " +
      "Send a change of the body with suggestEdit (updateNode does that by itself). For a new note, create it without that content, then add it with updateNode.");
    this.name = "OutsideContentError";
  }
}

/** May `actor` call `toolName`? The rule above; assertToolAllowed throws. */
export function isToolAllowed(actor: ActorCtx, toolName: string): boolean {
  const allowed = actor.tokenScope?.allowedTools;
  return allowed == null || allowed.includes(toolName);
}

export function assertToolAllowed(actor: ActorCtx, toolName: string): void {
  if (!isToolAllowed(actor, toolName)) {
    throw new ScopeError(
      "tool_not_allowed",
      `Token ${actor.tokenScope?.tokenId} does not allow tool '${toolName}'`,
    );
  }
}

/** Events an agent in `suggest` mode may still write through mutate(): filing
 *  its own suggestion. Everything else (a note, tag or edge change) is refused
 *  there, whichever tool or runtime asked: the suggest rule does not depend on
 *  the tool list a client was shown. */
export const SUGGEST_MODE_EVENTS: readonly string[] = ["AI_SUGGESTION_CREATED"];

export function suggestOnlyError(actor: ActorCtx, eventType: string): ScopeError {
  return new ScopeError(
    "suggest_only",
    `Agent ${actor.id} saves its edits as suggestions there; it cannot write '${eventType}' directly. Propose text with updateNode or suggestEdit, or say what you cannot do with commentOnNote.`,
  );
}

/** The grant of an AI whose writes are gated: an agent that came with a token. Undefined for everyone else. */
export function aiScope(actor: ActorCtx): ActorCtx["tokenScope"] {
  return actor.type === "agent" ? actor.tokenScope : undefined;
}

/** Throws unless `actor` may write an event of `eventType` at all: an agent that
 *  only suggests may only file suggestions, and one that writes directly only the
 *  kinds AI_DIRECT_EVENTS allows. WHERE it may write them is spine/aiWrite.ts.
 *  Others: no restriction here. */
export function assertWriteModeAllows(actor: ActorCtx, eventType: string): void {
  const scope = aiScope(actor);
  if (!scope || SUGGEST_MODE_EVENTS.includes(eventType)) return;
  const suggestOnly = scope.writeMode === "suggest" || AI_DIRECT_EVENTS[eventType] !== true;
  if (suggestOnly) throw suggestOnlyError(actor, eventType);
}

const invocation = createContextSlot<readonly string[]>();

/** Registry-owned invocation identity, preserved across awaits while a tool
 * waits for a write transaction. The name comes from the registered tool,
 * never from the handler's arguments. Nested calls retain their outer gates.
 * This establishes context only; current authority is checked after reload. */
export function withToolAuthority<T>(toolName: string, body: () => Promise<T>): Promise<T> {
  return invocation.run([...(invocation.getStore() ?? []), toolName], body);
}

/** Check a freshly loaded actor/token against the active tool invocation.
 * Call inside the same locked transaction as its write. With no tool context
 * (ordinary session operations), this adds no tool-specific restriction. */
export function assertCurrentToolAllowed(actor: ActorCtx): void {
  for (const toolName of invocation.getStore() ?? []) assertToolAllowed(actor, toolName);
}
