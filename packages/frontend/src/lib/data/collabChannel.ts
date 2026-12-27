// The live-editing channel's transport (experiment; modules/collab uses it, only with the server's ONDEN_REALTIME_COLLAB on).
// Not a write: what goes up here changes a room in the server's memory, and the note itself is stored by the room through the
// ordinary save. So nothing here queues offline or counts as "saved": a failed call is the room's to deal with (modules/collab
// session), and the editor goes back to ordinary saving when it cannot.

import type { CollabFrame, CollabJoin, CollabSubmit, CollabSubmitResult } from "@onden/contract";
import { api, apiFetch, getApiBase, ApiError } from "../api";
import { randomUUID } from "../uuid";
import { classifyWriteFailure, isServerUnreachable } from "./writeErrors";

// The draft's side of a room comes in the same download (one loader at boot, lib/data index loadCollabChannel).
export { holdNoteForRoom, resumeLeftRooms, type RoomHold } from "./draftRoomHold";
export type { RoomLeft } from "./roomLeave";

type CollabStreamHandlers = {
  frame: (frame: CollabFrame) => void;
  /** The stream broke (the browser retries by itself and the room replays what was missed). */
  down: () => void;
  up: () => void;
};

const path = (noteId: string, tail: string) => `/api/collab/notes/${encodeURIComponent(noteId)}${tail}`;
const post = <T>(noteId: string, tail: string, body: unknown, init: RequestInit = {}) =>
  api<T>(path(noteId, tail), { ...init, method: "POST", body: JSON.stringify(body) });

export const collabChannel = {
  /** `engines`: the merge engines this page follows besides the default; a room running another one refuses the join. */
  join: (noteId: string, engines: readonly string[]) => post<CollabJoin>(noteId, "/join", { engines }),

  /** Typing made against room version `version`. `key` names the batch: sending it again (the answer was lost) changes nothing. */
  send: (noteId: string, clientId: string, version: number, changes: unknown[], key: string, init: { keepalive?: boolean } = {}) =>
    post<CollabSubmitResult>(noteId, "/updates", { client_id: clientId, version, updates: changes.map((c) => ({ changes: c })) } satisfies CollabSubmit,
      { headers: { "Idempotency-Key": key }, keepalive: init.keepalive }),

  cursor: (noteId: string, clientId: string, version: number, anchor: number, head: number) =>
    post<{ placed: boolean }>(noteId, "/cursor", { client_id: clientId, version, anchor, head }),

  /** Still here: the answer to the stream's heartbeat, without which the others stop being shown this editor. */
  here: (noteId: string, clientId: string) => post<unknown>(noteId, "/cursor", { client_id: clientId }),

  /** What an editor still had when it lost the room: true once the note holds it all, false when no room can tell. */
  handBack: async (noteId: string, clientId: string, version: number, changes: unknown[]): Promise<boolean> =>
    (await post<{ stored?: boolean }>(noteId, "/handback", { client_id: clientId, version, updates: changes.map((c) => ({ changes: c })) })).stored === true,

  /** The note's body as the server has it now. */
  current: async (noteId: string): Promise<string> => (await api<{ markdown?: string }>(`/api/nodes/${encodeURIComponent(noteId)}`)).markdown ?? "",

  /** Best effort, also when the page is going away. */
  leave(noteId: string, clientId: string): void {
    void apiFetch(path(noteId, "/leave"), {
      method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: clientId }),
    }).catch(() => {});
  },

  /** The editor's stream. `since` is the room version the editor already has; after a break the browser sends the newest
   *  version it saw (Last-Event-ID) and the room replays the rest. Returns the function that closes it. */
  openStream(noteId: string, clientId: string, since: number, handlers: CollabStreamHandlers): () => void {
    if (typeof EventSource === "undefined") { handlers.down(); return () => {}; }
    const es = new EventSource(`${getApiBase()}${path(noteId, `/stream?client_id=${encodeURIComponent(clientId)}&since=${since}`)}`, { withCredentials: true });
    es.onopen = () => handlers.up();
    es.onerror = () => handlers.down();
    es.onmessage = (event) => {
      try { handlers.frame(JSON.parse(event.data) as CollabFrame); } catch { /* a frame that is not ours */ }
    };
    return () => es.close();
  },

  /** A key for one batch of typing. */
  newBatchKey: (): string => randomUUID(),
};

/** The server's answer in the room's terms. `behind`: the room cannot place the typing or has gone (go back to ordinary saving);
 *  `refused`: this person may no longer edit; `offline`: the request did not get through. */
export function collabFailure(error: unknown): "behind" | "refused" | "gone" | "offline" {
  if (error instanceof ApiError) {
    // 413: a batch larger than the channel reads (a very large paste): the editor saves it the ordinary way, as when the room cannot place it
    if (error.status === 409 || error.status === 422 || error.status === 413) return "behind";
    if (error.status === 403) return "refused";
    if (error.status === 404 || error.status === 401) return "gone";
    // any other refusal (400: a request the server will not read) is not a request that failed to get through: sending it again changes nothing
    if (classifyWriteFailure(error) === "rejected") return "behind";
  }
  return "offline";
}

/** The same for a hand-back (draftRoomHold.ts), which unlike a session has no time limit of its own: a server that answered with
 *  an error it may get over (a 500, a 429) is asked a few times more and then the note itself is read (roomLeave.ts); only a
 *  request that did not get through, or a gateway with the backend down, is waited for. So is a 401 (the sign-in ran out, or
 *  another tab signed in as someone else): it says nothing about the room or the note, and an ordinary save on the record's
 *  base, sent once the person signs in again, would put what the room already stored in twice. */
export function handBackFailure(error: unknown): "behind" | "refused" | "gone" | "offline" {
  if (error instanceof ApiError && error.status === 401) return "offline";
  const why = collabFailure(error);
  return why === "offline" && error instanceof ApiError && !isServerUnreachable(error) ? "behind" : why;
}
