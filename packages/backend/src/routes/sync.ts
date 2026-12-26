import { isUuid } from "@onden/markdown";
import { Hono } from "hono";
import { z } from "zod";
import { getWorkspaceId } from "../services/workspaceId.js";
import type { ActorCtx } from "../types.js";
import { parsePage } from "../services/paging.js";
import { StatusError } from "../statusError.js";
import { readJsonBody, uuidParam, parseBody } from "./params.js";
import { requireActor } from "../spine/mutate.js";
import { keepShownVersion, listNoteConflicts, readNoteConflict, resolveNoteConflict } from "../services/noteConflicts.js";
import { buildSyncDelta, MEMBERSHIP_PAGE_SIZE, MEMBERSHIP_PAGE_MAX, membershipPage, membershipDigest, parseBucketPrefixes, nodesFor, bodiesFor, drawingIndex, drawingsFor, isDrawingsHeld, SyncRequestTooLarge } from "../services/sync/index.js";

// The sync protocol's HTTP surface. Each handler parses its request, calls
// services/sync (which owns the read snapshot, the read set and every rule
// about what a response may carry) and returns the result as JSON.

const router = new Hono<{ Variables: { actor: ActorCtx | null } }>();

const tooLarge = (e: SyncRequestTooLarge) => ({ error: "too_many_ids", limit: e.limit });

/** `ids` of a by-id read: every entry a UUID (isUuid), or null.
 *  A looser pattern let 36 dashes through to the `::uuid[]` cast (a 500). */
function uuidList(raw: unknown): string[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string" && isUuid(x))) return null;
  return [...new Set(raw as string[])];
}
const badIds = { error: "bad_request", message: "ids must be UUIDs" };

/** The event cursor a client resumes from: a non-negative safe integer, as a JSON number or as decimal digits only
 *  (the query string, and a cursor a client kept as text). Absent is 0 (from the start). Anything else — `123abc`,
 *  `1.5`, `-1`, an empty string, a value past 2^53 — is a 400 `bad_request` (httpError maps the ZodError), never read
 *  as a prefix: a cursor that is silently some other number would skip or replay events. */
const sinceCursor = z.union([
  z.number().int().nonnegative().safe(),
  z.string().regex(/^\d+$/).transform(Number).pipe(z.number().safe()),
]).default(0);

// GET ?since= — the event delta with no held-id set (no membership diff).
router.get("/", async (c) => {
  const since = sinceCursor.parse(c.req.query("since"));
  return c.json(await buildSyncDelta(c.get("actor"), await getWorkspaceId(), { since, known: [] }));
});

// POST {since, known} — the same delta; `known` (the ids the client holds)
// adds the one-shot membership diff.
router.post("/", async (c) => {
  const body = (await readJsonBody(c, { optional: true }) ?? {}) as { since?: unknown; known?: unknown };
  const since = sinceCursor.parse(body.since);
  // LEGACY (Step C): the routine client no longer sends `known[]` — revocation +
  // grants now flow through GET /sync/membership + the epoch-gated client
  // reconcile (membership-and-permission-epoch.md). When omitted, `known` is []
  // and the diff is a no-op, so POST /sync is a pure event-delta pull. The
  // known[] diff is RETAINED as a capability (a caller MAY still pass it for a
  // one-shot full membership diff; exercised by syncRevocation.integration), but
  // it is no longer the live revocation path.
  const known = Array.isArray(body.known)
    ? body.known.filter((x): x is string => typeof x === "string")
    : [];
  return c.json(await buildSyncDelta(c.get("actor"), await getWorkspaceId(), { since, known }));
});

// GET /sync/membership — one page of the CURRENT readable-id stream (Step B).
router.get("/membership", async (c) => {
  const workspaceId = await getWorkspaceId();
  return c.json(await membershipPage(c.get("actor"), workspaceId, {
    cursor: c.req.query("cursor") ?? "",
    expectedEpoch: c.req.query("expected_epoch"),
    expectedEventCursor: c.req.query("expected_event_cursor"),
    // services/paging.ts: the one limit grammar (bad → 400); the page is a
    // keyset cursor over ids, not an offset.
    limit: parsePage({ limit: c.req.query("limit") }, { default: MEMBERSHIP_PAGE_SIZE, max: MEMBERSHIP_PAGE_MAX }).limit,
    // Only these id buckets (the digest's unequal ones); absent = every id.
    prefixes: parseBucketPrefixes(c.req.query("prefixes")),
  }));
});

// GET /sync/membership/digest — the readable set's digest, so a client whose
// set matches skips the pages (services/sync/membership.ts).
router.get("/membership/digest", async (c) => {
  const workspaceId = await getWorkspaceId();
  return c.json(await membershipDigest(c.get("actor"), workspaceId, {
    expectedEpoch: c.req.query("expected_epoch"),
    expectedEventCursor: c.req.query("expected_event_cursor"),
  }));
});

// POST /sync/bodies — note bodies for the offline copy.
router.post("/bodies", async (c) => {
  const workspaceId = await getWorkspaceId();
  const body = (await readJsonBody(c, { optional: true }) ?? {}) as { ids?: unknown };
  const ids = uuidList(body.ids);
  if (!ids) return c.json(badIds, 400);
  try {
    return c.json(await bodiesFor(c.get("actor"), workspaceId, ids));
  } catch (e) {
    if (e instanceof SyncRequestTooLarge) return c.json(tooLarge(e), 413);
    throw e;
  }
});

// GET /sync/drawings — which readable notes hold a drawing (ink_data,
// pdf_annotations) and its size; POST {ids} — their values, for the offline
// copy; {ids, have} sends a drawing the device already holds an older copy of
// as a patch (services/sync/drawings.ts).
router.get("/drawings", async (c) => c.json(await drawingIndex(c.get("actor"), await getWorkspaceId())));
router.post("/drawings", async (c) => {
  const workspaceId = await getWorkspaceId();
  const body = (await readJsonBody(c, { optional: true }) ?? {}) as { ids?: unknown; have?: unknown };
  const ids = uuidList(body.ids);
  if (!ids) return c.json(badIds, 400);
  // `have`: the copies the device holds, so a changed drawing comes as a patch.
  const have = body.have;
  if (have !== undefined && !isDrawingsHeld(have)) throw new StatusError(400, "invalid_have");
  try {
    return c.json(await drawingsFor(c.get("actor"), workspaceId, ids, have));
  } catch (e) {
    if (e instanceof SyncRequestTooLarge) return c.json(tooLarge(e), 413);
    throw e;
  }
});

// POST /sync/nodes — the full projection of ids the client found newly readable.
router.post("/nodes", async (c) => {
  const workspaceId = await getWorkspaceId();
  const body = (await readJsonBody(c, { optional: true }) ?? {}) as { ids?: unknown; expected_epoch?: unknown; expected_event_cursor?: unknown };
  // Not uuidList: its de-duplication would hide an oversized request (the 413 counts what was sent).
  const ids = body.ids === undefined ? [] : Array.isArray(body.ids) && body.ids.every((x) => typeof x === "string" && isUuid(x)) ? (body.ids as string[]) : null;
  if (!ids) return c.json(badIds, 400);
  try {
    return c.json(await nodesFor(c.get("actor"), workspaceId, ids, {
      expectedEpoch: body.expected_epoch, expectedEventCursor: body.expected_event_cursor,
    }));
  } catch (e) {
    if (e instanceof SyncRequestTooLarge) return c.json(tooLarge(e), 413);
    throw e;
  }
});

// The notes two devices changed without seeing each other (services/noteConflicts.ts): the list, and keeping the version this device shows.
router.get("/conflicts", async (c) => c.json({ notes: await listNoteConflicts(requireActor(c.get("actor")), await getWorkspaceId()) }));
router.post("/conflicts/:id/keep-shown", async (c) => {
  const { shown } = await parseBody(c, z.object({ shown: z.string().max(100).optional() }), { optional: true });
  return c.json(await keepShownVersion(requireActor(c.get("actor")), await getWorkspaceId(), uuidParam(c, "id"), shown));
});
router.get("/conflicts/:id", async (c) => c.json(await readNoteConflict(requireActor(c.get("actor")), await getWorkspaceId(), uuidParam(c, "id"))));
const resolveBody = z.object({ token: z.string().max(100), choice: z.union([z.literal("keep"), z.literal("both"), z.object({ use: z.string().max(100) })]) });
router.post("/conflicts/:id/resolve", async (c) => {
  const body = await parseBody(c, resolveBody);
  return c.json(await resolveNoteConflict(requireActor(c.get("actor")), await getWorkspaceId(), uuidParam(c, "id"), body));
});

export default router;
