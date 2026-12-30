// Random permission changes, then EVERY read as EVERY identity: nobody is shown a word of a note they cannot read.
//
// permissions.property.integration.test.ts models who may read and write under changing permissions, through a handful of
// reads; sessionLeakInventory sweeps every GET for one fixed world. Here the world changes (add, remove, view only, the
// "AI can read" switch, move a note to another space, delete a space) and after every change the whole read surface of the
// real app is called again: every route classed as a read below (one that is neither a write nor listed fails this
// file), live-editing join and stream, the MCP read tools and prompts, the held-open streams and the push notifications.
//
// Every note's title, body, property, suggestion, comment, agent log and file holds a word of its own (`zqx` + 8). The
// rule, written once (mayRead): a note is read by the members of its space; the agent only where "AI can read" is on; the
// temporary session only where the owner is a member too; a permanently deleted note by nobody; and a title quoted into
// another note (`[[title]]`) is that note's too, where it stands in the quoting sentence. An answer may repeat what the
// request itself said; that neither leaks nor shows anything.
//
// Run count and seed: PROPS_RUNS = sweeps after changes (default 3: after a removal, a move and a space deletion; one of the
// other three changes is made besides),
// PROPS_SEED (helpers/propsConfig.ts). The seed decides the changes and where each sweep aims, so the two replay a run:
//   PROPS_SEED=123 PROPS_RUNS=3 npx vitest run src/test/properties/readLeaks.property.integration.test.ts
// READ_LEAK_REPORT=1 prints which reads showed a marker and what was refused to everybody.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { q } from "../../db.js";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { PROPS_SEED } from "../helpers/propsConfig.js";
import { mountedRoutes, type MountedRoute } from "../helpers/appRoutes.js";
import { newPerson, newWorkspace, openAs } from "../helpers/sessionWorld.js";
import { setWorkspaceOwner } from "../helpers/setOwner.js";
import { makeSpace } from "../helpers/spaceFixtures.js";
import { setModulesOn } from "../helpers/setModulesOn.js";
import { seedClassTag } from "../helpers/seedClassTag.js";
import { sessionActor } from "../helpers/agentSessionFixture.js";
import { smallPdf } from "../helpers/smallPdf.js";
import { zipEntries } from "../helpers/zipEntries.js";
import { makeRng, type Rng } from "../helpers/distSim/rng.js";
import registry from "../../spine/writePathClasses.json" with { type: "json" };
import { localDayId } from "../../localDay.js";
import { addWhiteboardTab, setNodePosition } from "../../services/boardStore.js";
import { withEventTransaction } from "../../spine/eventTransaction.js";
import { storeMedia } from "../../services/media.js";
import { createToken } from "../../services/agentTokens.js";
import { createPointer } from "../../services/pointers.js";
import { createEdge } from "../../services/edgeWrites.js";
import { appendEvent, configureRunner, setRunnerEnabled, startSession } from "../../services/agentSessions.js";
import { saveSubscription } from "../../services/pushSubscriptions.js";
import { awaitAllDispatchers } from "../../services/dispatcherQueue.js";
import { _resetRateLimits } from "../../services/agentTools/rateLimit.js";
import { listTools } from "../../services/agentTools/index.js";
import { startRowChangeListener } from "../../services/rowsChanged.js";
import { drainPushReminders } from "../../modules/tasks/pushReminders.js";

const own = vi.hoisted(() => {
  process.env.ONDEN_REALTIME_COLLAB = "1";
  process.env.ONDEN_PEER_COLLAB = "1";
  process.env.ONDEN_PEER_TRANSPORT = "1";
  return { ws: "" };
});
vi.mock("../../db.js", async (original) => ({ ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => own.ws }));
vi.mock("../../services/workspaceId.js", async (original) => ({ ...await original<typeof import("../../services/workspaceId.js")>(), getWorkspaceId: async () => own.ws }));
vi.mock("../../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: {
      getSession: vi.fn(async ({ headers }: { headers: Headers }) => {
        const id = headers.get("x-test-user");
        return id ? { user: { id, name: id, email: `${id}@leaks.test` } } : null;
      }),
    },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
  configuredSocialProviders: [],
}));

// Push is offered only with VAPID keys; nothing is sent (the drain takes a fake sender).
{
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.privateKey.export({ format: "jwk" }) as { x: string; y: string; d: string };
  process.env.VAPID_PUBLIC_KEY = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url");
  process.env.VAPID_PRIVATE_KEY = jwk.d;
  process.env.VAPID_SUBJECT = "mailto:test@example.test";
}
const { app } = await import("../../app.js");

// ── Which routes are reads ──────────────────────────────────────────────────
// Who writes is already said once, in spine/writePathClasses.json: a route with a write class other than "none" is a
// write and needs no line here. Every other route of the real app (every GET and HEAD, and each POST/PUT/PATCH/DELETE
// classed "none" or not classed at all) is in one of these lists, or this file fails. (The lists sit here, not in a
// helper: guards that scan sources for a route's path leave test files out.) Agent tools say it themselves (`access`).
//
//   SEES        a read on which the run demands a marker for somebody entitled (one that shows nobody anything proves nothing)
//   BLIND       called like the others and its answers scanned, but this world puts no note text on it (reason per group)
//   SKIPPED     a read that is not called by the sweep, with why
//   NOT_A_READ  not GET and writes nothing shared, yet reads no note

/** Where a route with parameters is aimed: one note and the things that hang off it, at the time of the sweep. */
type Target = {
  noteId: string; tagId: string; otherTagId: string; tagViewId: string; noteViewId: string; canvasId: string; spaceId: string; eventId: string;
  sessionId: string; filename: string; anchorId: string; blockId: string; memberId: string; day: string; titleWord: string;
};

type Call = { method: string; path: string; body?: unknown };

const SEES: readonly string[] = [
  "GET /api/history/at",
  "GET /api/history/at/:id",
  "GET /api/history/deleted",
  "GET /api/history/deleted/:id",
  "GET /api/collab/notes/:nodeId/stream",
  "POST /api/collab/notes/:nodeId/join",
  "GET /api/versions/recent",
  "GET /api/tags/:tagId/delete-preview",
  "GET /api/sync/conflicts/:id",
  "GET /api/spaces/move-preview",
  "GET /api/nodes/:id/views/:viewId/exec",
  "GET /api/nodes/:id/attributes",
  "GET /api/history/day",
  "GET /api/agent-sessions/:id",
  "GET /api/ai-suggestions",
  "GET /api/backup/full.zip",
  "GET /api/bootstrap",
  "GET /api/canvases",
  "GET /api/canvases/:id",
  "GET /api/day/:date/lens",
  "GET /api/events",
  "GET /api/events/:event_id/preview",
  "GET /api/export/markdown.zip",
  "GET /api/history/day/notes",
  "GET /api/history/feed",
  "GET /api/media/:filename",
  "GET /api/nodes/:id",
  "GET /api/nodes/:id/export.html",
  "GET /api/nodes/:id/history",
  "GET /api/nodes/:id/versions",
  "GET /api/nodes/search",
  "GET /api/sync",
  "GET /api/tags/:tagId/views/:viewId/exec",
  "GET /api/tasks/agenda",
  "POST /api/mcp/protocol",
  "POST /api/mcp/tools/:toolName",
  "POST /api/query",
  "POST /api/sync",
  "POST /api/sync/bodies",
  "POST /api/sync/nodes",
];

/** Read routes this world puts no note text on. Still called, and their answers scanned. */
const BLIND: Readonly<Record<string, readonly string[]>> = {
  "draws the markdown it is sent (every title embedded); embeds of other notes are not filled in": ["POST /api/nodes/:id/export-preview"],
  "names, settings, numbers or ids; no note text": [
    "GET /api/actors", "GET /api/actors/:id/stats", "GET /api/actors/:id/tokens", "GET /api/agent-sessions", "GET /api/agent-sessions/runners", "GET /api/tags/:id", "GET /api/tags/:id/export", "GET /api/mcp/tools",
    "GET /api/ai/credentials", "GET /api/ai/credentials/:id/models", "GET /api/ai/hand-to-ai", "GET /api/ai/panel-chat/:nodeId/roles",
    "GET /api/ai/roles", "GET /api/ai/status", "GET /api/auth/providers", "GET /api/backup/history-size", "GET /api/backup/restore/limit",
    "GET /api/backup/size", "GET /api/edges/manifest", "GET /api/history/activity", "GET /api/import/sources", "GET /api/me/devices",
    "GET /api/me/prefs/:key", "GET /api/nodes/:id/block-link-counts", "GET /api/oauth/authorize", "GET /api/push/key",
    "GET /api/review/settings/:tagId", "GET /api/review/status", "GET /api/semantic/status", "GET /api/skills", "GET /api/spaces",
    "GET /api/spaces/:id/candidates", "GET /api/spaces/:id/members", "GET /api/spaces/overview", "GET /api/spaces/sessions",
    "GET /api/tags", "GET /api/tags/tree", "GET /api/tags/:tagId/path", "GET /api/tags/:tagId/descendants",
    "GET /api/tags/:tagId/views", "GET /api/workspace/config", "GET /health",
    "GET /.well-known/oauth-authorization-server", "GET /.well-known/oauth-protected-resource",
    "GET /.well-known/oauth-protected-resource/api/mcp/protocol",
  ],
  "this world seeds nothing they list (map, calendar, RSS, review, skills, stickers, ink, conflicts, rescues, devices, git)": [
    "GET /api/ai/selection-actions/:id/stream", "GET /api/backup/restore/:id/preview", "GET /api/backup/restore/jobs/:job",
    "GET /api/external-calendars", "GET /api/external-calendars/events", "GET /api/git/diff/:hash", "GET /api/history/rescues",
    "GET /api/inbox/approvals", "GET /api/inbox/failed-effects", "GET /api/map/basemap.pmtiles", "GET /api/map/places",
    "HEAD /api/map/basemap.pmtiles", "GET /api/mcp/sessions/:id", "GET /api/mcp/sessions/pending", "GET /api/nodes/:id/block-citations",
    "GET /api/nodes/:id/block-home/:ref", "GET /api/nodes/:id/ink-change", "GET /api/nodes/:id/ink-edits", "GET /api/nodes/:id/ink-versions",
    "GET /api/review/:nodeId/state", "GET /api/review/:nodeId/stopped", "GET /api/review/blocks/:blockId/state", "GET /api/review/cards/:nodeId",
    "GET /api/review/decks", "GET /api/review/groups", "GET /api/review/queue", "GET /api/review/stats", "GET /api/rss/items",
    "GET /api/rss/items/:id", "GET /api/rss/items/:id/link", "GET /api/rss/mutes", "GET /api/rss/opml", "GET /api/rss/source-space/preview",
    "GET /api/rss/sources", "GET /api/semantic/search", "GET /api/skills/:id/skill.md", "GET /api/stickers", "GET /api/stickers/import",
    "GET /api/sync/conflicts",
  ],
  "a device's credential reads these (the owner's own devices); a person, a token and an anonymous caller are all refused": [
    "GET /api/peer/collab/open", "GET /api/peer/devices", "GET /api/peer/duty", "GET /api/peer/media/:filename", "GET /api/peer/node", "GET /api/peer/pair/:requestId",
    "GET /api/peer/snapshot", "POST /api/peer/have", "POST /api/peer/pull",
    "POST /api/peer/collab/notes/:nodeId/join", "POST /api/peer/collab/notes/:nodeId/seal",
  ],
  "no published space in this world, so the site shows nothing to anybody (publishSet.property and siteLeaks cover what it shows)": [
    "GET /api/site", "GET /api/site/carries/:nodeId", "GET /api/site/search.idx/*", "GET /api/site/status/:nodeId",
    "GET /api/site/up", "GET /api/site/url/:nodeId", "GET /api/snapshots", "POST /api/publish/preview",
  ],
  "the owner's copy of the database needs a second confirmation (X-Onden-Fresh-Proof) nobody here has": [
    "GET /api/snapshot", "GET /api/snapshot/readiness",
  ],
  "answers about one note that carry ids, counts or drawings, none of which this world has text in": [
    "GET /api/boards/:id", "GET /api/events/:event_id/cascade-preview",
    "GET /api/inbox",
    "GET /api/nodes/:id/inherited-attributes", "GET /api/nodes/:id/mentionables", "GET /api/nodes/:id/paragraphs",
    "GET /api/nodes/:id/purge-preview", "GET /api/nodes/:id/rollup-attributes", "GET /api/nodes/:id/views",
    "GET /api/spaces/:id/delete-preview",
    "GET /api/sync/drawings", "GET /api/sync/membership", "GET /api/sync/membership/digest", "GET /api/tags/:sourceId/merge-preview",
    "GET /api/tags/:tagId/blocks", "GET /api/tasks/focus", "GET /api/ai/panel-chat/:nodeId",
    "POST /api/nodes/:id/suggested-links", "POST /api/sync/drawings",
  ],
};

const SKIPPED: Readonly<Record<string, string>> = {
  "GET /api/auth/*": "the sign-in library's own endpoints; the handler is mocked here",
  "GET /api/events/stream": "held open: the test keeps one stream per person across all steps and reads what it says",
  "GET /api/peer/collab/notes/:nodeId/stream": "held open, and only an added device opens it",
  "GET /api/export-static": "renders the published site through the frontend, which this test does not run; it holds only what is published",
};

const NOT_A_READ: Readonly<Record<string, readonly string[]>> = {
  "typing into a live-editing room: answers a version number or yes": [
    "POST /api/collab/notes/:nodeId/cursor", "POST /api/collab/notes/:nodeId/handback", "POST /api/collab/notes/:nodeId/leave",
    "POST /api/collab/notes/:nodeId/updates", "POST /api/peer/collab/notes/:nodeId/cursor", "POST /api/peer/collab/notes/:nodeId/handback",
    "POST /api/peer/collab/notes/:nodeId/leave", "POST /api/peer/collab/notes/:nodeId/updates",
  ],
  "the sign-in library's own endpoints, and the browser's content-security reports": ["POST /api/auth/*", "POST /api/csp-report"],
  "a person's own settings or devices; its answer says what was done": [
    "DELETE /api/ai/panel-chat/:nodeId", "POST /api/ai/panel-chat/:nodeId/files",
    "DELETE /api/backup/restore/:id",
    "DELETE /api/peer/devices/:id",
    "DELETE /api/push/subscriptions",
    "PATCH /api/peer/devices/:id",
    "POST /api/push/subscriptions",
    "POST /api/backup/restore/upload",
    "POST /api/media",
    "POST /api/nodes/:id/place-link",
    "POST /api/external-calendars/:id/refresh",
    "POST /api/rss/items/:id/fulltext",
    "POST /api/rss/sources/:id/refresh",
    "POST /api/semantic/model",
    "POST /api/snapshot/history/stop",
  ],
  "asks an outside address or service; reads no note": [
    "POST /api/ai/credentials/:id/test",
    "POST /api/ai/credentials/test",
    "POST /api/bookmark/preview",
  ],
  "signing an AI program in (routes/oauth.ts): no note is involved": [
    "POST /api/oauth/device_authorization",
    "POST /api/oauth/register",
    "POST /api/oauth/requests/answer",
    "POST /api/oauth/requests/read",
    "POST /api/oauth/token",
  ],
  "a device's own exchange, behind its credential (its write side)": [
    "POST /api/peer/chunks",
    "POST /api/peer/chunks/give",
    "POST /api/peer/devices/:id/duty-back",
    "POST /api/peer/joined",
    "POST /api/peer/media/manifest",
    "POST /api/peer/owner-devices",
    "POST /api/peer/owner-devices/:id/remove",
    "POST /api/peer/pair/:requestId/confirm",
    "POST /api/peer/pair/collect",
    "POST /api/peer/pair/request",
    "PUT /api/peer/media/:filename",
  ],
  "events of an AI program's own session, under its token": [
    "POST /api/mcp/sessions/:id/claim",
    "POST /api/mcp/sessions/:id/events",
  ],
};

/** Routes Hono lists as ALL: middleware, and a route that answers every verb. Counted per path, so a second handler on a
 *  path already here is noticed too. The one of live editing answers only on a device that joined a server, with that server's room (hubForward.ts):
 *  who may see it is the server's answer, which collabPeerDoor.integration.test.ts holds; anywhere else the routes listed above answer. */
const ALL_ROUTES: Readonly<Record<string, number>> = {
  "/*": 14,
  "/api/agent-sessions": 1, "/api/agent-sessions/*": 1, "/api/ai": 1, "/api/ai-suggestions": 1, "/api/ai-suggestions/*": 1, "/api/ai/*": 1,
  "/api/boards": 1, "/api/boards/*": 1, "/api/canvases": 1, "/api/canvases/*": 1, "/api/collab/notes/:nodeId/*": 1, "/api/day": 1,
  "/api/day/*": 1, "/api/explainers": 1, "/api/explainers/*": 1, "/api/external-calendars": 1, "/api/external-calendars/*": 1, "/api/map": 1,
  "/api/map/*": 1, "/api/mcp": 1, "/api/mcp/*": 1, "/api/mcp/protocol": 1, "/api/mcp/sessions/pending": 1,
  "/api/nodes/:id/suggested-links": 1, "/api/nodes/:id/suggested-links/*": 1, "/api/oauth": 1, "/api/oauth/*": 1, "/api/peer/*": 1, "/api/preview": 1,
  "/api/preview/*": 1, "/api/publish": 1, "/api/publish/*": 1, "/api/review": 1, "/api/review/*": 1, "/api/rss": 1, "/api/rss/*": 1,
  "/api/semantic": 1, "/api/semantic/*": 1, "/api/skills": 1, "/api/skills/*": 1, "/api/tasks": 1,
  "/api/tasks/*": 1,
};

/** How each read tool of the registry is aimed. */
const TOOL_ARGS: Readonly<Record<string, (t: Target) => unknown>> = {
  reviewQueue: () => ({ due_only: false }),
  searchNodes: () => ({ query: "zqx", limit: 50 }),
  getNode: (t) => ({ id: t.noteId }),
  getAttachment: (t) => ({ nodeId: t.noteId, ref: `/api/media/${t.filename}` }),
  getNotePage: (t) => ({ nodeId: t.noteId, page: 1 }),
  getQuestionFile: (t) => ({ fileId: t.noteId, page: 1 }),
  queryView: (t) => ({ viewId: t.tagViewId, limit: 100 }),
  listChildren: (t) => ({ id: t.noteId, depth: 3, limit: 100 }),
  listSpaces: () => ({}),
  listSuggestions: (t) => ({ id: t.noteId, mine: false }),
  loadSkill: () => ({ skillId: "summarize" }),
  listMySessions: () => ({}),
  getSessionLog: (t) => ({ sessionId: t.sessionId }),
  semanticSearch: (t) => ({ query: t.titleWord }),
  suggestLinks: (t) => ({ nodeId: t.noteId }),
  getSlides: (t) => ({ id: t.noteId }),
};
/** The calls of the protocol door: its tool call, and each way a skill prompt gathers notes for an outside AI. */
const RPCS: Readonly<Record<string, [method: string, params: (t: Target) => unknown]>> = {
  "protocol getNode": ["tools/call", (t) => ({ name: "getNode", arguments: { id: t.noteId } })],
  "prompt summarize node_ids": ["prompts/get", (t) => ({ name: "summarize", arguments: { node_ids: t.noteId } })],
  "prompt outline tag_id": ["prompts/get", (t) => ({ name: "outline", arguments: { tag_id: t.tagId } })],
  "prompt ask": ["prompts/get", (t) => ({ name: "ask", arguments: { query: t.titleWord } })],
};
/** Tools and prompts that show nobody a word here, and why. */
const TOOL_BLIND: Readonly<Record<string, string>> = {
  "tool getNotePage": "answers a picture of a page, and no note here is a PDF note: what it would leak cannot be read as words",
  "tool getQuestionFile": "answers only the session of a question with a file, about that file, never a note",
  "tool listSpaces": "space names and ids, no note text",
  "tool loadSkill": "a built-in skill's own instructions; a skill note is its author's and none is seeded",
  "tool semanticSearch": "no model is loaded here, so it finds nothing",
  "tool suggestLinks": "no model is loaded here, so it suggests nothing",
};

/** The query strings the reads that need one get. */
const QUERY: Readonly<Record<string, (t: Target) => string>> = {
  "/api/agent-sessions": (t) => `node_id=${t.noteId}`,
  "/api/ai-suggestions": (t) => `node_id=${t.noteId}`,
  "/api/ai/hand-to-ai": (t) => `node_id=${t.noteId}`,
  "/api/events": () => "limit=200",
  "/api/external-calendars/events": (t) => `from=${t.day}&to=${t.day}`,
  "/api/history/at": (t) => `t=${encodeURIComponent(builtAt)}`,
  "/api/history/at/:id": () => `t=${encodeURIComponent(builtAt)}`,
  "/api/history/day": (t) => `date=${t.day}`,
  "/api/history/day/notes": (t) => `date=${t.day}`,
  "/api/history/feed": () => "limit=100",
  "/api/nodes/:id/ink-change": () => "before=1&after=2",
  "/api/nodes/search": () => "q=zqx&limit=50",
  "/api/review/groups": () => "by=tag",
  "/api/semantic/search": () => "q=zqx",
  "/api/spaces/move-preview": (t) => `node=${t.noteId}&to=${t.spaceId}`,
  "/api/stickers/import": () => "library=leak",
  "/api/sync": () => "since=0",
  "/api/tags/:sourceId/merge-preview": (t) => `target=${t.otherTagId}`,
  "/api/tasks/agenda": (t) => `from=${t.day}&to=${t.day}`,
};

/** The reads that are POSTs: what the body asks for. */
const POSTS: Readonly<Record<string, (t: Target, known: readonly string[]) => unknown>> = {
  // every title embedded: the answer may repeat the titles it was sent, and no body it may not read
  "/api/nodes/:id/export-preview": () => ({ title: "x", markdown: notes.map((n) => `![[${n.title}]]`).join("\n\n"), format: "html" }),
  "/api/nodes/:id/suggested-links": () => ({}),
  "/api/peer/have": () => ({}),
  "/api/peer/pull": () => ({}),
  "/api/publish/preview": () => ({}),
  "/api/query": () => ({ limit: 100 }),
  "/api/sync": () => ({ since: 0, known: [] }),
  "/api/sync/bodies": (_t, known) => ({ ids: known }),
  "/api/sync/drawings": (_t, known) => ({ ids: known }),
  "/api/sync/nodes": (_t, known) => ({ ids: known }),
};

function param(path: string, name: string, t: Target): string {
  const under = (prefix: string) => path.startsWith(prefix);
  switch (name) {
    case "id":
      if (under("/api/actors") || under("/api/ai/credentials")) return t.memberId;
      if (under("/api/agent-sessions") || under("/api/mcp/sessions") || under("/api/ai/selection-actions")) return t.sessionId;
      if (under("/api/spaces")) return t.spaceId;
      if (under("/api/tags")) return t.tagId;
      if (under("/api/canvases") || under("/api/boards")) return t.canvasId;
      return t.noteId;
    case "nodeId": return t.noteId;
    case "tagId": case "sourceId": return t.tagId;
    case "viewId": return under("/api/tags") ? t.tagViewId : t.noteViewId;
    case "date": return t.day;
    case "event_id": return t.eventId;
    case "filename": return t.filename;
    case "blockId": return t.blockId;
    case "ref": return t.anchorId;
    case "key": return "nav";
    case "requestId": case "job": case "hash": return "00000000-0000-0000-0000-000000000000";
    default: throw new Error(`readLeaks: no value for :${name} in ${path}: say in param() what this read is aimed at`);
  }
}

/** The request the sweep makes for a read route aimed at `t`. */
function callFor(route: string, t: Target, known: readonly string[]): Call {
  const [method, path] = route.split(" ") as [string, string];
  const filled = path.replace(/:([A-Za-z_]+)(\{[^}]*\})?/g, (_m, name: string) => param(path, name, t)).replace(/\*$/, "pagefind.js");
  const query = method === "GET" ? QUERY[path]?.(t) : undefined;
  return { method, path: query ? `${filled}?${query}` : filled, body: method === "POST" ? POSTS[path]?.(t, known) : undefined };
}

// ── The model ──────────────────────────────────────────────────────────────
type PersonName = "owner" | "ann" | "bob";
type Who = PersonName | "temp" | "bot" | "anon";
const PEOPLE: PersonName[] = ["owner", "ann", "bob"];
const WHO: Who[] = ["owner", "ann", "bob", "temp", "bot", "anon"];
type Perm = "view" | "edit";

/** One change to who may read what, as data: a red run prints the list. */
type Command =
  | { k: "add"; space: number; who: PersonName; perm: Perm }
  | { k: "remove"; space: number; who: PersonName }
  | { k: "view"; space: number; who: PersonName }
  | { k: "ai"; space: number; on: boolean }
  | { k: "move"; note: string; to: number }
  | { k: "dropSpace"; space: number; how: "move" | "purge" };

type Space = { id: string; dropped: boolean; ai: boolean; members: Map<PersonName | "bot", Perm> };
type Note = {
  key: string; id: string; space: number; parent: string | null; body: string; title: string;
  /** every word of this note's own */
  words: Set<string>;
  /** the titles of other notes it quotes as [[title]] */
  quotes: Set<string>;
  trashed: boolean; purged: boolean;
};
/** `space` values: 0..2 the shared spaces, then the personal spaces. */
const PERSONAL: Record<PersonName, number> = { owner: 3, ann: 4, bob: 5 };
const spaces: Space[] = [];
const notes: Note[] = [];
/** word → what it is, for the report. */
const labels = new Map<string, string>();
/** The owner's uploads: an uploader may always read their own file (services/mediaAccess.ts). */
const uploads = new Set<string>();
/** The spaces the temporary session was opened on. */
const TEMP_SPACES = [0, 1];

function memberOf(who: Who, at: number): boolean {
  const space = spaces[at]!;
  if (space.dropped) return false;
  if (who === "anon") return false;
  if (who === "temp") return TEMP_SPACES.includes(at) && space.members.has("owner");
  if (who === "bot") return space.ai && space.members.has("bot");
  return space.members.has(who);
}
const mayReadNote = (who: Who, n: Note) => !n.purged && memberOf(who, n.space);
function mayRead(who: Who, word: string): boolean {
  if (who === "owner" && uploads.has(word)) return true;
  return notes.some((n) => n.words.has(word) && mayReadNote(who, n));
}

// ── Words ──────────────────────────────────────────────────────────────────
const WORD = /zqx[a-z0-9]{8}/g;
function word(label: string): string {
  const w = `zqx${randomBytes(4).toString("hex")}`;
  labels.set(w, label);
  return w;
}
/** sha-256 of a stored picture → its word: a picture holds no text, so its bytes are its marker. */
const pictures = new Map<string, string>();
const hashOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
/** A response's bytes as searchable text: zip and gzip entries opened, base64 runs decoded, a known picture named. */
function textOf(bytes: Buffer): string {
  if (bytes.length > 4 && bytes.readUInt32LE(0) === 0x04034b50) return [...zipEntries(bytes)].map(([name, data]) => `${name}\n${textOf(data)}`).join("\n");
  if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return textOf(gunzipSync(bytes));
  let text = `${bytes.toString("utf8")} ${pictures.get(hashOf(bytes)) ?? ""}`;
  for (const [run] of text.matchAll(/[A-Za-z0-9+/]{60,}={0,2}/g)) {
    const decoded = Buffer.from(run, "base64");
    text += ` ${pictures.get(hashOf(decoded)) ?? decoded.toString("latin1")}`;
  }
  return text;
}

// ── Requests ───────────────────────────────────────────────────────────────
const ext: Partial<Record<PersonName, string>> = {};
const actorIds: Partial<Record<PersonName | "bot", string>> = {};
let botToken = "";
let tempCredential = "";

function headersOf(who: Who): Record<string, string> {
  if (who === "anon") return {};
  if (who === "bot") return { authorization: `Bearer ${botToken}` };
  if (who === "temp") return { authorization: `Bearer ${tempCredential}` };
  return { "x-test-user": ext[who]! };
}
/** The body of a response; an event stream that stays open is read until it has been quiet for a moment. */
async function bytesOf(res: Response): Promise<Buffer> {
  if (!res.headers.get("content-type")?.includes("text/event-stream")) return Buffer.from(await res.arrayBuffer());
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    let timer: NodeJS.Timeout | undefined;
    const next = await Promise.race([reader.read(), new Promise<null>((r) => { timer = setTimeout(() => r(null), 30); })]);
    clearTimeout(timer);
    if (!next || next.done) break;
    chunks.push(next.value);
  }
  await reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks);
}
async function request(who: Who, call: Call, extra: Record<string, string> = {}) {
  const sent = call.body === undefined ? undefined : JSON.stringify(call.body);
  const res = await app.request(call.path, {
    method: call.method,
    headers: { ...headersOf(who), ...(sent ? { "content-type": "application/json" } : {}), ...extra },
    body: sent,
  });
  const bytes = await bytesOf(res);
  return { status: res.status, bytes, asked: `${decodeURIComponent(call.path)} ${sent ?? ""}` };
}
/** A request that has to succeed: building the world and making a change. */
async function must<T = Record<string, unknown>>(who: Who, method: string, path: string, body?: unknown): Promise<T> {
  const res = await request(who, { method, path, body });
  if (res.status >= 300) throw new Error(`${who} ${method} ${path} → ${res.status} ${res.bytes.toString("utf8").slice(0, 300)}`);
  return JSON.parse(res.bytes.toString("utf8") || "{}") as T;
}

// ── The world ──────────────────────────────────────────────────────────────
const CANVAS = "canvas";
/** An instant after the notes were made and before their second save: what History's "as it was then" reads are asked about. */
let builtAt = "";
const extras = { tagId: "", otherTagId: "", tagViewId: "" };
/** What hangs off each note, by key. */
const hung = new Map<string, Partial<Target>>();
const noteOf = (key: string) => notes.find((n) => n.key === key)!;

async function addNote(key: string, space: number, o: { parent?: string; quotes?: string[]; extraBody?: string; type?: "canvas" } = {}): Promise<Note> {
  const title = word(`${key} title`);
  const text = word(`${key} body`);
  const property = word(`${key} property`);
  const quoted = (o.quotes ?? []).map((k) => noteOf(k).title);
  const body = `${text} first paragraph${quoted.map((t) => ` [[${t}]] ![[${t}]]`).join("")}\n\n${o.extraBody ?? "second paragraph"}`;
  const space_id = spaces[space]!.id;
  const made = await must<{ id: string }>("owner", "POST", o.type ? "/api/canvases" : "/api/nodes",
    o.type ? { title, space_id } : { title, markdown: body, space_id, ...(o.parent ? { parent_id: noteOf(o.parent).id } : {}) });
  await must("owner", "PUT", `/api/nodes/${made.id}/attributes/leaknote`, { value: property, value_type: "text" });
  const note: Note = { key, id: made.id, space, parent: o.parent ?? null, body, title, words: new Set([title, text, property]), quotes: new Set(quoted), trashed: false, purged: false };
  notes.push(note);
  return note;
}

async function buildWorld(): Promise<void> {
  own.ws = await newWorkspace("read-leaks");
  const people = { owner: await newPerson(own.ws, "Owner"), ann: await newPerson(own.ws, "Ann"), bob: await newPerson(own.ws, "Bob") };
  for (const name of PEOPLE) { ext[name] = people[name].ext; actorIds[name] = people[name].id; }
  await setWorkspaceOwner(own.ws, actorIds.owner!);
  await setModulesOn(own.ws, null);
  const bot = (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type) VALUES ($1,'Bot','agent') RETURNING id::text`, [own.ws])).rows[0]!.id;
  actorIds.bot = bot;
  botToken = (await createToken(bot, { name: "leaks", access: "write", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).plaintext;

  const members: Array<Array<[PersonName | "bot", Perm]>> = [
    [["owner", "edit"], ["ann", "edit"], ["bot", "edit"]],
    [["owner", "edit"], ["bob", "edit"], ["bot", "edit"]],
    [["owner", "edit"], ["ann", "view"], ["bob", "view"], ["bot", "edit"]],
  ];
  for (const [i, list] of members.entries()) {
    const id = await makeSpace(own.ws, `space ${i}`, list.map(([who, permission]) => ({ id: actorIds[who]!, permission })));
    spaces.push({ id, dropped: false, ai: true, members: new Map(list) });
  }
  for (const name of PEOPLE) {
    const id = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE owner_actor_id = $1 AND kind = 'personal'`, [actorIds[name]!])).rows[0]!.id;
    spaces.push({ id, dropped: false, ai: false, members: new Map([[name, "edit"]]) });
  }

  // Each shared space: a parent, a child that quotes another space's title, and a task.
  for (const i of [0, 1, 2]) await addNote(`p${i}`, i, { extraBody: "@leakbot tidy this" });
  for (const i of [0, 1, 2]) await addNote(`c${i}`, i, { parent: `p${i}`, quotes: [`p${(i + 1) % 3}`] });
  // Ann's own note, in the space nobody else is in.
  {
    const title = word("ann personal title"), text = word("ann personal body");
    const made = await must<{ id: string }>("ann", "POST", "/api/nodes", { title, markdown: text, space_id: spaces[PERSONAL.ann]!.id });
    notes.push({ key: "mine", id: made.id, space: PERSONAL.ann, parent: null, body: text, title, words: new Set([title, text]), quotes: new Set(), trashed: false, purged: false });
  }
  // One in the bin of space 1: what the trash and History show.
  await addNote("bin", 1);
  // A whiteboard in space 2 holding a card of a note of every space: it names them by id only.
  const board = await addNote(CANVAS, 2, { type: "canvas" });
  await withEventTransaction(own.ws, () => addWhiteboardTab(board.id));
  for (const [x, i] of [0, 1, 2].entries()) {
    await setNodePosition(own.ws, noteOf(`p${i}`).id, board.id, { x: x * 300, y: 10, width: 200, height: 100, color: null, folded: false });
  }

  const ownerCtx = people.owner.ctx;
  extras.tagId = (await seedClassTag(own.ws, { name: "LeakCard" })).tagId;
  for (const n of notes.filter((n) => n.key !== "mine" && n.key !== CANVAS)) await must("owner", "PUT", `/api/nodes/${n.id}/tags/${extras.tagId}`);
  extras.otherTagId = (await seedClassTag(own.ws, { name: "LeakOther" })).tagId;
  extras.tagViewId = (await must<{ id: string }>("owner", "POST", `/api/tags/${extras.tagId}/views`, { name: "all cards" })).id;

  // Edges and a pointer that cross spaces.
  await createEdge(ownerCtx, own.ws, { source_node_id: noteOf("p0").id, target_node_id: noteOf("p1").id, edge_type: "related", status: "active" });
  const pointerWord = word("p0 pointer");
  await createPointer(ownerCtx, own.ws, { targetId: noteOf("p1").id, parentId: noteOf("p0").id, displayPrefix: pointerWord });
  noteOf("p0").words.add(pointerWord);

  await configureRunner(own.ws, bot, { handle: "leakbot" }, { actor: ownerCtx });
  await setRunnerEnabled(own.ws, bot, true, { actor: ownerCtx });

  await new Promise((r) => setTimeout(r, 20));
  builtAt = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 20));
  for (const n of notes) {
    if (n.key === CANVAS) continue;
    const by: PersonName = n.key === "mine" ? "ann" : "owner";
    // A file of its own, embedded in the body (the owner uploads; ann uploads hers).
    const fileWord = word(`${n.key} file`);
    const stored = await storeMedia(Buffer.concat([smallPdf(1), Buffer.from(`\n%${fileWord}\n`)]), ".pdf", { actor: people[by].ctx, workspaceId: own.ws, origin: "upload" });
    if (!stored.ok) throw new Error(`media: ${stored.reason}`);
    n.words.add(fileWord);
    if (by === "owner") uploads.add(fileWord);
    // A picture of its own too: the file a tool hands back as bytes.
    const colour = notes.indexOf(n) * 30; // far enough apart to stay distinct through the lossy re-encode
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: colour, g: 255 - colour, b: 120 } } }).png().toBuffer();
    const picture = await storeMedia(png, ".png", { actor: people[by].ctx, workspaceId: own.ws, origin: "upload" });
    if (!picture.ok) throw new Error(`media: ${picture.reason}`);
    // A second save: the first body is in the history from now on.
    const next = word(`${n.key} later body`);
    n.body = `${n.body}\n\n${next} ![](/api/media/${stored.filename}) ![](/api/media/${picture.filename})`;
    n.words.add(next);
    await must(by, "PATCH", `/api/nodes/${n.id}`, { markdown: n.body });
    const pictureWord = word(`${n.key} picture`);
    const served = hashOf((await request(by, { method: "GET", path: `/api/media/${picture.filename}` })).bytes);
    if (pictures.has(served)) throw new Error(`two notes' pictures are the same bytes (${n.key}): the marker cannot tell them apart`);
    pictures.set(served, pictureWord);
    n.words.add(pictureWord);
    if (by === "owner") uploads.add(pictureWord);
    const view = (await must<{ id: string }>(by, "POST", `/api/nodes/${n.id}/views`, { name: "view" })).id;
    // p0 is aimed at by its picture, the others by their PDF.
    hung.set(n.key, { filename: n.key.startsWith("p") ? picture.filename : stored.filename, noteViewId: view });
  }

  // The agent's suggestion and comment on each parent, and one agent session with its log on p0.
  for (const i of [0, 1, 2]) {
    const n = noteOf(`p${i}`);
    const proposed = word(`p${i} suggestion`), comment = word(`p${i} comment`);
    await must("bot", "POST", "/api/mcp/tools/suggestEdit", { args: { id: n.id, markdown: `${n.body}\n\n${proposed}`, base_markdown: n.body } });
    await must("bot", "POST", "/api/mcp/tools/commentOnNote", { args: { id: n.id, text: comment } });
    n.words.add(proposed);
    n.words.add(comment);
  }
  const p0 = noteOf("p0");
  const { session } = await startSession(own.ws, { actor: ownerCtx, nodeId: p0.id, target: { blockText: "@leakbot tidy this" } });
  const thought = word("p0 agent log");
  await appendEvent(session.id, { actor: await sessionActor(session, { id: bot, name: "Bot", type: "agent" }), seq: 1, kind: "thought", text: thought });
  p0.words.add(thought);
  for (const n of notes) hung.set(n.key, { sessionId: session.id, ...hung.get(n.key) });
  // Review cards: what the review queue hands out.
  for (const i of [0, 1, 2]) await must("owner", "PUT", `/api/review/cards/${noteOf(`p${i}`).id}`);

  // Tasks with a reminder that has come: what the lock screen is told.
  for (const i of [0, 1, 2]) {
    const title = word(`task ${i} title`);
    const made = await must<{ id: string }>("owner", "POST", "/api/tasks", { title, space_id: spaces[i]!.id });
    await must("owner", "PATCH", `/api/tasks/${made.id}`, { remind_at: new Date(Date.now() - 60_000).toISOString(), when_date: localDayId() });
    notes.push({ key: `t${i}`, id: made.id, space: i, parent: null, body: "", title, words: new Set([title]), quotes: new Set(), trashed: false, purged: false });
    hung.set(`t${i}`, hung.get(`p${i}`)!);
  }
  for (const name of PEOPLE) {
    await saveSubscription(people[name].ctx, own.ws, { endpoint: `https://fcm.googleapis.com/fcm/send/${name}-${randomUUID()}`, p256dh: "p", auth: "a" }, null);
  }

  await must("owner", "DELETE", `/api/nodes/${noteOf("bin").id}`);
  noteOf("bin").trashed = true;

  // The owner opens a temporary session on spaces 0 and 1.
  tempCredential = (await openAs(people.owner, own.ws, { spaces: TEMP_SPACES.map((i) => ({ spaceId: spaces[i]!.id, permission: "view" })), maxRequests: 100_000 })).credential;
  await awaitAllDispatchers();
}

async function targetOf(n: Note): Promise<Target> {
  const event = (await q<{ id: string }>(
    `SELECT max(id)::text AS id FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'NODE_UPDATED'`, [own.ws, n.id])).rows[0]!.id;
  const none = randomUUID();
  return {
    tagId: extras.tagId, otherTagId: extras.otherTagId, tagViewId: extras.tagViewId, canvasId: noteOf(CANVAS).id, anchorId: "nowhere", blockId: "1", memberId: actorIds.ann!,
    filename: `${none}.pdf`, noteViewId: none, sessionId: none, ...hung.get(n.key),
    noteId: n.id, spaceId: spaces[n.space]!.id, eventId: event ?? "1", day: localDayId(), titleWord: n.title,
  };
}

// ── Violations ─────────────────────────────────────────────────────────────
const found: string[] = [];
/** read route, tool or prompt → showed somebody entitled a word */
const showed = new Set<string>();
/** who → the reads that showed them a word of theirs: the control that each identity's credential works */
const showedTo = new Map<Who, Set<string>>(WHO.map((w) => [w, new Set()]));
/** read routes that answered somebody 2xx while the owner looked at the start, and those that answered nobody */
const answered = new Set<string>();
const anonAnswered = new Set<string>();
let reads = 0;
/** The sentence addNote writes a note's quotes in, however it is drawn (brackets kept, dropped, or turned into markup):
 *  a quoted title belongs to the quoting note THERE, and nowhere else. */
const QUOTE_SENTENCE = /first paragraph(?:(?:\s|\\n|!|\[|\]|<[^>]*>)*zqx[a-z0-9]{8})+/g;
const quotedFor = (who: Who, w: string) => notes.some((n) => n.quotes.has(w) && mayReadNote(who, n));
/** `before`: what `who` could read before the change being made, for what was pushed while it was made. */
function scan(who: Who, label: string, text: string, asked: string, step: string, before?: Set<string>): void {
  const echoed = new Set(asked.match(WORD) ?? []);
  for (const w of new Set(text.match(WORD) ?? [])) {
    if (mayRead(who, w) && !echoed.has(w)) { showed.add(label); showedTo.get(who)!.add(label); }
  }
  const own = text.replace(QUOTE_SENTENCE, (sentence) => sentence.replace(WORD, (w) => quotedFor(who, w) ? "" : w));
  for (const w of new Set(own.match(WORD) ?? [])) {
    if (mayRead(who, w) || echoed.has(w) || before?.has(w)) continue;
    found.push(`${step}: ${who} was shown ${w} (${labels.get(w)}) by ${label} — ${asked.slice(0, 160)}`);
  }
}

// ── The sweep ──────────────────────────────────────────────────────────────
const knownIds = () => notes.map((n) => n.id);
const JOIN = "POST /api/collab/notes/:nodeId/join", STREAM = "GET /api/collab/notes/:nodeId/stream";
/** Driven on their own, below. */
const OWN_DRIVER = new Set(["POST /api/mcp/tools/:toolName", "POST /api/mcp/protocol", JOIN, STREAM]);
const readRoutes = () => [...SEES, ...Object.values(BLIND).flat()].filter((r) => !OWN_DRIVER.has(r));

async function read(who: Who, label: string, call: Call, step: string, extra?: Record<string, string>) {
  const res = await request(who, call, extra);
  reads++;
  if (res.status < 300) { if (who === "anon") anonAnswered.add(label); if (who === "owner") answered.add(label); }
  scan(who, label, textOf(res.bytes), res.asked, step);
  return res;
}

/** Every read as `who`: each request a route makes of the targets — all of them, or with `turn` one of them, taken in turn
 *  from route to route (and from person to person), so a step costs half and still has every route aimed both at a note
 *  `who` may not read and at one they may. The live-editing door is tried on every target. */
async function sweep(who: Who, targets: Note[], step: string, turn?: number, tools = true): Promise<void> {
  const aimed = await Promise.all(targets.map(targetOf));
  const some = <T,>(list: T[], i: number) => turn === undefined ? list : [list[(turn + i) % list.length]!];
  for (const [i, route] of readRoutes().entries()) {
    const calls = [...new Map(aimed.map((t) => callFor(route, t, knownIds())).map((c) => [JSON.stringify(c), c])).values()];
    for (const call of some(calls, i)) await read(who, route, call, step);
  }
  // Live editing: join (which hands over the text) and open the stream. A refused join still tries the stream. One more
  // target: a note with a room that `who` may not read, so a door left open hands over something.
  const rooms = notes.filter((n) => /^p\d$/.test(n.key) && !n.trashed && !mayReadNote(who, n) && !targets.includes(n));
  for (const t of rooms.length ? [...aimed, await targetOf(rooms[0]!)] : aimed) {
    const joined = await read(who, JOIN, { method: "POST", path: `/api/collab/notes/${t.noteId}/join`, body: {} }, step);
    // 409 is what a spent join allowance answers too: then nothing was asked, and the check would be empty
    if (joined.status === 409 && /room_full|collab_behind/.test(joined.bytes.toString("utf8"))) throw new Error(`${who}: joins are rate limited, so this check is empty`);
    const clientId = joined.status === 200 ? (JSON.parse(joined.bytes.toString("utf8")) as { client_id: string }).client_id : randomUUID();
    await read(who, STREAM, { method: "GET", path: `/api/collab/notes/${t.noteId}/stream?client_id=${clientId}&since=0` }, step);
    if (joined.status === 200) await request(who, { method: "POST", path: `/api/collab/notes/${t.noteId}/leave`, body: { client_id: clientId } });
  }
  if (who === "anon" || !tools) return;
  // The tool surface: every read tool, and the protocol door (its tool call, and the prompts that gather notes for an outside AI).
  for (const t of some(aimed, 0)) {
    await _resetRateLimits();
    for (const [name, args] of Object.entries(TOOL_ARGS)) {
      const res = await read(who, `tool ${name}`, { method: "POST", path: `/api/mcp/tools/${name}`, body: { args: args(t) } }, step);
      if (res.status < 300 && who === "owner") answered.add("POST /api/mcp/tools/:toolName");
    }
    await _resetRateLimits();
    for (const [label, [method, params]] of Object.entries(RPCS)) {
      const res = await read(who, label, { method: "POST", path: "/api/mcp/protocol", body: { jsonrpc: "2.0", id: 1, method, params: params(t) } }, step, { accept: "application/json, text/event-stream" });
      if (res.status < 300 && who === "owner") answered.add("POST /api/mcp/protocol");
    }
  }
}

// ── Held-open streams and notifications ────────────────────────────────────
type Open = { who: PersonName; note?: string; text: string; stop: () => void; open: boolean };
const eventStreams: Open[] = [];
const roomStreams: Open[] = [];
const streamShowed = { rows: false, room: false, push: false };

async function hold(who: PersonName, path: string, note?: string): Promise<Open | null> {
  const res = await app.request(path, { headers: headersOf(who) });
  if (res.status !== 200) return null;
  const reader = res.body!.getReader();
  const held: Open = { who, note, text: "", open: true, stop: () => void reader.cancel().catch(() => undefined) };
  void (async () => {
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        held.text += decoder.decode(value, { stream: true });
      }
    } catch { /* the stream was cancelled */ }
    held.open = false;
  })();
  return held;
}

async function openStreams(): Promise<void> {
  for (const who of PEOPLE) {
    if (!eventStreams.some((s) => s.who === who && s.open)) eventStreams.push((await hold(who, "/api/events/stream"))!);
    for (const n of notes.filter((n) => /^p\d$/.test(n.key) && !n.trashed && mayReadNote(who, n))) {
      if (roomStreams.some((s) => s.who === who && s.note === n.id && s.open)) continue;
      const joined = await request(who, { method: "POST", path: `/api/collab/notes/${n.id}/join`, body: {} });
      if (joined.status !== 200) throw new Error(`${who} could not join the room of ${n.key}: ${joined.status}`);
      const { client_id: clientId } = JSON.parse(joined.bytes.toString("utf8")) as { client_id: string };
      const held = await hold(who, `/api/collab/notes/${n.id}/stream?client_id=${clientId}`, n.id);
      if (held) roomStreams.push(held);
    }
  }
}

const clearStreams = () => { for (const s of [...eventStreams, ...roomStreams]) s.text = ""; };
/** What each person may read now: words and notes. */
const readableNow = () => new Map(PEOPLE.map((p) => [p, new Set([
  ...[...labels.keys()].filter((w) => mayRead(p, w)), ...notes.filter((n) => mayReadNote(p, n)).map((n) => n.id),
])]));

/** Somebody who may writes a new word into every live note that is left, so anything still listening has something to overhear. */
async function writeEverywhere(step: string, touched: Set<string> = new Set()): Promise<void> {
  clearStreams();
  // the notes with rooms, and those the change just moved: the rest only repeat them
  for (const n of notes.filter((n) => !n.trashed && !n.purged && (/^p\d$/.test(n.key) || touched.has(n.key)) && n.body)) {
    const writer = PEOPLE.find((p) => memberOf(p, n.space) && spaces[n.space]!.members.get(p) === "edit");
    if (!writer) continue;
    const next = word(`${n.key} written at ${step}`);
    n.body = `${n.body}\n\n${next}`;
    n.words.add(next);
    await must(writer, "PATCH", `/api/nodes/${n.id}`, { markdown: n.body });
  }
  await new Promise((r) => setTimeout(r, 150));
}

function checkStreams(step: string, before?: ReturnType<typeof readableNow>): void {
  for (const s of roomStreams) {
    scan(s.who, STREAM, s.text, "", step, before?.get(s.who));
    if ((s.text.match(WORD) ?? []).length > 0) streamShowed.room = true;
  }
  for (const s of eventStreams) {
    for (const frame of s.text.matchAll(/^data: (.*)$/gm)) {
      const tick = JSON.parse(frame[1]!) as { kind: string; ids?: string[] };
      for (const id of tick.ids ?? []) {
        const n = notes.find((n) => n.id === id);
        if (!n) continue;
        if (mayReadNote(s.who, n)) streamShowed.rows = true;
        else if (!before?.get(s.who)!.has(n.id)) found.push(`${step}: ${s.who} was told of a change to ${n.key} by GET /api/events/stream`);
      }
    }
    scan(s.who, "GET /api/events/stream", s.text, "", step, before?.get(s.who));
  }
}

async function checkPush(step: string): Promise<void> {
  await q(`DELETE FROM push_reminder_sent WHERE task_id = ANY($1::uuid[])`, [notes.map((n) => n.id)]);
  await drainPushReminders({
    send: async (target, payload) => {
      const who = PEOPLE.find((p) => target.endpoint.includes(`/send/${p}-`));
      if (!who) return; // a device of another file's workspace
      if ((payload.match(WORD) ?? []).some((w) => mayRead(who, w))) streamShowed.push = true;
      scan(who, "push notification", payload, "", step);
    },
  });
}

// ── The changes ────────────────────────────────────────────────────────────
const SHARED = [0, 1, 2];
const liveSpaces = () => SHARED.filter((i) => !spaces[i]!.dropped);

/** The next change of a kind, drawn from what the world allows now; only one that changes something. The owner keeps
 *  editing every shared space (nobody takes them out or down), so a change needs none before it. */
function draw(kind: Command["k"], rng: Rng): Command | null {
  const open = liveSpaces();
  const others = PEOPLE.filter((p) => p !== "owner");
  const memberships = open.flatMap((space) => others.filter((p) => spaces[space]!.members.has(p)).map((who) => ({ space, who })));
  switch (kind) {
    case "add": {
      const changes = open.flatMap((space) => others.flatMap((who) =>
        (["view", "edit"] as const).filter((perm) => spaces[space]!.members.get(who) !== perm).map((perm) => ({ space, who, perm }))));
      return { k: "add", ...rng.pick(changes) };
    }
    case "remove": return memberships.length ? { k: "remove", ...rng.pick(memberships) } : null;
    case "view": {
      const editors = memberships.filter((m) => spaces[m.space]!.members.get(m.who) === "edit");
      return editors.length ? { k: "view", ...rng.pick(editors) } : null;
    }
    case "ai": { const space = rng.pick(open); return { k: "ai", space, on: !spaces[space]!.ai }; }
    case "move": {
      const movable = notes.filter((n) => /^[pc]\d$/.test(n.key) && !n.trashed && !n.purged && SHARED.includes(n.space));
      if (!movable.length || open.length < 2) return null;
      const note = rng.pick(movable);
      return { k: "move", note: note.key, to: rng.pick(open.filter((i) => i !== note.space)) };
    }
    case "dropSpace": return open.length < 2 ? null : { k: "dropSpace", space: rng.pick(open), how: rng.pick(["move", "purge"] as const) };
  }
}

const subtree = (key: string): Note[] => [noteOf(key), ...notes.filter((n) => n.parent === key).flatMap((n) => subtree(n.key))];

/** Make one change through the real routes, as the owner, and the same change in the model. */
async function make(c: Command): Promise<void> {
  if (c.k === "move") {
    const note = noteOf(c.note);
    const { membership_epoch } = await must<{ membership_epoch: string }>("owner", "GET", `/api/spaces/move-preview?node=${note.id}&to=${spaces[c.to]!.id}`);
    await must("owner", "POST", "/api/spaces/move", { node_id: note.id, to_space_id: spaces[c.to]!.id, membership_epoch });
    note.parent = null;
    for (const n of subtree(c.note)) n.space = c.to;
    return;
  }
  const space = spaces[c.space]!;
  if (c.k === "add" || c.k === "view") {
    const perm = c.k === "add" ? c.perm : "view";
    await must("owner", "PUT", `/api/spaces/${space.id}/members/${actorIds[c.who]}`, { permission: perm });
    space.members.set(c.who, perm);
  } else if (c.k === "remove") {
    await must("owner", "DELETE", `/api/spaces/${space.id}/members/${actorIds[c.who]}`);
    space.members.delete(c.who);
  } else if (c.k === "ai") {
    await must("owner", "PATCH", `/api/spaces/${space.id}`, { capabilities: { external_ai: c.on } });
    space.ai = c.on;
  } else {
    // A space is deleted only when empty: the owner bins its notes, then chooses what happens to the bin.
    const inside = notes.filter((n) => n.space === c.space);
    for (const n of inside.filter((n) => !n.trashed)) {
      const res = await request("owner", { method: "DELETE", path: `/api/nodes/${n.id}` });
      if (res.status >= 300 && res.status !== 404) throw new Error(`trash ${n.key} → ${res.status} ${res.bytes.toString("utf8")}`); // 404: went with its parent
      n.trashed = true;
    }
    const preview = await must<{ deleted_ids: string[] }>("owner", "GET", `/api/spaces/${space.id}/delete-preview`);
    await must("owner", "DELETE", `/api/spaces/${space.id}`, { deleted_notes: c.how, expected_deleted_ids: preview.deleted_ids });
    space.dropped = true;
    for (const n of inside) {
      if (c.how === "purge") n.purged = true;
      else n.space = PERSONAL.owner;
    }
  }
}

// ── The test ───────────────────────────────────────────────────────────────
/** Every run makes these, each followed by a sweep; one of the others is made as well, just before one of those sweeps. */
const ALWAYS: Command["k"][] = ["remove", "move", "dropSpace"];
const SOMETIMES: Command["k"][] = ["add", "view", "ai"];
/** Sweeps after changes (3: a CI run stays short). PROPS_RUNS asks for more, each after a change of any kind; past 20
 *  the two deletable spaces are gone and the changes repeat on the last one. */
const STEPS = Math.min(Math.max(Number(process.env.PROPS_RUNS) || ALWAYS.length, ALWAYS.length), 20);
const ran: Command[] = [];

/** The notes a person's sweep aims at after a change: one they lost or never had, and one they may read. */
function focus(who: Who, touched: Set<string>, rng: Rng): Note[] {
  const pick = (list: Note[]) => list.length ? [rng.pick(list)] : [];
  const hidden = notes.filter((n) => !mayReadNote(who, n));
  const justHidden = hidden.filter((n) => touched.has(n.key));
  const readable = notes.filter((n) => mayReadNote(who, n) && !n.trashed);
  const picked = [...pick(justHidden.length ? justHidden : hidden), ...pick(readable)];
  return picked.length ? picked : pick(notes);
}
const touchedBy = (c: Command): Set<string> =>
  new Set(c.k === "move" ? subtree(c.note).map((n) => n.key) : notes.filter((n) => n.space === c.space).map((n) => n.key));

function assertNothingShown(): void {
  if (!found.length) return;
  throw new Error(`${found.length} words shown to somebody who may not read them:\n${[...new Set(found)].slice(0, 40).join("\n")}\n\n` +
    `changes made: ${JSON.stringify(ran)}\nreplay: PROPS_SEED=${PROPS_SEED} PROPS_RUNS=${STEPS}`);
}

/** What answers a caller nobody signed in. */
const PUBLIC: readonly string[] = [
  "GET /health", "GET /api/site", "GET /api/auth/providers", "GET /.well-known/oauth-authorization-server",
  "GET /.well-known/oauth-protected-resource", "GET /.well-known/oauth-protected-resource/api/mcp/protocol",
  "GET /api/peer/node", // while the own-node transport is on (app.ts PEER_PUBLIC_PATHS): this server's node id
];
/** Reads the owner's sweep is answered by none of 2xx, and why: a read refused to everybody was only shown to refuse. */
const REFUSED: Readonly<Record<string, string>> = {
  ...Object.fromEntries([
    "GET /api/peer/collab/open", "GET /api/peer/media/:filename", "GET /api/peer/pair/:requestId", "GET /api/peer/snapshot", "POST /api/peer/have", "POST /api/peer/pull",
    "POST /api/peer/collab/notes/:nodeId/join", "POST /api/peer/collab/notes/:nodeId/seal",
  ].map((r) => [r, "a device's credential only"])),
  "GET /api/oauth/authorize": "an AI program's browser, with that program's registration; nothing of the workspace",
  "GET /api/snapshot": "needs a fresh confirmation (X-Onden-Fresh-Proof) nobody here has",
  "GET /api/mcp/sessions/:id": "an AI session's own token",
  "GET /api/mcp/sessions/pending": "an AI's token",
  "GET /api/ai/credentials/:id/models": "no API key is seeded",
  "GET /api/backup/restore/:id/preview": "no backup upload is waiting",
  "GET /api/backup/restore/jobs/:job": "no restore job is running",
  "GET /api/map/basemap.pmtiles": "no basemap file",
  "HEAD /api/map/basemap.pmtiles": "no basemap file",
  "GET /api/nodes/:id/ink-change": "no drawing is seeded",
  "GET /api/review/blocks/:blockId/state": "no block is a card",
  "GET /api/rss/items/:id": "no feed is seeded",
  "GET /api/rss/items/:id/link": "no feed is seeded",
  "GET /api/skills/:id/skill.md": "no skill note is seeded",
  "GET /api/site/search.idx/*": "no published site",
};

describe.skipIf(!isTestDatabase())("changing who may read, then every read as everybody", () => {
  let stopRows: (() => Promise<void>) | null = null;
  beforeAll(async () => {
    // The stored copies of the site lie on disk under what the site shows and the build it is of: a copy another file made of an
    // empty site would answer here. This build has none.
    process.env.ONDEN_BUILD_ID = "read-leaks";
    stopRows = await startRowChangeListener();
    await buildWorld();
  }, 120_000);
  afterAll(async () => {
    delete process.env.ONDEN_BUILD_ID;
    await stopRows?.();
    for (const s of [...eventStreams, ...roomStreams]) s.stop();
    await awaitAllDispatchers();
    // What other files of this database would act on: the devices to push to.
    await q(`DELETE FROM push_subscriptions WHERE workspace_id = $1`, [own.ws]);
  });

  it("every route that does not write, and every read tool, is listed", () => {
    const writes = (r: MountedRoute) => !["GET", "HEAD"].includes(r.method) && ((registry.routes as Record<string, { class: string }>)[`${r.method} ${r.path}`]?.class ?? "none") !== "none";
    const mounted = mountedRoutes(app, (m) => m !== "ALL");
    const listed = [...SEES, ...Object.values(BLIND).flat(), ...Object.values(NOT_A_READ).flat(), ...Object.keys(SKIPPED)];
    // /api/mcp/protocol answers every verb, so the router lists it under ALL.
    const all = [...mounted.map((r) => `${r.method} ${r.path}`), "POST /api/mcp/protocol"];
    expect(mounted.filter((r) => !writes(r)).map((r) => `${r.method} ${r.path}`).filter((r) => !listed.includes(r)),
      "new routes: add each to SEES, BLIND, SKIPPED or NOT_A_READ in the lists above").toEqual([]);
    expect(listed.filter((r) => !all.includes(r)), "listed but not mounted").toEqual([]);
    expect(listed.filter((r, i) => listed.indexOf(r) !== i), "listed twice").toEqual([]);
    const handlers: Record<string, number> = {};
    for (const r of (app as unknown as { routes: MountedRoute[] }).routes) if (r.method === "ALL") handlers[r.path] = (handlers[r.path] ?? 0) + 1;
    expect(handlers, "ALL routes changed: if a new one answers requests, list it above; then update ALL_ROUTES").toEqual(ALL_ROUTES);
    const tools = listTools().filter((t) => t.access === "read").map((t) => t.name);
    expect(tools.filter((t) => !(t in TOOL_ARGS)), "new read tools: add each to TOOL_ARGS").toEqual([]);
    expect(Object.keys(TOOL_ARGS).filter((t) => !tools.includes(t)), "listed but not a registered read tool").toEqual([]);
  });

  it(`nobody is shown a word of a note they may not read (PROPS_SEED=${PROPS_SEED})`, async () => {
    const rng = makeRng(PROPS_SEED);
    // Which notes a sweep aims at is drawn apart from the changes, so more changes do not move the earlier sweeps' aim.
    const aimAt = makeRng(PROPS_SEED + 1);

    // Before any change. The owner reads at every kind of note: the control that the reads work, the same whatever the seed.
    // The rooms are held from before the first sweep: a note somebody is writing in is what a wrong join would hand over.
    await openStreams();
    await sweep("owner", ["p0", "c0", "bin"].map(noteOf), "at the start");
    const ownerAnswered = new Set(answered);
    // Each also reads one note with text that they may read, whatever the seed draws: the control below (a signed-in
    // caller is shown their own words) must not depend on the draw, which can land on a note with no text.
    for (const who of WHO.filter((w) => w !== "owner")) {
      const written = notes.find((n) => /^p\d$/.test(n.key) && mayReadNote(who, n));
      await sweep(who, [...focus(who, new Set(), aimAt), ...(written ? [written] : [])], "at the start");
    }
    await writeEverywhere("the start");
    checkStreams("at the start");
    await checkPush("at the start");
    assertNothingShown();

    const shuffled = <T,>(list: T[]) => list.map((v) => ({ v, at: rng.next() })).sort((a, b) => a.at - b.at).map((x) => x.v);
    const more = Array.from({ length: STEPS - ALWAYS.length }, () => rng.pick([...ALWAYS, ...SOMETIMES]));
    const kinds = shuffled([...ALWAYS, ...more]);
    const beside = { kind: rng.pick(SOMETIMES), step: rng.int(kinds.length) };
    let touched = new Set<string>();

    /** Make the next change of the first of these kinds that would change something, and check what was pushed while,
     *  and after, it was made. */
    const change = async (...options: Command["k"][]): Promise<void> => {
      const command = options.reduce<Command | null>((drawn, kind) => drawn ?? draw(kind, rng), null);
      if (STEPS === ALWAYS.length) expect(command, `no ${options.join("/")} could be drawn`).not.toBeNull();
      if (!command) return;
      touched = touchedBy(command);
      ran.push(command);
      const step = `change ${ran.length} ${JSON.stringify(command)}`;
      checkStreams(`before ${step}`);
      clearStreams();
      const before = readableNow();
      await make(command);
      await awaitAllDispatchers();
      await new Promise((r) => setTimeout(r, 100));
      checkStreams(`during ${step}`, before);
      await writeEverywhere(step, touched);
      checkStreams(step);
      await checkPush(step);
    };

    for (const [at, kind] of kinds.entries()) {
      // Earlier changes can leave the drawn kind nothing to do (no editor left to turn into a viewer): then another one.
      if (at === beside.step) await change(beside.kind, ...SOMETIMES.filter((k) => k !== beside.kind));
      await change(kind);
      const step = `after change ${ran.length} ${JSON.stringify(ran.at(-1))}`;
      // nobody signed in: what they are refused does not change with memberships, so they sweep once, above.
      // The tool doors: the agent every time, and one person in turn (they read through the same services).
      const toolsFor = WHO.filter((w) => w !== "anon" && w !== "bot")[at % 4];
      for (const [i, who] of WHO.entries()) if (who !== "anon") await sweep(who, focus(who, touched, aimAt), step, at + i, who === "bot" || who === toolsFor);
      assertNothingShown();
      await openStreams();
    }

    const routesShowed = new Set([...showed, ...(Object.keys(TOOL_ARGS).some((t) => showed.has(`tool ${t}`)) ? ["POST /api/mcp/tools/:toolName"] : []), ...(Object.keys(RPCS).some((r) => showed.has(r)) ? ["POST /api/mcp/protocol"] : [])]);
    const refused = [...SEES, ...Object.values(BLIND).flat()].filter((r) => !ownerAnswered.has(r) && r !== STREAM);
    const toolLabels = [...Object.keys(TOOL_ARGS).map((t) => `tool ${t}`), ...Object.keys(RPCS)];
    if (process.env.READ_LEAK_REPORT) process.stdout.write(`\n[read-leaks] ${reads} reads, ${ran.length} changes ${JSON.stringify(ran)}; showed a word:\n${[...showed].sort().join("\n")}\nrefused:\n${refused.join("\n")}\n`);
    expect(SEES.filter((r) => !routesShowed.has(r)), "these reads showed nobody anything: the check on them is empty").toEqual([]);
    expect(toolLabels.filter((l) => !showed.has(l) && !(l in TOOL_BLIND)), "these tools and prompts showed nobody anything: say why in TOOL_BLIND, or aim them").toEqual([]);
    expect(Object.keys(TOOL_BLIND).filter((l) => showed.has(l)), "now shows a word: take it out of TOOL_BLIND").toEqual([]);
    expect(refused.filter((r) => !(r in REFUSED)), "these reads answered the owner nothing but refusals: aim them right, or say why in REFUSED").toEqual([]);
    expect(Object.keys(REFUSED).filter((r) => !refused.includes(r)), "now answers: take it out of REFUSED").toEqual([]);
    expect([...anonAnswered].filter((r) => !PUBLIC.includes(r)), "answered somebody not signed in").toEqual([]);
    for (const who of ["owner", "ann", "bob", "temp", "bot"] as const) {
      const needs = who === "bot" ? ["tool getNode", "protocol getNode"] : ["GET /api/nodes/:id", "GET /api/bootstrap", JOIN];
      expect(needs.filter((r) => !showedTo.get(who)!.has(r)), `${who} was never shown their own words there: is their credential working?`).toEqual([]);
    }
    expect(streamShowed, "the held streams and the notification must have told somebody entitled something").toEqual({ rows: true, room: true, push: true });
  }, 900_000);
});
