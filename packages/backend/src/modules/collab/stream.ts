// The held-open stream of one editor in a room: the room's frames as server-sent events, a heartbeat so the browser can
// tell a quiet room from a dead connection, and a look at everyone's permissions every few seconds.
// An `updates` frame carries the room version it brings the editor to as its event id, so a browser that reconnects
// sends it back (Last-Event-ID) and the room replays what it missed.

import type { Context } from "hono";
import type { CollabFrame } from "@onden/contract";
import { holdOpenStream } from "../../routes/sseStream.js";
import { startTicker } from "../../ticker.js";
import { collabRooms, type MemberInRoom } from "./rooms.js";
import { onBeforePoolEnd } from "../../dbClose.js";
import { ROOM_LIMITS } from "./limits.js";
import { wireOf } from "./room.js";

const RECHECK_TICK_MS = 5_000;

/** The streams open now, by the function that ends each. */
const open = new Set<() => void>();
/** Closing the database (dbClose.ts): every stream ends first, so no heartbeat or permission check runs after the pool is gone. */
onBeforePoolEnd("collab-streams", {
  pending: () => open.size,
  drain: async () => { for (const end of [...open]) end(); },
});

export function serveStream(c: Context, held: MemberInRoom, workspaceId: string, noteId: string, clientId: string, since: number | null) {
  return holdOpenStream(c, ({ stream, close, isClosed, onClose }) => {
    // WritableStream preserves order. Enqueue synchronously inside the sender's measured operation.
    // Never charge socket wait time to a writer or let a slow reader retain every frame.
    let queuedBytes = 0, queuedFrames = 0;
    const write = (frame: CollabFrame) => {
      if (isClosed()) return;
      const packet = wireOf(frame);
      queuedBytes += packet.byteLength;
      if (++queuedFrames > ROOM_LIMITS.queuedFramesPerStream || queuedBytes > ROOM_LIMITS.queuedBytesPerStream) {
        stream.abort();
        return;
      }
      void stream.write(packet).then(() => {
        queuedBytes -= packet.byteLength;
        queuedFrames--;
        if (frame.kind === "closed") close();
      }, close);
    };
    const { state, live } = collabRooms.attach(held, clientId, since, write, close);
    if (state === "behind") {
      write({ kind: "closed", reason: "replaced" }); // the room cannot place it any more: not a removal
      return;
    }
    // (one at once: the page answers it, so the room knows from the start that this editor answers)
    write({ kind: "heartbeat" });
    const stopHeartbeat = startTicker(collabRooms.timing.heartbeatMs, () => write({ kind: "heartbeat" }));
    const stopRecheck = startTicker(RECHECK_TICK_MS, () => { void collabRooms.recheck(held.entry, noteId).catch(() => {}); });
    open.add(close);
    onClose(() => { open.delete(close); stopHeartbeat(); stopRecheck(); collabRooms.dropped(workspaceId, noteId, clientId, live); });
    void stream.write(": connected\n\n").catch(close);
  }, { ownsIdentity: true }); // the room's own look (collabRooms.recheck) removes a member who is gone, with a `closed` frame
}
