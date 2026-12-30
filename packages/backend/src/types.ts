// Actor types come from the `actors.type` DB column.
// Note: domain_events.actor_type uses a DIFFERENT vocabulary ('user', 'ai_agent', 'system').
// "system" is not a database value: it is the type of a background job's actor
// (spine/systemJobs.ts), made only inside the server. Audit records written
// beside someone else's operation (dispatcher, conflict notes) still pass
// 'system' to event() explicitly; test/guards/systemActor.guard.test.ts lists them.
// "session" is a temporary participant (services/participantSessions.ts): one person on one computer for a while.
// It is an `actors` row like the other two, a member of exactly the spaces it was opened on, and never a person
// (spine/authority.ts isPerson) nor an owner.
export type ActorType = "human" | "agent" | "system" | "session";

export type TokenAccess = "read" | "write";

/** How an agent's edits to a note take effect. `suggest`: nothing is written;
 *  the edit is saved as a suggestion a person accepts (services/aiSuggestions.ts).
 *  `apply`: written directly. Set per space on the AI's membership
 *  (space_members.ai_write_mode), never by a request of the AI. */
export type WriteMode = "suggest" | "apply";

// Populated only when the actor was authenticated via a bearer token.
export type TokenScope = {
  tokenId: string;
  /** The tool surface (spine/toolScope.ts): null = unrestricted, [] = none.
   *  Set from `access` when the token is minted or its access changes. */
  allowedTools: string[] | null;
  /** read: the token only reads. write: it may also write, in the spaces its
   *  agent is an editor of (spine/spaceAccess.ts). Which spaces at all is
   *  the agent's own membership, and only those whose external_ai is on. */
  access: TokenAccess;
  /** The agent's own setting, read with the token (spine/currentActor.ts); mutate() enforces it. */
  writeMode: WriteMode;
  /** The spaces whose notes this AI writes directly (spine/aiWrite.ts); in any other it only suggests. `writeMode` is
   *  'apply' exactly when this is not empty. Absent = none (only currentActor.ts fills it). */
  directSpaceIds?: readonly string[];
  expiresAt: Date | null;
  /** The person who issued the token (agent_tokens.issued_by): whose own
   *  notes count as the token's own (skill notes). Null/absent for a token
   *  with no recorded issuer. */
  issuedBy?: string | null;
  /** Set for a session token (agent_tokens.session_id): the one agent session
   *  (services/agentSessions.ts) this token exists for. Null for a resident token. */
  sessionId?: string | null;
};

/** Populated only for a temporary session (type 'session'); read with the actor under the event lock (spine/currentActor.ts). */
type SessionScope = {
  sessionId: string;
  /** The person the session acts for (participant_sessions.opened_by): its reach is never wider than theirs, at any moment. */
  openedBy: string;
  expiresAt: Date;
};

export interface ActorCtx {
  id: string;
  name: string;
  type: ActorType;
  tokenScope?: TokenScope;
  sessionScope?: SessionScope;
}

/** How a log line says who an actor is: an agent by its token id (the record of the token says whose it is), a temporary
 *  session by its session id (it is not the person who opened it), a person by their actor id. Never a name, an email or a
 *  credential. */
export const actorRef = (actor: ActorCtx): Readonly<Record<string, string>> =>
  actor.tokenScope ? { token_id: actor.tokenScope.tokenId }
    : actor.sessionScope ? { session_id: actor.sessionScope.sessionId }
      : { actor: actor.id };

// Map ActorCtx.type to the event() actor_type column.
//   human → "user"  (human actor)
//   agent → "ai_agent"  (any non-human actor)
//   system → "system"   (a background job, spine/systemJobs.ts)
//   session → "user"  (a person's own hands on another computer; it is not an AI, so its edits are not agent changes for the inbox)
export function eventActorType(t: ActorType): "user" | "ai_agent" | "system" {
  return t === "human" || t === "session" ? "user" : t === "system" ? "system" : "ai_agent";
}

/** An admitted device calling the centre with its own credential (services/peerAdmission.ts resolvePeerCredential; app.ts puts it in the `peer` variable).
 *  NOT an ActorCtx: it has no id or type, so nothing that takes a person or an actor can be handed one, and `c.get("actor")` is null on such a request
 *  (every ordinary route answers 401). It reaches only the routes of routes/peer.ts that ask for it (`requirePeer`).
 *    const peer = requirePeer(c.get("peer"));   // 401 when the request holds no device credential */
export type PeerCtx = {
  readonly kind: "peer";
  /** The centre's sync_peers row of this device. */
  readonly peerId: string;
  /** The device's node id (sync_peers.peer_node): a bundle it pushes must name it as its sender. */
  readonly peerNode: string;
  readonly workspaceId: string;
};
