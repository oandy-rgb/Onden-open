// One valid request per write route (crossWorkspaceWriteSweep.integration.test.ts).
//
// Key: "METHOD /path/:pattern", exactly as the router mounts it. Value: a function that, given workspace objects,
// returns the route's path params, query, headers and body — the smallest request that passes the route's own
// validation. Two object sets are passed so one table serves three passes:
//   own — fills the path params (what the caller addresses)
//   ref — fills the body/query fields that point at objects (what the body refers to)
// positive: own = ref = the caller's own objects (must succeed); cross-workspace: own = ref = A's;
// mixed: own = the caller's, ref = A's (a body that points out of the caller's workspace).
//
// Completeness is enforced by the test: a mounted write route without an entry fails it, and so does an entry
// that matches no mounted route.

import { signInAddress } from "../../services/aiSignIn.js";
import { createHash, randomUUID } from "node:crypto";
import { SWEEP_API_KEY, type SweepObjects } from "./sweepWriteWorld.js";
import { FOLLOWS } from "./engineTyping.js";

export type SweepRequest = {
  params?: Record<string, string>;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  json?: unknown;
  /** multipart / raw bytes, for the routes that do not take JSON */
  raw?: { bytes: Uint8Array; contentType: string };
};
/** One request, or several when one route is many operations (POST /api/mcp/tools/:toolName: one per tool). */
export type SweepContent = (own: SweepObjects, ref: SweepObjects) => SweepRequest | SweepRequest[];

const HASH = "a".repeat(64);
const form = (fields: Record<string, string>) => ({ bytes: Buffer.from(new URLSearchParams(fields).toString()), contentType: "application/x-www-form-urlencoded" });
/** A turn code of the own-node exchange (43 characters of base64url). */
const SWEEP_TURN = "t".repeat(43);
/** A world field that holds JSON, parsed; as it is when it is not JSON (fieldsUsed reads each request once with placeholders). */
const jsonOf = (text: string): unknown => { try { return JSON.parse(text); } catch { return text; } };

/** A 1x1 PNG as the `file` part of a multipart body (the form POST /api/media takes). */
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
function multipartPng(filename: string): { bytes: Uint8Array; contentType: string } {
  const boundary = "----sweepboundary";
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { bytes: Buffer.concat([head, PNG_1X1, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** A text file for a question (POST /api/ai/panel-chat/:nodeId/files), with an id of its own as the app gives it: an id
 *  already kept in another workspace is left as it is, and this request would write nothing. */
const questionFile = (): { bytes: Uint8Array; contentType: string } => ({
  bytes: Buffer.from(`------sweepboundary\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify({ id: randomUUID(), name: "sweep.txt", pages: ["sweep"] })}\r\n------sweepboundary--\r\n`),
  contentType: "multipart/form-data; boundary=----sweepboundary",
});

export const WRITE_CONTENT: Record<string, SweepContent> = {
  // Live editing (modules/collab, on in the sweep): the room is memory, the note is written by the room's own save (updateNode)
  "POST /api/collab/notes/:nodeId/join": (o) => ({ params: { nodeId: o.note }, json: { engines: FOLLOWS } }),
  "POST /api/collab/notes/:nodeId/updates": (o, r) => ({ params: { nodeId: o.note }, json: { client_id: r.collabEditor, version: 0, updates: jsonOf(r.collabTyping) } }),
  "POST /api/collab/notes/:nodeId/handback": (o, r) => ({ params: { nodeId: o.note }, json: { client_id: r.collabEditor, version: 0, updates: jsonOf(r.collabTyping) } }),
  "POST /api/collab/notes/:nodeId/cursor": (o, r) => ({ params: { nodeId: o.note }, json: { client_id: r.collabEditor, version: 0, anchor: 0, head: 1 } }),
  "POST /api/collab/notes/:nodeId/leave": (o, r) => ({ params: { nodeId: o.note }, json: { client_id: r.collabEditor } }),
  // ── nodes ────────────────────────────────────────────────────────────────
  "POST /api/nodes": (_o, r) => ({ json: { title: "Sweep new", markdown: "x", parent_id: r.note, tag_ids: [r.tag] } }),
  "PATCH /api/nodes/:id": (o, r) => ({ params: { id: o.note }, json: { title: "Sweep renamed", parent_id: r.otherNote } }),
  "DELETE /api/nodes/:id": (o) => ({ params: { id: o.child } }),
  "POST /api/nodes/:id/duplicate": (o) => ({ params: { id: o.note }, json: {} }),
  "POST /api/nodes/:id/undelete": (o) => ({ params: { id: o.trashed } }),
  "POST /api/nodes/:id/purge": (o, r) => ({ params: { id: o.trashed }, json: { expected_ids: [r.trashed] } }),
  "POST /api/nodes/:id/promote": (o) => ({ params: { id: o.child } }),
  "POST /api/nodes/:id/block-to-child": (o) => ({ params: { id: o.note }, json: { selection: { from: 0, to: o.canary.length + 4, text: `${o.canary}Body` } } }),
  "POST /api/nodes/:id/expand-child": (o, r) => ({ params: { id: o.note }, json: { child_id: r.child } }),
  "POST /api/nodes/:id/split": (o) => ({ params: { id: o.blockNote }, json: { by: { kind: "heading", level: 2 }, keep: "toc", body_hash: o.blockNoteHash, dry_run: true } }),
  "POST /api/nodes/:id/export-preview": (o) => ({ params: { id: o.note }, json: { title: "t", markdown: "m" } }),
  "POST /api/nodes/:id/views": (o) => ({ params: { id: o.note }, json: { name: "sweep view" } }),
  "PATCH /api/nodes/:id/views/:viewId": (o) => ({ params: { id: o.note, viewId: o.noteView }, json: { name: "renamed view" } }),
  "DELETE /api/nodes/:id/views/:viewId": (o) => ({ params: { id: o.note, viewId: o.noteView } }),
  "PUT /api/nodes/:id/attributes": (o) => ({ params: { id: o.note }, json: { attributes: { page_images: { value: "v", value_type: "text", is_inheritable: false, base_value: "" }, page_stickers: { value: "v", value_type: "text", is_inheritable: false, base_value: "" } } } }),
  "PUT /api/nodes/:id/attributes/:key": (o) => ({ params: { id: o.note, key: o.attrKey }, json: { value: "v", value_type: "text" } }),
  "DELETE /api/nodes/:id/attributes/:key": (o) => ({ params: { id: o.note, key: o.attrKey } }),
  "PUT /api/nodes/:id/position": (o) => ({ params: { id: o.note }, json: { surface: "graph", x: 1, y: 2 } }),
  "PUT /api/nodes/:id/tags/:tagId": (o, r) => ({ params: { id: o.otherNote, tagId: r.tag } }),
  "DELETE /api/nodes/:id/tags/:tagId": (o, r) => ({ params: { id: o.note, tagId: r.tag } }),
  "POST /api/nodes/:id/paragraphs/:blockId/reassign": (o, r) => ({ params: { id: o.blockNote, blockId: o.block }, json: { at: Number(r.blockAt), body_hash: r.blockNoteHash } }),

  // ── tags ─────────────────────────────────────────────────────────────────
  "POST /api/tags": (_o, r) => ({ json: { name: "sweeptagnew", parent_id: r.tag } }),
  "PATCH /api/tags/:id": (o) => ({ params: { id: o.tag }, json: { name: "sweeprenamed" } }),
  "PUT /api/tags/:id/extends": (o, r) => ({ params: { id: o.tag }, json: { extends: [r.moduleTag] } }),
  "PATCH /api/tags/:id/modules": (o) => ({ params: { id: o.tag }, json: { skills: true } }),
  "PATCH /api/tags/:id/schema": (o) => ({ params: { id: o.tag }, json: { fields: [] } }),
  "POST /api/tags/:sourceId/merge": (o, r) => ({ params: { sourceId: o.otherTag }, json: { target_id: r.tag } }),
  "POST /api/tags/:tagId/views": (o) => ({ params: { tagId: o.tag }, json: { name: "sweep view", layout: "list" } }),
  "PATCH /api/tags/:tagId/views/:viewId": (o) => ({ params: { tagId: o.tag, viewId: o.tagView }, json: { name: "renamed view" } }),
  "DELETE /api/tags/:tagId/views/:viewId": (o) => ({ params: { tagId: o.tag, viewId: o.tagView } }),
  "POST /api/tags/resolve-path": () => ({ json: { path: "sweep/path" } }),

  // ── links, pointers, whiteboards ─────────────────────────────────────────
  "POST /api/edges": (o, r) => ({ json: { source_node_id: o.note, target_node_id: r.otherNote, edge_type: "sweep_link" } }),
  "DELETE /api/edges/:id": (o) => ({ params: { id: o.edge } }),
  // A full link: read without any request (a share link would ask Google, and the test has no network).
  "POST /api/nodes/:id/place-link": (o) => ({ params: { id: o.note }, json: { text: "https://www.google.com/maps/@25.0478,121.5170,15z" } }),
  "POST /api/pointers": (o, r) => ({ json: { target_id: r.otherNote, parent_id: o.note } }),
  "POST /api/canvases": () => ({ json: { title: "Sweep canvas" } }),
  "PATCH /api/canvases/:id": (o) => ({ params: { id: o.canvas }, json: { title: "Sweep canvas renamed" } }),
  "DELETE /api/canvases/:id": (o) => ({ params: { id: o.canvas } }),
  "PATCH /api/boards/:id": (o, r) => ({ params: { id: o.canvas }, json: { cards: { upsert: [{ nodeId: r.note, x: 1, y: 1 }] } } }),

  // ── tasks ────────────────────────────────────────────────────────────────
  "POST /api/tasks": (_o, r) => ({ json: { title: "Sweep task", into: { note_id: r.note } } }),
  "PATCH /api/tasks/:id": (o) => ({ params: { id: o.task }, json: { status: "done" } }),
  "POST /api/tasks/:id/place": (o, r) => ({ params: { id: o.task }, json: { note_id: r.otherNote } }),
  "POST /api/tasks/:id/unplace": (o) => ({ params: { id: o.placedTask } }),
  "POST /api/nodes/:id/tasks": (o) => ({ params: { id: o.note }, json: { title: "Sweep hosted task" } }),
  "POST /api/tasks/focus": (_o, r) => ({ json: { task_id: r.task } }),

  // ── spaces ───────────────────────────────────────────────────────────────
  "POST /api/spaces": () => ({ json: { name: "Sweep space" } }),
  "PATCH /api/spaces/:id": (o) => ({ params: { id: o.space }, json: { name: "Sweep space renamed" } }),
  "DELETE /api/spaces/:id": (o) => ({ params: { id: o.space }, json: {} }),
  "PUT /api/spaces/:id/members/:actorId": (o, r) => ({ params: { id: o.space, actorId: r.member }, json: { permission: "view" } }),
  "DELETE /api/spaces/:id/members/:actorId": (o, r) => ({ params: { id: o.space, actorId: r.member } }),
  "POST /api/spaces/sessions": (o) => ({ headers: { "x-onden-fresh-proof": o.openSessionTicket }, json: { spaces: [{ space_id: o.space, permission: "view" }] } }),
  "DELETE /api/spaces/sessions/:id": (o) => ({ params: { id: o.temporarySession } }),
  "POST /api/spaces/move": (o, r) => ({ json: { node_id: r.otherNote, to_space_id: o.space, membership_epoch: r.epoch } }),
  // ── workspace, preferences, push, query, sync ────────────────────────────
  "PATCH /api/workspace": (_o, r) => ({ json: { home_node_id: r.note } }),
  "PATCH /api/workspace/time": () => ({ json: { day_start_hour: 3 } }),
  "PATCH /api/workspace/config": () => ({ json: { config: {} } }),
  "PATCH /api/workspace/modules": () => ({ json: { module: "review", imported: true } }),
  "PUT /api/me/prefs/:key": () => ({ params: { key: "nav" }, json: { value: { order: ["home"], phone: 0 } } }),
  "POST /api/push/subscriptions": () => ({ json: { endpoint: "https://push.example.test/sweep", p256dh: "k", auth: "a" } }),
  "DELETE /api/push/subscriptions": () => ({ json: { endpoint: "https://push.example.test/sweep" } }),
  "POST /api/query": (_o, r) => ({ json: { tags: [r.tag], limit: 5 } }),
  "POST /api/sync": (_o, r) => ({ json: { since: 0, known: [r.note] } }),
  // keeping the shown version of a note with nothing to choose answers {kept: 0}; another workspace's note is refused as any note
  "POST /api/sync/conflicts/:id/keep-shown": (o) => ({ params: { id: o.note }, json: {} }),
  "POST /api/sync/conflicts/:id/resolve": (o) => ({ params: { id: o.note }, json: { token: "0", choice: "keep" } }),
  "POST /api/sync/bodies": (_o, r) => ({ json: { ids: [r.note] } }),
  "POST /api/sync/drawings": (_o, r) => ({ json: { ids: [r.note] } }),
  "POST /api/sync/nodes": (_o, r) => ({ json: { ids: [r.note, r.child] } }),
  "POST /api/capture/inbox": () => ({}),

  // ── history, events, versions, pointers ──────────────────────────────────
  "POST /api/events/:event_id/restore": (o) => ({ params: { event_id: o.deleteEvent }, json: {} }),
  "POST /api/nodes/:id/versions/:versionId/restore": (o) => ({ params: { id: o.note, versionId: o.event }, json: {} }),
  "DELETE /api/pointers/:id": (o) => ({ params: { id: o.pointer } }),

  // ── tasks (focus), review ────────────────────────────────────
  "PATCH /api/tasks/focus/:id": (o) => ({ params: { id: o.focus }, json: { note: "sweep" } }),
  // ── stickers (a person's own) ────────────────────────────────
  // with a picture of `ref`'s: a picture the caller cannot read is refused (404), so the cross passes are refused by what the request names
  "POST /api/stickers": (_o, r) => ({ json: { id: randomUUID(), name: "sweep", content: { box: { w: 1, h: 1 }, ink: { strokes: [], shapes: [] }, texts: [],
    images: [{ x: 0, y: 0, w: 1, h: 1, src: `/api/media/${r.media}`, alt: "" }] } } }),
  // `id` names the import in History and may not be another person's sticker: that is what the cross passes are refused by
  "POST /api/stickers/import": (_o, r) => ({ json: { id: r.sticker, library: "sweep", file: "sweep.excalidrawlib", licence: "unknown",
    items: [{ key: "a", content: { box: { w: 1, h: 1 }, ink: { strokes: [{ id: "s", points: [[0, 0], [1, 1]], color: "#000000", size: 1, toolId: "pen" }], shapes: [] }, texts: [] } }] } }),
  "PATCH /api/stickers/:id": (o) => ({ params: { id: o.sticker }, json: { name: "sweep renamed" } }),
  "POST /api/stickers/:id/delete": (o) => ({ params: { id: o.sticker } }),
  "POST /api/stickers/:id/put-back": (o) => ({ params: { id: o.trashedSticker } }),
  "DELETE /api/stickers/:id": (o) => ({ params: { id: o.trashedSticker } }),
  "POST /api/tasks/focus/:id/end": (o) => ({ params: { id: o.focus }, json: {} }),
  "POST /api/review/:nodeId/grade": (o) => ({ params: { nodeId: o.reviewNote }, json: { rating: 3 } }),
  "POST /api/review/:nodeId/undo-grade": (o) => ({ params: { nodeId: o.reviewNote }, json: {} }),
  "PUT /api/review/cards/:nodeId": (o) => ({ params: { nodeId: o.note } }),
  "DELETE /api/review/cards/:nodeId": (o) => ({ params: { nodeId: o.note } }),
  "POST /api/review/:nodeId/tomorrow": (o) => ({ params: { nodeId: o.reviewNote }, json: {} }),
  "POST /api/review/:nodeId/suspend": (o) => ({ params: { nodeId: o.reviewNote }, json: {} }),
  "POST /api/review/:nodeId/resume": (o) => ({ params: { nodeId: o.reviewNote }, json: {} }),
  "PUT /api/review/settings/:tagId": (o) => ({ params: { tagId: o.tag }, json: { maximum_interval_days: 5 } }),
  "PATCH /api/review/settings/:tagId": (o) => ({ params: { tagId: o.tag }, json: { maximum_interval_days: 6 } }),
  "DELETE /api/review/settings/:tagId": (o) => ({ params: { tagId: o.tag } }),

  // ── RSS (reads of the local database only; the routes that fetch a feed are in NO_POSITIVE) ──
  "POST /api/rss/items/:id/seen": (o) => ({ params: { id: o.article }, json: {} }),
  "POST /api/rss/items/:id/save": (o) => ({ params: { id: o.article }, json: {} }),
  "POST /api/rss/sources/:id/unsubscribe": (o) => ({ params: { id: o.feed }, json: {} }),
  "PATCH /api/rss/sources/:id": (o) => ({ params: { id: o.feed }, json: { always_fulltext: true } }),

  // ── agent tools ──────────────────────────────────────────────────────────
  "POST /api/mcp/tools/:toolName": (o, r) => [
    { params: { toolName: "updateNode" }, json: { id: o.note, title: "Sweep tool rename" } },
    { params: { toolName: "createNode" }, json: { title: "Sweep tool note", parent_id: r.note, tag_ids: [r.tag] } },
    { params: { toolName: "applyTag" }, json: { nodeId: o.otherNote, tagId: r.tag } },
    { params: { toolName: "removeTag" }, json: { nodeId: o.note, tagId: r.tag } },
    { params: { toolName: "commentOnNote" }, json: { id: r.note, text: "sweep comment" } },
    { params: { toolName: "setSlideLayout" }, json: { id: o.note, theme: "dark" } },
  ],
  // ── people and tokens ────────────────────────────────────────────────────
  "POST /api/actors": () => ({ json: { name: "Sweep agent", type: "agent" } }),
  "PATCH /api/actors/:id": (o) => ({ params: { id: o.member }, json: { name: "Sweep renamed" } }),
  "DELETE /api/actors/:id": (o) => ({ params: { id: o.member } }),
  "POST /api/actors/:id/invite": (o) => ({ params: { id: o.member } }),
  "POST /api/actors/:id/tokens": (o) => ({ params: { id: o.member }, json: { name: "sweep token", access: "read" } }),
  "PATCH /api/actors/:id/tokens/:tokenId": (o) => ({ params: { id: o.member, tokenId: o.memberToken }, json: { access: "write" } }),
  "POST /api/actors/:id/tokens/:tokenId/revoke": (o) => ({ params: { id: o.member, tokenId: o.memberToken } }),
  "DELETE /api/actors/:id/tokens/:tokenId": (o) => ({ params: { id: o.member, tokenId: o.memberToken } }),
  "POST /api/invites/claim": () => ({ json: {} }),

  // ── an AI program signing in: the program's calls (public), and the owner's consent page ──
  "POST /api/oauth/register": () => ({ json: { client_name: "Sweep program", redirect_uris: ["http://127.0.0.1:1/callback"] } }),
  "POST /api/oauth/device_authorization": (o) => ({ raw: form({ client_id: o.oauthClient, resource: `${signInAddress()}/api/mcp/protocol` }) }),
  "POST /api/oauth/token": (o) => ({ raw: form({ grant_type: "refresh_token", client_id: o.oauthClient, refresh_token: o.oauthRefresh }) }),
  "POST /api/oauth/requests/read": (o) => ({ json: { id: o.connectRequest } }),
  "POST /api/oauth/requests/answer": (o) => ({ json: { id: o.connectRequest, choice: { allow: false } } }),

  // ── tag functions, history, feeds, uploads ────────────────────
  "PUT /api/tags/:id/functions/:functionId": (o) => ({ params: { id: o.tag, functionId: "skills" }, json: {} }),
  "PATCH /api/tags/:id/functions/:functionId": (o) => ({ params: { id: o.fnTag, functionId: "skills" }, json: { config: {} } }),
  "DELETE /api/tags/:id/functions/:functionId": (o) => ({ params: { id: o.fnTag, functionId: "skills" } }),
  "POST /api/history/deleted/purge": (o, r) => ({ json: { items: [{ node_id: o.trashed, expected_ids: [r.trashed] }] } }),
  "POST /api/rss/mutes": (_o, r) => ({ json: { source_id: r.feed } }),
  "PUT /api/rss/source-space": (_o, r) => ({ json: { space_id: r.space } }),
  "POST /api/nodes/:id/suggested-links": (o) => ({ params: { id: o.note } }),
  "POST /api/semantic/model": (o) => ({ json: { workspace_id: o.ws } }), // under the suite's stub there is nothing to download: the answer is the status
  "POST /api/media": () => ({ raw: multipartPng("sweep.png") }),
  // ── AI: keys, roles, runners ─────────────────────────────────────────────
  "POST /api/ai/credentials": () => ({ json: { label: "sweep key", api_key: SWEEP_API_KEY, base_url: "https://api.example.test/v1", protocol: "v1_messages" } }),
  "DELETE /api/ai/credentials/:id": (o) => ({ params: { id: o.credential } }),
  "POST /api/ai/credentials/test": () => ({ json: { api_key: SWEEP_API_KEY, base_url: "https://api.example.test/v1", protocol: "v1_messages" } }),
  "POST /api/ai/credentials/:id/test": (o) => ({ params: { id: o.credential } }),
  "POST /api/ai/roles": (o) => ({ json: { name: "sweep ai", connection: { kind: "api", credential_id: o.credential, model: "test-model", cap: { kind: "unlimited" } } } }),
  "PATCH /api/ai/roles/:actor_id": (o) => ({ params: { actor_id: o.agent }, json: { space_write: { space_id: o.space, ai_write: "suggest" } } }),
  "PUT /api/ai/roles/:actor_id/runtime": (o, r) => ({ params: { actor_id: o.agent }, json: { api: { credential_id: r.credential } } }),
  "PUT /api/agent-sessions/runners/:actor_id": (o) => ({ params: { actor_id: o.agent }, json: { handle: `sweep${o.handle}` } }),
  "POST /api/agent-sessions/runners/:actor_id/enabled": (o) => ({ params: { actor_id: o.agent }, json: { enabled: false } }),
  "POST /api/history/rewind": (_o, r) => ({ json: { t: new Date().toISOString(), restore_ids: [r.note], undelete_ids: [], delete_ids: [] } }),
  // ── ownership, chat, calls out to other servers ──────────────────────────
  "POST /api/workspace/owner-transfer": (o, r) => ({ json: { to_actor_id: r.member, confirm_name: `${r.canary}Member` } }),
  "DELETE /api/ai/panel-chat/:nodeId": (o) => ({ params: { nodeId: o.aiNote } }),
  "POST /api/ai/panel-chat": (o, r) => ({ json: { agent_actor_id: r.agent, node_id: r.aiNote, text: "sweep hello", request_id: "11111111-1111-4111-8111-111111111111" } }),
  "POST /api/ai/panel-chat/:nodeId/files": (o) => ({ params: { nodeId: o.aiNote }, raw: questionFile() }),
  "POST /api/ai/selection-actions": (o, r) => ({ json: { agent_actor_id: r.agent, node_id: r.aiNote, skill: "explain", text: "please tidy this too", request_id: "22222222-2222-4222-8222-222222222222" } }),
  "POST /api/agent-sessions": (_o, r) => ({ json: { node_id: r.note, block_text: "sweep block" } }),
  "POST /api/bookmark/preview": () => ({ json: { url: "https://example.test/sweep" } }),
  "POST /api/bookmark": () => ({ json: { url: "https://example.test/sweep" } }),
  "POST /api/rss/subscribe": () => ({ json: { url: "https://feed.test/sweep-new.xml" } }),
  "POST /api/rss/sources/:id/refresh": (o) => ({ params: { id: o.feed }, json: {} }),
  "POST /api/rss/items/:id/fulltext": (o) => ({ params: { id: o.article }, json: {} }),
  "POST /api/nodes/:id/block-links": (o, r) => ({ params: { id: o.note }, json: { source_note_id: r.child, at: 0, seen_text: `${r.canary}ChildBody` } }),
  // ── agent sessions, AI suggestions ───────────────────────────────────────
  "POST /api/agent-sessions/:id/cancel": (o) => ({ params: { id: o.session }, json: {} }),
  "POST /api/agent-sessions/:id/insert-reply": (o) => ({ params: { id: o.session }, json: {} }),
  "POST /api/agent-sessions/:id/revert": (o) => ({ params: { id: o.endedSession }, json: {} }),
  "POST /api/ai-suggestions/:id/accept": (o) => ({ params: { id: o.suggestion }, json: { item_ids: "all" } }),
  "POST /api/ai-suggestions/:id/reject": (o) => ({ params: { id: o.suggestion }, json: { item_ids: "all" } }),
  // The runner's side: the caller must be the agent's own token, which the sweep (it signs in as the workspace owner) is not.
  "POST /api/mcp/sessions/:id/claim": (o) => ({ params: { id: o.session }, json: {} }),
  "POST /api/mcp/sessions/:id/events": (o) => ({ params: { id: o.session }, json: { seq: 0, kind: "ack" } }),
  "POST /api/mcp/sessions/:id/finish": (o) => ({ params: { id: o.session }, json: { status: "failed", fail_code: "sweep" } }),

  // ── backup and restore ───────────────────────────────────────────────────
  "POST /api/fresh-proof": () => ({ json: { purpose: "snapshot_export", evidence: { kind: "acknowledgement" } } }),
  // the caller's own workspace with earlier versions still arriving (sweepWriteWorld.ts historyArriving); a session or a token is refused first (403: requirePerson)
  // (reading the field is what makes the world build it: helpers/sweepWriteWorld.ts fieldsUsed)
  "POST /api/snapshot/history/stop": (own) => (own.historyArriving ? { json: {} } : { json: {} }),
  "POST /api/snapshot": () => ({ raw: { bytes: Buffer.from('{"kind":"hello","dataShape":1,"workspaceId":"00000000-0000-4000-8000-000000000001","source":"sweep-source","cut":0,"person":"00000000-0000-4000-8000-000000000002"}\n'), contentType: "application/x-ndjson" } }),
  "POST /api/backup/restore/upload": (o) => ({ raw: { bytes: Buffer.from(o.backupZipBase64, "base64"), contentType: "application/zip" } }),
  "POST /api/backup/restore/:id/apply": (o, r) => ({ params: { id: o.upload }, json: { space_id: r.space, mode: "empty" } }),
  "DELETE /api/backup/restore/:id": (o) => ({ params: { id: o.upload } }),

  // ── events, calendars ─────────────────────────────────────────
  "POST /api/events/:event_id/revert-conflict": (o) => ({ params: { event_id: o.conflictEvent }, json: {} }),
  "POST /api/external-calendars": () => ({ json: { name: "Sweep calendar", color: "#336699", url: "https://calendar.test/sweep.ics" } }),
  "PATCH /api/external-calendars/:id": (o) => ({ params: { id: o.calendar }, json: { name: "Sweep calendar renamed" } }),
  "DELETE /api/external-calendars/:id": (o) => ({ params: { id: o.calendar } }),
  "POST /api/external-calendars/:id/refresh": (o) => ({ params: { id: o.calendar }, json: {} }),

  // ── history: undoing a rewind or an agent's run ──────────────────────────
  "POST /api/history/rewinds/:rewindId/undo": (o, r) => ({ params: { rewindId: o.rewindId }, json: { node_ids: [r.rewindNote] } }),
  "POST /api/history/agent-runs/:runId/undo": (o, r) => ({ params: { runId: o.agentRun }, json: { node_ids: [r.agentNote] } }),
  "POST /api/history/agent-runs/:runId/redo": (o, r) => ({ params: { runId: o.agentRun }, json: { node_ids: [r.agentNote] } }),
  // the rescue list of 「最近刪除」: each world has a row of its own (sweepWriteWorld.ts `rescue`), which either action sets aside
  "POST /api/history/rescues/:id/dismiss": (o) => ({ params: { id: o.rescue } }),
  "POST /api/history/rescues/:id/save": (o) => ({ params: { id: o.rescue }, json: { default_title: "Sweep rescued note" } }),
  // and a row that is the owner's day note (sweepWriteWorld.ts `dayRescue`), which 「放回那天的日記」 puts back into that day
  "POST /api/history/rescues/:id/put-back-into-day": (o) => ({ params: { id: o.dayRescue } }),
  "POST /api/nodes/:id/ink-versions/:eventId/restore": (o) => ({ params: { id: o.note, eventId: o.inkEvent }, json: {} }),
  "POST /api/nodes/:id/block-anchors/:anchorId/confirm": (o) => ({ params: { id: o.note, anchorId: "k3q9" }, json: {} }),

  // ── inbox ────────────────────────────────────────────────────────────────
  "POST /api/inbox/:event_id/:decision{approve|reject}": (o) => ({ params: { event_id: o.agentEvent, decision: "reject" }, json: {} }),
  "POST /api/inbox/groups/:root_event_id/:decision{approve|reject}": (o) => ({ params: { root_event_id: o.agentEvent, decision: "approve" }, json: {} }),
  "POST /api/inbox/batch": (_o, r) => ({ json: { decision: "approve", event_ids: [r.agentEvent] } }),
  "POST /api/inbox/approvals/:id/:decision{approve|reject}": (o) => ({ params: { id: o.approval, decision: "approve" }, json: {} }),
  "POST /api/inbox/failed-effects/:id/retry": (o) => ({ params: { id: o.deadEffect }, json: {} }),
  "POST /api/inbox/failed-effects/kinds/:kind/:action{retry|dismiss}": (o) => [
    { params: { kind: o.deadKind, action: "retry" }, json: {} },
    { params: { kind: o.deadKind, action: "dismiss" }, json: {} },
  ],

  // ── publishing, previews, imports ────────────────────────────────────────
  "POST /api/preview": () => ({ json: {} }),
  "POST /api/publish/preview": (_o, r) => ({ json: { title: "Sweep site", home_node_id: r.note } }),
  "POST /api/publish/include": (_o, r) => ({ json: { noteIds: [r.note] } }),
  "POST /api/publish/keep-off-subtree": (_o, r) => ({ json: { noteId: r.note } }),
  "POST /api/publish": (_o, r) => ({ json: { title: "Sweep site", home_node_id: r.note } }),
  "POST /api/site/take-down": (o) => ({ json: { edition: o.edition } }),
  "POST /api/snapshots/:snapshotId/remove": (o) => ({ params: { snapshotId: o.edition } }),
  "POST /api/import/obsidian": () => ({ json: { files: [{ path: "sweep/Imported.md", content: "# Imported\n\nsweep body" }] } }),
  "POST /api/tags/import": (o) => ({ json: { name: `sweepimport${o.canary.toLowerCase()}`, description: "a pack", fields: [] } }),
  // seen_reps: a real client names the reps it showed; the sweep world graded this card once already (so there is a grade to undo).
  "POST /api/review/blocks/:blockId/grade": (o) => ({ params: { blockId: o.block }, json: { rating: 3, seen_reps: 1 } }),
  "POST /api/review/blocks/:blockId/undo-grade": (o) => ({ params: { blockId: o.block }, json: {} }),
  "POST /api/review/blocks/:blockId/tomorrow": (o) => ({ params: { blockId: o.block }, json: {} }),
  "POST /api/review/blocks/:blockId/suspend": (o) => ({ params: { blockId: o.block }, json: {} }),
  "POST /api/review/blocks/:blockId/resume": (o) => ({ params: { blockId: o.block }, json: {} }),
  "DELETE /api/rss/mutes/:id": (o) => ({ params: { id: o.mute } }),
  "POST /api/rss/opml": () => ({ json: { opml: '<?xml version="1.0"?><opml version="2.0"><body><outline text="Sweep" xmlUrl="https://feed.test/sweep-opml.xml"/></body></opml>' } }),

  // ── the own-node transport (the sweep switches it on): a device asking, the owner admitting on the phone, the device collecting and joining ──
  "POST /api/peer/pair/request": () => ({ json: { node: randomUUID(), kind: "desktop", name: "Sweep device", secretHash: HASH } }),
  "POST /api/peer/pair/collect": (_o, r) => ({ json: { requestId: r.peerAdded, secret: r.peerSecret } }),
  "POST /api/peer/pair/:requestId/confirm": (o) => ({ params: { requestId: o.peerRequest }, headers: { "x-onden-fresh-proof": o.admitTicket }, json: { code: o.peerCode } }),
  // a device's own credential; a session or a person signed in is not a device
  "POST /api/peer/joined": (o) => ({ headers: { authorization: `Bearer ${o.peerCredential}` }, json: { cut: Number(o.peerCut) } }),
  // a device's door into the rooms (ONDEN_PEER_COLLAB, on in the sweep): a device that joined brings no turn code until its first join
  "POST /api/peer/collab/notes/:nodeId/join": (o) => ({ params: { nodeId: o.note }, headers: { authorization: `Bearer ${o.peerJoined}` }, json: { turn: null, next: SWEEP_TURN, engines: FOLLOWS } }),
  "POST /api/peer/collab/notes/:nodeId/updates": (o, r) => ({ params: { nodeId: o.note }, headers: { authorization: `Bearer ${o.peerJoined}` }, json: { client_id: r.deviceEditor, version: 0, updates: jsonOf(r.deviceTyping) } }),
  "POST /api/peer/collab/notes/:nodeId/handback": (o, r) => ({ params: { nodeId: o.note }, headers: { authorization: `Bearer ${o.peerJoined}` }, json: { client_id: r.deviceEditor, version: 0, updates: jsonOf(r.deviceTyping) } }),
  "POST /api/peer/collab/notes/:nodeId/seal": (o, r) => ({ params: { nodeId: o.note }, headers: { authorization: `Bearer ${o.peerJoined}` }, json: { client_id: r.deviceEditor } }),
  "POST /api/peer/collab/notes/:nodeId/cursor": (o, r) => ({ params: { nodeId: o.note }, headers: { authorization: `Bearer ${o.peerJoined}` }, json: { client_id: r.deviceEditor, version: 0, anchor: 0, head: 1 } }),
  "POST /api/peer/collab/notes/:nodeId/leave": (o, r) => ({ params: { nodeId: o.note }, headers: { authorization: `Bearer ${o.peerJoined}` }, json: { client_id: r.deviceEditor } }),
  // one exchange, as the device that joined: the same turn codes every time (the code it offers is already its current one after the first: services/peerExchange.ts
  // judgeTurn takes that as an answer that was lost), what it holds as `ref` says, a bundle of nothing new
  "POST /api/peer/have": (o) => ({ headers: { authorization: `Bearer ${o.peerJoined}` }, json: { turn: null, next: SWEEP_TURN } }),
  "POST /api/peer/pull": (o, r) => ({ headers: { authorization: `Bearer ${o.peerJoined}` }, json: { turn: null, next: SWEEP_TURN, have: jsonOf(r.peerHave) } }),
  "POST /api/peer/push": (o, r) => ({ headers: { authorization: `Bearer ${o.peerJoined}` }, json: { turn: null, next: SWEEP_TURN, pages: jsonOf(r.peerPages) } }),
  "POST /api/peer/chunks": (o) => ({ headers: { authorization: `Bearer ${o.peerJoined}` }, json: { turn: null, next: SWEEP_TURN, want: [] } }),
  "POST /api/peer/chunks/give": (o) => ({ headers: { authorization: `Bearer ${o.peerJoined}` }, json: { turn: null, next: SWEEP_TURN, items: [] } }),
  // the attachment rail (routes/peer.ts /media): a device credential only, so a person's every leg is refused; the device asks what this side holds of the owner's
  // attachments and sends the same bytes back (stored already: 200, nothing replaced)
  "POST /api/peer/media/manifest": (o) => ({ headers: { authorization: `Bearer ${o.peerJoined}` }, json: { names: [o.media] } }),
  "PUT /api/peer/media/:filename": (o) => {
    const bytes = Buffer.from(o.mediaBytes, "base64");
    return { params: { filename: o.media }, headers: { authorization: `Bearer ${o.peerJoined}`, "x-onden-media-size": String(bytes.byteLength), "x-onden-media-sha256": createHash("sha256").update(bytes).digest("hex") }, raw: { bytes, contentType: "application/octet-stream" } };
  },
  // the owner's list of devices: a device the owner added, renamed and removed by the owner signed in
  "PATCH /api/peer/devices/:id": (o) => ({ params: { id: o.peerDevice }, json: { name: "Sweep laptop" } }),
  "DELETE /api/peer/devices/:id": (o) => ({ params: { id: o.peerDevice } }),
  // the jobs with outside effects back on the caller's own server, from one of its devices
  "POST /api/peer/devices/:id/duty-back": (o) => ({ params: { id: o.peerDevice } }),
  // the owner's devices asked by one of them (a device credential): the list, and removing another device with the owner's password
  "POST /api/peer/owner-devices": (o) => ({ headers: { authorization: `Bearer ${o.peerJoined}` }, json: {} }),
  "POST /api/peer/owner-devices/:id/remove": (o) => ({ headers: { authorization: `Bearer ${o.peerJoined}` }, params: { id: o.peerDevice }, json: { password: SWEEP_OWNER_PASSWORD } }),
};

/** The password crossWorkspaceWriteSweep's sign-in stand-in accepts for workspace D's owner (the only one with a password there). */
export const SWEEP_OWNER_PASSWORD = "sweep owner password";

/** Routes whose request cannot succeed inside the test, each with the reason. Only shrinks (ratchet). */
// ratchet:list sweepWriteNoPositive
export const NO_POSITIVE: Array<{ route: string; reason: string }> = [
  { route: "POST /api/fresh-proof", reason: "needs an account with a password: this sweep runs with a stand-in for the sign-in library that has none, so the only answer here is 403 fresh_proof_no_password; the granted case is in freshProof.integration.test.ts with a real account" },
  { route: "POST /api/nodes/:id/block-links", reason: "answers 409 'the part changed': it checks the posted text against a paragraph of the source note at that offset, which the world's one-line notes do not give (the request passes validation, so the cross passes reach the lookup)" },
  { route: "POST /api/agent-sessions", reason: "needs a note whose text holds an @mention of the agent's handle at the given block; the world's notes have none" },
  { route: "POST /api/bookmark/preview", reason: "fetches the page at the URL: the test has no network" },
  { route: "POST /api/bookmark", reason: "fetches the page at the URL: the test has no network" },
  { route: "POST /api/rss/subscribe", reason: "fetches the feed at the URL: the test has no network" },
  { route: "POST /api/rss/sources/:id/refresh", reason: "fetches the feed: the test has no network" },
  { route: "POST /api/rss/items/:id/fulltext", reason: "fetches the article's page: the test has no network" },
  { route: "POST /api/actors/:id/invite", reason: "only a person who has not signed in yet has an invite link (409 invite_not_pending); the world's member is signed in" },
  { route: "POST /api/invites/claim", reason: "claims an invite for a signed-in outsider; the caller here is already the workspace's owner (409 already_member)" },
  { route: "POST /api/push/subscriptions", reason: "answers 404 push_not_configured: the test deployment has no VAPID keys" },
  { route: "DELETE /api/push/subscriptions", reason: "answers 404 push_not_configured: the test deployment has no VAPID keys" },
  { route: "POST /api/review/:nodeId/undo-grade", reason: "undoes the caller's last grade, and the world has none (grading it first would need the caller's session clock); the cross passes reach the lookup" },
  { route: "POST /api/tasks/focus/:id/end", reason: "ends a RUNNING session, and a person has one running at a time: a running one in the world would make POST /api/tasks/focus (same caller) a 409. The cross passes still reach the lookup (the request is valid)" },
  { route: "POST /api/nodes/:id/expand-child", reason: "needs a note whose body is exactly one embed line of its child; the sweep world has none (the request is otherwise valid, so the cross passes reach the lookup)" },
  { route: "POST /api/mcp/sessions/:id/claim", reason: "the runner's side: only the agent's own resident token may pull a session (403 for a person); the sweep signs in as the workspace owner, so it can only see the refusal" },
  { route: "POST /api/mcp/sessions/:id/events", reason: "the runner's side: only the session token minted by claim may log to a session (403 'does not belong to this session'); the sweep signs in as the workspace owner" },
  { route: "POST /api/snapshot", reason: "fills only an EMPTY workspace of its own (409 join_not_empty: the sweep's workspaces hold notes); the request names nothing of A and writes nothing when refused. The positive case (200, two digests agree, the workspace is the database's) is src/test/stampedSnapshotTwoProcess.integration.test.ts, on real Postgres and PGlite, and the two-node PGlite route test in stampedSnapshot.integration.test.ts" },
  { route: "POST /api/mcp/sessions/:id/finish", reason: "the runner's side: only the session token minted by claim may finish a session (403); the sweep signs in as the workspace owner" },
];

/** Routes that ask another server and answer 502 when it cannot be reached: the test has no network. The sweep
 *  accepts exactly 502 from these (any other 5xx still fails). Only shrinks. */
// ratchet:list sweepWriteNetwork502
export const NETWORK_502: Array<{ route: string; reason: string }> = [];

/** Mounted write routes that have no request above yet: the sweep still aims the generic body at them. Only shrinks. */
// ratchet:list sweepWriteNoContentYet
export const NO_CONTENT_YET: string[] = [];
