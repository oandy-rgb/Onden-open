import type { ModuleDefinition } from "../types.js";
import collabRouter from "./routes.js";
import { forwardToHub } from "./hubForward.js";
import peerCollabRouter from "./peerRoutes.js";
import { collabEnabled, peerCollabEnabled } from "../../services/collabFlag.js";
import { collabRooms } from "./rooms.js";
import { leaveOpenNotes } from "../../services/functionWordRewrite.js";
import { deviceKind } from "../../services/deviceKind.js";

// A note with a live room is being edited: the pass that rewrites old `{task}` words comes back to it.
leaveOpenNotes((workspaceId, noteId) => collabRooms.roomOf(workspaceId, noteId) !== null);

/** For the browser version, which answers its rooms outside its queue (browser/peerNode.ts). */
export { forwardToHub };

// Live editing of one note by several people at once (experiment). Off unless the server is started with
// ONDEN_REALTIME_COLLAB=1: then no route is mounted, nothing listens for saves, and the server answers exactly as before.
// A module of its own, not a library module: it has no per-workspace switch, no tag and no data (rooms are in memory).
export const collabModule: ModuleDefinition = {
  id: "collab",
  // A note moved to the trash ends its room (a permanent delete takes only notes already in the trash, so it never meets one). The hook only
  // closes rooms in this server's memory, after commit: it writes nothing, so it also runs for a trash taken from another node's change bundle.
  // A text taken from another node's change bundle is announced by no save of this server (services/bodyCommitted.ts hears only applyBodyChange): the
  // note's room reads the note again once it commits. A save made here names its event and has been announced, with the writer's own change.
  nodeHooks: {
    contentCommitted: async ({ workspaceId, nodeId, markdown, received }) => {
      if (received && markdown !== undefined) collabRooms.rereadNote(workspaceId, nodeId);
    },
    lifecycleCommitted: async ({ workspaceId, nodeIds, change }) => {
      if (change === "trashed") collabRooms.closeNotes(workspaceId, nodeIds);
    },
  },
  nodeHooksOnReceive: true,
  registerRoutes: (app) => {
    // one of the owner's devices has the routes and no rooms: they go to the server's, or answer 404 (hubForward.ts)
    if (deviceKind() !== null) { app.route("/api/collab", collabRouter); return; }
    if (!collabEnabled()) return;
    app.route("/api/collab", collabRouter);
    if (peerCollabEnabled()) app.route("/api/peer/collab", peerCollabRouter);
    collabRooms.listen();
    collabRooms.storeOnStopSignal();
  },
};
