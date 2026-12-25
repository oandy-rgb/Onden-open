import { ApiError } from "../api";
import { sendWrite } from "./onlineWrite";
import { sendOrQueue } from "./writeQueue";

// What a person does to RSS feeds and their items. Online only; callers report failures through writeErrors.
// (Subscribing, saving an item and marking one seen go through sendOrQueue: they survive going offline.)

type SaveDestination = { tagIds: string[]; parentId: string | null };

/** 存 an article as a note. `noteId` is the id this device computed for it, so two offline saves make one note; the
 *  answer is the id the note really has, and whether the save is only queued. A 409 means that id is another note's (one
 *  this reader may not see): ask once more without it and the server picks. That second request is online only, as the
 *  server has just answered and a queued one would have no id to show.
 *  The id is never the idempotency key: the server spends the key of an accepted save, and a later save of the same
 *  article (its note trashed) would be answered as a replay of the first. */
async function saveItem(itemId: string, noteId: string, destination?: SaveDestination): Promise<{ nodeId: string; queued: boolean }> {
  const path = `/api/rss/items/${itemId}/save`;
  // No destination: the server files it at the feed's save default.
  const where = destination ? { destination: { tag_ids: destination.tagIds, parent_id: destination.parentId } } : {};
  try {
    const res = await sendOrQueue<{ node_id?: string }>("POST", path, JSON.stringify({ node_id: noteId, ...where }));
    return { nodeId: res?.node_id ?? noteId, queued: res === undefined };
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409)) throw error;
    const res = await sendWrite<{ node_id: string }>("POST", path, where);
    return { nodeId: res.node_id, queued: false };
  }
}

export const rssWriter = {
  saveItem,
  unsubscribe: (sourceId: string) => sendWrite("POST", `/api/rss/sources/${sourceId}/unsubscribe`, {}),
  /** Change one or more settings of a feed; the server answers with the feed's new values. */
  changeSource: <T>(sourceId: string, body: Record<string, unknown>) => sendWrite<T>("PATCH", `/api/rss/sources/${sourceId}`, body),
  refreshSource: (sourceId: string) => sendWrite("POST", `/api/rss/sources/${sourceId}/refresh`, "{}"),
  /** Seen is idempotent, so it rides the offline queue; a refusal (4xx) rejects, the caller shows the item unseen again. */
  markSeen: (itemId: string) => sendOrQueue("POST", `/api/rss/items/${itemId}/seen`, "{}"),
  fetchFullText: (itemId: string) => sendWrite<{ body?: string }>("POST", `/api/rss/items/${itemId}/fulltext`, "{}"),
  importOpml: (opml: string) => sendWrite<{ imported: number; skipped: number }>("POST", "/api/rss/opml", { opml }),
  /** Answers the mute's id (to take it back). */
  muteFeed: (sourceId: string) => sendWrite<{ id: string }>("POST", "/api/rss/mutes", { source_id: sourceId }),
  unmute: (muteId: string) => sendWrite("DELETE", `/api/rss/mutes/${muteId}`),
};
