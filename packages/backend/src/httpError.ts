// The HTTP error boundary — one mapping from thrown errors to API responses.
//
// A request that fails INPUT validation is the caller's fault and must read
// as 4xx, never 500: without this, every route that calls
// `schema.parse(await c.req.json())` bare turned a malformed body — empty
// title, limit: 0, truncated JSON — into Hono's default "Internal Server
// Error", which (a) lies to the client, (b) trips 5xx alerting for hostile-
// but-harmless input (found by src/test/boundarySweep.integration.test.ts).
//
// Spine errors map here too: UnauthorizedError → 401, AuthorityError /
// ScopeError → 403, body { error: <message> } — the exact response the
// per-route `catch { spineErrorStatus(e) … }` blocks used to build. That
// catch was copy-pasted ~55 times across route files for no behavioral gain;
// routes now just throw and this single handler answers. Catch blocks that do
// MORE than the mapping (cleanup, 409 detail payloads, batch skip-and-
// continue) survive in their routes and rethrow what they don't handle.
//
// Lives in its own module (not inline in index.ts) so test harnesses that
// assemble a Hono app from individual routers mount the SAME boundary the
// production app runs — a router test asserting 401/403 is asserting this
// mapping, never a copy of it.

import { ConflictChanged } from "./services/noteConflicts.js";
import type { Context } from "hono";
import { z } from "zod";
import { log } from "./logger.js";
import { linePath } from "./accessLog.js";
import { isUnstorableText } from "./dbErrors.js";
import { spineErrorStatus, IdempotentReplay, AuthorityError } from "./spine/mutate.js";
import { ScopeError } from "./spine/toolScope.js";
import { ActorGoneError } from "./spine/actor.js";
import { resourceMetadataUrl, signInAddress } from "./services/aiSignIn.js";
import { actorGoneDuring } from "./spine/currentActor.js";
import type { ActorCtx } from "./types.js";
import { WorkspaceBusyError } from "./spine/eventLock.js";
import { isTakedownNotRecorded, TAKEDOWN_NOT_RECORDED } from "./spine/nodeHooks.js";
import { RateLimitError } from "./services/agentTools/index.js";

import { NodeUpdateError } from "./services/nodeUpdate.js";
import { BoardCardNoteMissingError } from "./services/boardWrites.js";
import { AgentRunError, RewindError } from "./services/history/index.js";
import { ModuleTagParentError, ParentKindError } from "./services/parentKind.js";
import { NodeTrashError } from "./services/nodeTrash.js";
import { BlockChildError } from "./services/blockChildNote.js";
import { SpaceMoveError } from "./services/spaces.js";
import { TagMembershipError } from "./services/tagMembershipWrites.js";
import { ModuleLibraryError, ModuleNotImportedError } from "./services/workspaceModules.js";
import { AttributeWriteError } from "./services/attributeWrites.js";
import { TagMergeError } from "./services/tagMerge.js";
import { ReservedTagError } from "./services/reservedTags.js";
import { TagViewNameConflictError } from "./services/tagViews.js";
import { ViewModuleTagError } from "./services/viewModules.js";
import { isTagNameConflict, TagCreateRefusal, TagNameConflictError, TagNameShapeError } from "./services/tagHierarchy.js";
import { ChromeStale } from "./services/siteConfig.js";
import { DerivedEdgeError } from "./services/edgeWrites.js";
import { CodedStatusError, StatusError } from "./statusError.js";
import { InvalidFieldError } from "./services/fieldSchema.js";
import { NoteSizeError } from "./services/noteSize.js";
import { FieldNameClashError } from "./services/tagFields.js";
import { BackupFileError, BackupRestoreRefusal, BackupUploadNotFound } from "./services/backupFile.js";
import { InviteError } from "./services/actorInvites.js";
import { AgentSessionError } from "./services/agentSessionError.js";
import { PeerScopeRefused } from "./services/peerAdmission.js";

export async function apiOnError(err: Error, c: Context): Promise<Response> {
  // Idempotent replay is a SUCCESS, not an error: the original write already
  // committed, so re-running is a no-op. The claim now lives inside the route's
  // transaction (spine mutate()), so reaching here means the prior attempt
  // genuinely committed — never the old bug where a rolled-back write left a
  // committed key behind and a retry was wrongly short-circuited.
  if (err instanceof IdempotentReplay) {
    return c.json({ deduped: true }, 200);
  }
  // Per-actor metering (agent tools, the AI endpoints): one 429 envelope.
  if (err instanceof RateLimitError) {
    c.header("Retry-After", String(err.retryAfterSeconds));
    return c.json({ error: "rate_limited", detail: err.message, retry_after_seconds: err.retryAfterSeconds }, 429);
  }
  // Another write held the workspace lock past its wait limit: nothing was written, send it again.
  if (err instanceof WorkspaceBusyError) {
    c.header("Retry-After", String(err.retryAfterSeconds));
    return c.json({ error: err.code, retry_after_seconds: err.retryAfterSeconds }, 503);
  }
  // The website's takedown could not be stored: nothing was written, and a queue sends it again (500).
  if (isTakedownNotRecorded(err)) {
    log.error("http", "takedown not recorded", { path: linePath(c.req.path), err: err.cause });
    return c.json({ error: TAKEDOWN_NOT_RECORDED }, 500);
  }
  if (err instanceof ActorGoneError) logActorGone(c);
  const s = spineErrorStatus(err);
  if (s) {
    if (s === 401) offerSignIn(c);
    return c.json({ error: err.message || (s === 401 ? "unauthorized" : "forbidden") }, s);
  }
  if (err instanceof AgentSessionError) return c.json({ error: err.code, detail: err.message }, err.status);
  if (err instanceof BlockChildError) return c.json({ error: err.code, ...err.detail }, err.status);
  if (err instanceof NodeUpdateError) {
    return c.json(err.code ? { error: err.code, detail: err.message } : { error: err.message }, err.status);
  }
  if (err instanceof AgentRunError) return c.json({ error: err.message }, err.status);
  if (err instanceof RewindError) return c.json({ error: err.code }, err.status);
  if (err instanceof ParentKindError) return c.json({ error: err.code, detail: err.message }, 409);
  if (err instanceof ModuleTagParentError) return c.json({ error: err.code, detail: err.message }, 409);
  if (err instanceof NodeTrashError) {
    return c.json(err.code ? { error: err.code, detail: err.message } : { error: err.message }, err.status);
  }
  if (err instanceof NoteSizeError) return c.json({ error: err.code, detail: err.message }, err.status);
  if (err instanceof SpaceMoveError) return c.json({ error: err.code, detail: err.message }, err.status);
  if (err instanceof TagMembershipError) return c.json({ error: err.message }, err.status);
  // the spaces a join would leave out, for the screen to name (services/peerAdmission.ts)
  if (err instanceof PeerScopeRefused) return c.json({ error: err.code, detail: err.message, spaces: err.spaces }, err.status);
  if (err instanceof BoardCardNoteMissingError) return c.json({ error: err.code, detail: err.message, cards: err.cards }, err.status);
  if (err instanceof ConflictChanged) return c.json({ error: err.code, detail: err.message, versions: err.versions }, err.status);
  // CodedStatusErrors whose answer carries more (or other) than the message: before the general line.
  if (err instanceof ViewModuleTagError) return c.json({ error: err.code, detail: err.message, module: err.module }, err.status);
  if (err instanceof FieldNameClashError) return c.json({ error: err.code, detail: err.message, clashes: err.clashes }, err.status);
  if (err instanceof ModuleNotImportedError) return c.json({ error: err.code, module: err.module }, err.status);
  if (err instanceof InvalidFieldError) return c.json({ error: err.code, problems: err.problems }, err.status);
  if (err instanceof CodedStatusError) return c.json({ error: err.code, detail: err.message }, err.status);
  if (err instanceof StatusError) return c.json({ error: err.message }, err.status);
  if (err instanceof ModuleLibraryError) return c.json({ error: err.message }, err.status);
  // A patch whose base this server cannot give back: the writer sends the whole value (lib/data/patchedBody.ts).
  if (err instanceof ChromeStale) return c.json({ error: err.code, detail: err.message }, 409);
  if (err instanceof DerivedEdgeError) return c.json({ error: err.code, detail: err.message }, 409);
  if (err instanceof AttributeWriteError) {
    return c.json(err.detail === undefined ? { error: err.code } : { error: err.code, detail: err.detail }, err.status);
  }
  if (err instanceof TagMergeError) return c.json(err.body, err.status);
  if (err instanceof ReservedTagError) return c.json(err.body, err.status);
  if (err instanceof TagViewNameConflictError) return c.json({ error: "name_collision", detail: err.message }, 409);
  if (err instanceof TagCreateRefusal) return c.json({ error: err.code, detail: err.message }, 409);
  if (err instanceof TagNameShapeError) return c.json({ error: "tag_name_invalid", detail: err.message }, 400);
  if (err instanceof InviteError) return c.json({ error: err.code }, err.status);
  if (err instanceof BackupFileError) return c.json({ error: err.code, entry: err.entry, part: err.part ?? undefined }, err.status);
  if (err instanceof BackupUploadNotFound) return c.json({ error: "upload_not_found" }, 404);
  if (err instanceof BackupRestoreRefusal) return c.json({ error: err.code }, err.status);
  if (isTagNameConflict(err)) {
    return c.json({ error: "tag_name_conflict", detail: new TagNameConflictError().message }, 409);
  }
  if (err instanceof z.ZodError) {
    return c.json({ error: "bad_request", detail: err.issues }, 400);
  }
  // c.req.json() on a malformed body throws SyntaxError.
  if (err instanceof SyntaxError) {
    return c.json({ error: "bad_request", detail: "malformed JSON body" }, 400);
  }
  // What was sent can never be stored: a 500 would be sent again for ever and hold up every write behind it.
  if (isUnstorableText(err)) {
    log.warn("unstorable", "refused: the database cannot hold this text", { method: c.req.method, route: c.req.routePath });
    return c.json({ error: "unstorable_text" }, 400);
  }
  // A write that leaves a note's anchor rows and its anchors unit apart, or writes an anchor with another body's hash (migration 215, SQLSTATE OD215): a fault of the
  // writer, so it stays a failure; one line names the note (the error's DETAIL) and the route, so it can be found (review of PR #1853, round 5, point 2).
  const pg = err as { code?: unknown; hint?: unknown; detail?: unknown };
  if (pg.code === "OD215") log.error("anchors", String(pg.hint ?? "anchors"), { note: String(pg.detail ?? ""), route: `${c.req.method} ${c.req.routePath}` });
  // A request whose identity vanished while it ran (removed, token revoked, session ended) is answered like one that never had it, whatever
  // step tripped over the missing identity (spine/currentActor.ts actorGoneDuring). Not logged as unhandled: the database's actor check names
  // the actor's id in its message.
  if (await actorGoneDuring(c.get("actor") as ActorCtx | null | undefined, err)) return apiOnError(new ActorGoneError(), c);
  log.error("unhandled", "unhandled route error", { err });
  return c.json({ error: "internal" }, 500);
}

/** The agent-tool surface (routes/mcp.ts). Its clients read a machine code in
 *  `error` — the authority reason (`tag_not_allowed`), the scope code
 *  (`tool_not_allowed`), `invalid_args` — where the app's routes answer with
 *  the message the frontend translates. Everything else is apiOnError's. */
export function toolOnError(err: Error, c: Context): Response | Promise<Response> {
  if (err instanceof ScopeError) return c.json({ error: err.code, detail: err.message }, 403);
  if (err instanceof AuthorityError) return c.json({ error: err.reason, detail: err.message }, 403);
  if (err instanceof z.ZodError) return c.json({ error: "invalid_args", detail: err.issues }, 400);
  return apiOnError(err, c);
}

/** A 401 of the MCP endpoint names the way to sign in (RFC 9728 §5.1), so a program that can sign in starts to. Every
 *  401 there carries it, so a credential that stopped working answers exactly like one that never existed. */
export function offerSignIn(c: Context): void {
  const base = c.req.path === "/api/mcp/protocol" ? signInAddress() : null;
  if (base) c.header("WWW-Authenticate", `Bearer resource_metadata="${resourceMetadataUrl(base)}"`);
}

/** One line for the owner when a request that signed in is refused 401 because its actor, token or temporary session is gone since it
 *  signed in (spine/currentActor.ts actorGoneDuring: a re-read found nothing, or a step failed and the identity no longer resolves) — a
 *  removed agent's token still calling tools, a write that waited on the event lock behind the removal: which token
 *  (a signed-in person or temporary session has none: the line then says only the route), which route (for an agent, `/api/mcp/tools/<tool>` names the tool) and the 401. Never the token itself, the actor's id (the
 *  token id ties it to the actor's TOKEN_CREATED record), arguments, the body or the query string. A request that never signed in is
 *  not logged here: app.ts answers it 401 before any route runs. */
function logActorGone(c: Context): void {
  const actor = c.get("actor") as ActorCtx | null | undefined;
  if (!actor) return;
  log.warn("auth", "refused: the actor or its credential is gone since this request signed in", {
    ...(actor.tokenScope ? { token_id: actor.tokenScope.tokenId } : {}),
    method: c.req.method, path: linePath(c.req.path), status: 401,
  });
}
