// The permission arguments whose absence would silently widen what a credential reaches, list more than a publish may show, or answer with
// less, are required: leaving one out is a compile error. Each `@ts-expect-error` below is that error; if one of them compiles again,
// `tsc --noEmit` fails with "unused '@ts-expect-error' directive". Nothing here runs.
import { it } from "vitest";
import type { ActorCtx } from "../types.js";
import type { Person } from "../modules/collab/room.js";
import type { collabRooms } from "../modules/collab/rooms.js";
import type { buildPublishPreview } from "../modules/website/publishing/preview.js";
import type { checkInviteToken } from "../services/actorInvites.js";
import type { createToken, setTokenAccess } from "../services/agentTokens.js";
import type { runBaseBlock } from "../services/baseBlockQuery.js";
import type { blockQuerySql } from "../services/blockNodes.js";
import type { executeView, runWorkspaceQuery } from "../services/collectionViewQuery.js";
import type { refreshSuggestedLinks, semanticSearchNodes, suggestLinksForNode } from "../services/embeddings.js";
import type { EventAudience, eventVisible } from "../services/eventVisibility.js";
import type { runNodeQuery } from "../services/nodeQuery.js";
import type { snapshotScope } from "../services/readPolicy.js";
import type { moduleRetrievalHits } from "../services/retrievalSources.js";
import type { newNoteSpace } from "../services/spaces.js";
import type { executeTagView } from "../services/tagViews.js";
import type { credentialKey, resolveCurrentActor } from "../spine/currentActor.js";
import type { mutate } from "../spine/mutate.js";
import type { spaceReadableNodeIds } from "../spine/spaceScope.js";

type Doors = {
  createToken: typeof createToken; setTokenAccess: typeof setTokenAccess; resolveCurrentActor: typeof resolveCurrentActor; credentialKey: typeof credentialKey;
  checkInviteToken: typeof checkInviteToken; eventVisible: typeof eventVisible; runWorkspaceQuery: typeof runWorkspaceQuery; executeView: typeof executeView;
  runNodeQuery: typeof runNodeQuery; runBaseBlock: typeof runBaseBlock; executeTagView: typeof executeTagView; blockQuerySql: typeof blockQuerySql;
  snapshotScope: typeof snapshotScope; spaceReadableNodeIds: typeof spaceReadableNodeIds; semanticSearchNodes: typeof semanticSearchNodes;
  suggestLinksForNode: typeof suggestLinksForNode; refreshSuggestedLinks: typeof refreshSuggestedLinks; moduleRetrievalHits: typeof moduleRetrievalHits;
  buildPublishPreview: typeof buildPublishPreview; newNoteSpace: typeof newNoteSpace; mutate: typeof mutate; join: typeof collabRooms.join;
};
type Others = Extract<EventAudience["others"], object>;

export async function neverCalled(a: ActorCtx, ws: string, any: never, doors: Doors): Promise<void> {
  const {
    createToken, setTokenAccess, resolveCurrentActor, credentialKey, checkInviteToken, eventVisible, runWorkspaceQuery, executeView, runNodeQuery,
    runBaseBlock, executeTagView, blockQuerySql, snapshotScope, spaceReadableNodeIds, semanticSearchNodes, suggestLinksForNode, refreshSuggestedLinks,
    moduleRetrievalHits, buildPublishPreview, newNoteSpace, mutate, join,
  } = doors;
  // @ts-expect-error allowedTools: the token could call every tool
  await createToken(ws, { expiresAt: null, issuedBy: null, sessionId: null });
  // @ts-expect-error expiresAt: the token would never expire
  await createToken(ws, { allowedTools: null, issuedBy: null, sessionId: null });
  // @ts-expect-error issuedBy: removing the member who made it would not revoke it
  await createToken(ws, { allowedTools: null, expiresAt: null, sessionId: null });
  // @ts-expect-error sessionId: a session's token would reach every space the agent reaches, after the session ended
  await createToken(ws, { allowedTools: null, expiresAt: null, issuedBy: null });
  // @ts-expect-error issuedBy: a token one member widened would stay when that member is removed
  await setTokenAccess(ws, ws, { access: "write", allowedTools: null });
  // @ts-expect-error tokenScope: a token's actor would be answered with the person's whole reach
  await resolveCurrentActor({ id: a.id }, ws);
  // @ts-expect-error tokenId: a revoked token would be judged by what its sibling's check said
  credentialKey(a.id);
  // @ts-expect-error tokenId: a token in a live room would be looked up as the person
  const person: Person = { actorId: a.id, name: a.name };
  // @ts-expect-error workspaceId: an invite of another workspace would be claimed here
  await checkInviteToken(any, any, { forUpdate: true });
  // @ts-expect-error forUpdate: two sign-ups could claim one invite
  await checkInviteToken(any, any, { workspaceId: any });
  // @ts-expect-error hiddenTagIds: a temporary session would read events about tags it may not know of
  const others: Others = { actorId: a.id, spaceIds: [], unreadableNoteIds: new Set<string>() };
  // @ts-expect-error actor_id: the reader's own events would be hidden
  eventVisible({ target_type: "x", target_id: "x", event_type: "x", payload: null, tx_meta: null }, any);
  // @ts-expect-error payload: an event naming a note the reader cannot read would be shown
  eventVisible({ target_type: "x", target_id: "x", event_type: "x", actor_id: null, tx_meta: null }, any);
  // @ts-expect-error tx_meta: the same, for the ids in the recorded tool arguments
  eventVisible({ target_type: "x", target_id: "x", event_type: "x", actor_id: null, payload: null }, any);
  // @ts-expect-error within: a publish would list notes that are not published
  await runWorkspaceQuery(a, ws, any, { published: true });
  // @ts-expect-error published: a published page would be answered as a member's own, with who changed what
  await runWorkspaceQuery(a, ws, any, { within: [] });
  // @ts-expect-error within
  await executeView({ actor: a, workspaceId: ws, parentId: ws, filters: [], sorts: [], visibleFields: [] });
  // @ts-expect-error within
  await runNodeQuery(a, ws, any, {});
  // @ts-expect-error within
  await runBaseBlock(a, ws, any, any, { published: true });
  // @ts-expect-error published
  await runBaseBlock(a, ws, any, any, { within: [] });
  // @ts-expect-error within
  await executeTagView(a, ws, ws, ws, any);
  // @ts-expect-error within
  blockQuerySql([], { actor: a });
  // @ts-expect-error ownerSeesSystem: the owner's copy would come without the workspace's settings
  snapshotScope(a, []);
  // @ts-expect-error lifecycle: what is in the trash would be left out
  await spaceReadableNodeIds(a, ws);
  // @ts-expect-error actor: nothing would be found, as for an anonymous reader
  await semanticSearchNodes(ws, "x", {});
  // @ts-expect-error actor
  await suggestLinksForNode(ws, ws, {});
  // @ts-expect-error actor: nothing would be suggested
  await refreshSuggestedLinks(ws, ws, {});
  // @ts-expect-error actor
  await moduleRetrievalHits(ws, "x", { limit: 1 });
  // @ts-expect-error actor: every query block of the publish would list nothing
  await buildPublishPreview(ws, { title: "x" });
  // @ts-expect-error parentId: the write check would be of another space than the one the note lands in
  await newNoteSpace(a, ws, { spaceId: null });
  // @ts-expect-error spaceId: the named space would be passed over for the personal one
  await newNoteSpace(a, ws, { parentId: null });
  // @ts-expect-error gateAs: an agent in suggest mode could write without filing a suggestion
  await mutate({ actor: a, workspaceId: ws, authority: any, apply: async () => null });
  // @ts-expect-error admit: a joining device's turn would not be spent
  await join(a, ws, ws, () => {}, {});
  void [person, others];
}

it("is checked by the compiler, not run", () => {});
