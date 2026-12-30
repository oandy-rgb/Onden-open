// Spaces (docs/architecture/spaces.md).
//
// Every note lives in one space; membership with a permission (view / edit) is
// the single answer to "who can read and write this". Tags are
// global definitions and never carry permission.
//
// This module manages spaces: listing them, creating and configuring shared
// spaces, membership, and moving notes between spaces. The read/write rule
// itself lives in spaceScope.ts.

import { q } from "../db.js";
import { sql } from "kysely";
import { db, numberedSql } from "../dbKysely.js";
import { relinkTarget } from "./nodes.js";
import { syncWikilinkEdges } from "./wikilinkEdges.js";
import { settleSlugs } from "../spine/noteSlugs.js";
import { canReadNode, readableSpaceScopeSql } from "./readPolicy.js";
import { canWriteSomewhere, spaceReadableNodeIds, spaceScopeSql, spaceWritable } from "../spine/spaceScope.js";
import { hasTaskRefSql } from "../spine/taskIdentity.js";
import { realAiSql, spaceAccess, writableSpaceIds, type StoredSpacePermission } from "../spine/spaceAccess.js";
export { canWriteSomewhere, spaceReadableNodeIds, spaceScopeSql, spaceWritable };
import { mutate } from "../spine/mutate.js";
import { systemJobOf } from "../spine/systemJobs.js";
import { assertAuthority, assertKeepsReaders, isTemporarySessionActor, isWorkspaceOwner, requirePerson } from "../spine/authority.js";
import { AuthorityError } from "../spine/mutate.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { spaceAudienceCommitted } from "../spine/nodeHooks.js";
import type { ActorCtx } from "../types.js";
import { notesMovedWith } from "../spine/stampedMerge/index.js";
import { SYSTEM_EXTERNAL_ID_SQL } from "../spine/systemActor.js";
import { purgeSpaceDeletedBatch } from "./nodeTrash.js";
import { taskSeam } from "./taskSeam.js";
import { CodedStatusError } from "../statusError.js";
import type { DeletedNotesChoice, MovePreview, SpaceDeletePreview, SpaceKind, SpacePermission } from "@onden/contract";
import { liveNodeSql, notTagNodeSql } from "../spine/nodeSql.js";
import { isTag, personalSpaceNameToStore } from "@onden/markdown/contract";
import { SHOWN_MARKDOWN_OF_CONTENT_NODES } from "./shownBodySql.js"; // the text a note shows (services/shownBody.ts)

export type SpaceRow = {
  id: string;
  name: string;
  kind: SpaceKind;
  is_default: boolean;
  owner_actor_id: string | null;
  capabilities: Record<string, boolean>;
  /** An AI is a member: its notes may be sent to one (spine/spaceAccess.ts aiInSpaceSql). */
  has_ai: boolean;
  /** The caller's permission here; null for a shared space the owner manages without being in it. */
  permission: SpacePermission | null;
  /** The caller may change this space's members and switches. */
  can_manage: boolean;
  /** The caller is in it and nobody else is (the System account and temporary sessions are nobody), whatever its kind. */
  only_me: boolean;
};

/** Where a top-level note lands when nothing names a space: the actor's
 *  personal space, else (the native app's System actor, which has none) the
 *  default space. The one query for that rule; reads through the caller's
 *  transaction. */
async function personalOrDefaultSpaceId(actor: ActorCtx, workspaceId: string): Promise<string | null> {
  const r = await q<{ id: string }>(
    `SELECT id::text FROM spaces
      WHERE workspace_id = $1 AND deleted_at IS NULL
        AND ((owner_actor_id::text = $2 AND kind = 'personal') OR is_default)
      ORDER BY (kind = 'personal') DESC LIMIT 1`, [workspaceId, actor.id]);
  return r.rows[0]?.id ?? null;
}

/** The slug scope (services/nodes.ts uniqueSlug) for a note about to be
 *  created by a path that lets the database place it (mutate's personal-space
 *  setting): under `parentId`, else the creator's personal space, else (the
 *  System actor) the default space. Does not check write access. */
export async function newNoteSlugScope(
  actor: ActorCtx, workspaceId: string, parentId?: string | null,
): Promise<{ parentId: string } | { spaceId: string | null }> {
  if (parentId) return { parentId };
  return { spaceId: isTemporarySessionActor(actor) ? null : await personalOrDefaultSpaceId(actor, workspaceId) };
}

/** Which space a new note goes to — the one rule (docs/architecture/spaces.md,
 *  "新內容落在哪個空間"):
 *    * under a note: that note's space (returns null; the database keeps a
 *      child in its parent's space). Naming another space is refused (400
 *      parent_in_other_space), never dropped;
 *    * under a tag, or at the top level: the named space, else the creator's
 *      personal space (the native app's System actor: the default space); an
 *      agent token must name a space unless it may write exactly one — it
 *      never falls back to the shared space.
 *  The caller must be able to write there (AuthorityError otherwise). Call
 *  inside the event lock with the current actor. */
export async function newNoteSpace(
  actor: ActorCtx, workspaceId: string, opts: { parentId: string | null; spaceId: string | null },
): Promise<string | null> {
  if (opts.parentId) {
    const parent = (await q<{ node_type: string; space_id: string | null }>(
      `SELECT node_type, space_id::text FROM content_nodes WHERE id = $1 AND workspace_id = $2`, [opts.parentId, workspaceId])).rows[0];
    if (parent && !isTag(parent)) {
      if (opts.spaceId && opts.spaceId.toLowerCase() !== parent.space_id) {
        throw new CodedStatusError(400, "parent_in_other_space",
          "a child note is in its parent's space, and space_id names another one: leave space_id out, or choose a parent in that space");
      }
      return null;
    }
  }
  let spaceId = opts.spaceId;
  // A token and a temporary session have no personal space of their own and never fall back to the shared one: they name a space, or write in the one they may.
  if (!spaceId && !actor.tokenScope && !isTemporarySessionActor(actor)) {
    spaceId = await personalOrDefaultSpaceId(actor, workspaceId);
  }
  if (!spaceId) {
    const writable = await writableSpaceIds(actor);
    if (writable.length !== 1) {
      throw new AuthorityError("space", writable.length ? "name the space for a top-level note (space_id)" : "no space this caller may write");
    }
    spaceId = writable[0]!;
  }
  await assertAuthority(actor, { kind: "space_write", spaceId });
  return spaceId;
}

/** The space a new note will land in (the same rule as newNoteSpace, without its write check), or null when it
 *  cannot be known without the caller naming one (an agent token). For a derived id that needs the space before the
 *  note is made (derivedIdName.rssSavedNote); createNote still picks and checks the space itself. Call under the event lock. */
export async function whereNewNoteLands(actor: ActorCtx, workspaceId: string, parentId: string | null): Promise<string | null> {
  if (parentId) {
    const parent = await db.selectFrom("content_nodes").select(["node_type", "space_id"])
      .where("id", "=", parentId).where("workspace_id", "=", workspaceId).executeTakeFirst();
    if (parent && !isTag(parent)) return parent.space_id;
  }
  // Only a person has a personal space to land in; a token or temporary session names its space (newNoteSpace).
  return actor.type === "human" ? personalOrDefaultSpaceId(actor, workspaceId) : null;
}

/** The spaces `actor` belongs to, with their permission in each. */
export async function spacesForActor(actor: ActorCtx, workspaceId: string): Promise<SpaceRow[]> {
  const r = await q<SpaceRow>(
    `SELECT s.id, s.name, s.kind, s.is_default, s.owner_actor_id::text, s.capabilities, m.permission,
            (s.kind = 'personal' AND s.owner_actor_id IS NOT DISTINCT FROM m.actor_id) AS can_manage,
            NOT EXISTS (SELECT 1 FROM space_members om JOIN actors oa ON oa.id = om.actor_id
              WHERE om.space_id = s.id AND om.actor_id <> m.actor_id
                -- the person a temporary session acts for is not somebody else to it
                AND NOT EXISTS (SELECT 1 FROM participant_sessions ps WHERE ps.actor_id = m.actor_id AND ps.opened_by = om.actor_id)
                AND oa.external_id IS DISTINCT FROM ${SYSTEM_EXTERNAL_ID_SQL} AND oa.type <> 'session') AS only_me
       FROM spaces s JOIN space_members m ON m.space_id = s.id
      WHERE s.workspace_id = $1 AND s.deleted_at IS NULL AND m.actor_id::text = $2
      ORDER BY (s.kind = 'personal') DESC, s.is_default DESC, s.name, s.id`,
    [workspaceId, actor.id],
  );
  // The owner manages every shared space, so they see those they are not in at
  // all through the same list; and shared spaces nobody is in (a removed
  // member's former personal space): to add themselves or someone, or delete
  // it — the space's notes stay unreadable until someone is added.
  if (await isWorkspaceOwner(actor)) {
    for (const row of r.rows) if (row.kind === "shared") row.can_manage = true;
    const orphans = await q<SpaceRow>(
      `SELECT s.id, s.name, s.kind, s.is_default, s.owner_actor_id::text, s.capabilities, NULL AS permission, true AS can_manage, false AS only_me
         FROM spaces s
        WHERE s.workspace_id = $1 AND s.deleted_at IS NULL AND s.kind = 'shared'
          AND NOT EXISTS (SELECT 1 FROM space_members m WHERE m.space_id = s.id)
        ORDER BY s.name, s.id`, [workspaceId]);
    return withHasAi([...r.rows, ...orphans.rows]);
  }
  return withHasAi(r.rows);
}

/** The memberships of real AIs (spine/spaceAccess.ts realAiSql: not the built-in System account) in `spaceIds`, as
 *  `{ actor_id, space_id }` rows. */
async function aiMemberships(spaceIds: string[]): Promise<Array<{ space_id: string; actor_id: string }>> {
  if (!spaceIds.length) return [];
  return db.selectFrom("space_members as m").innerJoin("actors as a", "a.id", "m.actor_id")
    .select(["m.space_id", "m.actor_id"]).where(sql<boolean>`${sql.raw(realAiSql("a"))}`).where("m.space_id", "in", spaceIds).execute();
}

async function withHasAi(rows: Array<Omit<SpaceRow, "has_ai">>): Promise<SpaceRow[]> {
  const withAi = new Set((await aiMemberships(rows.map((row) => row.id))).map((m) => m.space_id));
  return rows.map((row) => ({ ...row, has_ai: withAi.has(row.id) }));
}

// ── Moving a note to another space ─────────────────────────────────────────
//
// The one write that changes who can see a note (invariant 2). The whole
// subtree moves — children, tasks, trashed descendants — so a child never sits
// in another space than its parent (the deferred trigger in migration 093
// would refuse it anyway). A note with a parent in the source space is
// detached to the target's root; its old parent is remembered for undo.
//
// Who may move: an editor of the target space, and on the source side the
// owner of a personal space or the workspace owner for a shared one (or any
// editor when the space allows `members_can_move_out`). Agents cannot move (spine
// `space` authority refuses tokens). The caller passes the membership epoch
// its confirmation showed; if membership changed since, the move is refused
// (409) so "who will see it" is never stale.


export class SpaceMoveError extends CodedStatusError {
  constructor(status: 403 | 404 | 409, code: string, message: string) { super(status, code, message); }
}

type SpaceMeta = { id: string; name: string; kind: SpaceKind; capabilities: Record<string, boolean>; owner_actor_id: string | null };

async function loadSpace(workspaceId: string, spaceId: string): Promise<SpaceMeta | null> {
  const r = await q<SpaceMeta>(
    `SELECT id::text, name, kind, capabilities, owner_actor_id::text FROM spaces
      WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL`,
    [spaceId, workspaceId],
  );
  return r.rows[0] ?? null;
}

/** Who a person would call a member: the built-in System account is
 *  infrastructure, not someone to list or notify (memberCandidates hides it too). */
type MemberRow = { id: string; name: string; type: "human" | "agent"; permission: SpacePermission; ai_write?: AiWrite };

async function members(spaceId: string): Promise<MemberRow[]> {
  const r = await q<MemberRow>(
    `SELECT a.id::text, a.name, a.type, m.permission, CASE WHEN a.type = 'agent' THEN m.ai_write_mode END AS ai_write FROM space_members m JOIN actors a ON a.id = m.actor_id
      WHERE m.space_id = $1 AND a.external_id IS DISTINCT FROM ${SYSTEM_EXTERNAL_ID_SQL} AND a.type <> 'session' ORDER BY a.name, a.id`,
    [spaceId],
  );
  return r.rows.map(({ ai_write, ...row }) => (ai_write ? { ...row, ai_write } : row));
}

export async function membershipEpoch(workspaceId: string): Promise<string> {
  const r = await q<{ e: string }>(`SELECT membership_epoch::text AS e FROM workspaces WHERE id = $1`, [workspaceId]);
  return r.rows[0]?.e ?? "0";
}

/** The note's live+trashed subtree, root first: a trashed descendant moves
 *  too, so it comes back in the note's space. Tag definitions are global and
 *  never move. "Under" is as the space follows the tree (the merged parent
 *  after the cut of a loop two devices' moves made): the same definition the
 *  merge derives spaces with (spine/stampedMerge notesMovedWith), so the move
 *  and every device that takes it put the same notes in the target space.
 *  `parentAfter`: the root's parent after the move (null: detached). */
function movingIds(workspaceId: string, nodeId: string, parentAfter: string | null): Promise<string[]> {
  return notesMovedWith(workspaceId, nodeId, parentAfter);
}

async function sourceAuthority(actor: ActorCtx, from: SpaceMeta): Promise<void> {
  // Changing a note's space changes who reads it and what reaches the website: never a temporary session's (spine/authority.ts assertKeepsReaders).
  // Asked first, so the answer is the session's rule, not whichever space permission it happens to lack.
  assertKeepsReaders(actor);
  if (from.kind === "shared" && from.capabilities.members_can_move_out) {
    await assertAuthority(actor, { kind: "space", spaceId: from.id, need: "write" });
  } else {
    await assertAuthority(actor, { kind: "space", spaceId: from.id, need: "manage" });
  }
}

/** What moving `nodeId` to `toSpaceId` would do, for the confirmation. */
export async function previewMove(authenticated: ActorCtx, workspaceId: string, nodeId: string, toSpaceId: string): Promise<MovePreview> {
  const actor = await resolveCurrentActor(authenticated, workspaceId);
  if (!(await canReadNode(actor, nodeId))) throw new SpaceMoveError(404, "not_found", "node not found");
  const node = (await q<{ space_id: string | null; node_type: string }>(
    `SELECT space_id::text, node_type FROM content_nodes WHERE id = $1 AND workspace_id = $2 AND ${liveNodeSql()}`,
    [nodeId, workspaceId])).rows[0];
  if (!node || isTag(node) || !node.space_id) throw new SpaceMoveError(409, "not_movable", "tags are global and have no space");
  const from = await loadSpace(workspaceId, node.space_id);
  const to = await loadSpace(workspaceId, toSpaceId);
  if (!from || !to) throw new SpaceMoveError(404, "not_found", "space not found");
  // The preview names who is in the target space: only for someone who could
  // make this move (editor there, and allowed to move the note out of its
  // space). A space you cannot move into reads as not found.
  try {
    await assertAuthority(actor, { kind: "space", spaceId: to.id, need: "write" });
  } catch (error) {
    if (error instanceof AuthorityError) throw new SpaceMoveError(404, "not_found", "space not found");
    throw error;
  }
  await sourceAuthority(actor, from);
  await assertAuthority(actor, { kind: "node", nodeId, op: "write_node" });
  const [fromMembers, toMembers] = [await members(from.id), await members(to.id)];
  const fromIds = new Set(fromMembers.map((m) => m.id));
  const toIds = new Set(toMembers.map((m) => m.id));
  const ids = await movingIds(workspaceId, nodeId, null);
  // A title is told only of a note the caller may read; trashed ones go along, so they are not left out.
  const params: unknown[] = [];
  const scope = readableSpaceScopeSql(actor, "n", params);
  const told = await db.selectFrom("content_nodes as n").select(["n.id", "n.title", "n.deleted_at"])
    .where("n.workspace_id", "=", workspaceId).where("n.id", "in", ids).where(numberedSql<boolean>(scope, params)).execute();
  const titles = new Map(told.map((n) => [n.id, { title: n.title, trashed: n.deleted_at !== null }]));
  return {
    node_id: nodeId,
    from: { id: from.id, name: from.name, kind: from.kind },
    to: { id: to.id, name: to.name, kind: to.kind },
    notes: ids.length,
    moved: ids.map((id) => ({ id, ...(titles.get(id) ?? { title: "", trashed: false }) })),
    gain: toMembers.filter((m) => !fromIds.has(m.id)).map(({ id, name, type }) => ({ id, name, type })),
    lose: fromMembers.filter((m) => !toIds.has(m.id)).map(({ id, name, type }) => ({ id, name, type })),
    membership_epoch: await membershipEpoch(workspaceId),
  };
}

/** Move `nodeId` and its subtree to `toSpaceId`. `expectedEpoch` is the
 *  membership epoch the caller's confirmation showed (null skips the check,
 *  for undo). Returns the number of notes moved. */
export async function moveToSpace(
  authenticated: ActorCtx,
  workspaceId: string,
  nodeId: string,
  toSpaceId: string,
  expectedEpoch: string | null,
  opts: { reattachTo?: string | null; triggeredBy?: string } = {},
): Promise<{ moved: number; from: string; event_id: string }> {
  const result = await withEventTransaction(workspaceId, async () => {
    const actor = await resolveCurrentActor(authenticated, workspaceId);
    if (!(await canReadNode(actor, nodeId))) throw new SpaceMoveError(404, "not_found", "node not found");
    const node = (await q<{ space_id: string | null; parent_id: string | null; node_type: string; title: string }>(
      `SELECT space_id::text, parent_id::text, node_type, title FROM content_nodes
        WHERE id = $1 AND workspace_id = $2 AND ${liveNodeSql()} FOR UPDATE`,
      [nodeId, workspaceId])).rows[0];
    if (!node || isTag(node) || !node.space_id) throw new SpaceMoveError(409, "not_movable", "tags are global and have no space");
    if (node.space_id === toSpaceId) throw new SpaceMoveError(409, "same_space", "the note is already in that space");
    const from = await loadSpace(workspaceId, node.space_id);
    const to = await loadSpace(workspaceId, toSpaceId);
    if (!from || !to) throw new SpaceMoveError(404, "not_found", "space not found");
    if (expectedEpoch !== null && expectedEpoch !== await membershipEpoch(workspaceId)) {
      throw new SpaceMoveError(409, "audience_changed", "who can see these spaces changed since you confirmed; check again");
    }
    await sourceAuthority(actor, from);
    await assertAuthority(actor, { kind: "node", nodeId, op: "write_node" });
    // Keep the parent only when it is in the TARGET space (undo re-attaching).
    let parentAfter: string | null = null;
    const reattach = opts.reattachTo ?? null;
    if (reattach) {
      const p = (await q<{ space_id: string | null }>(
        `SELECT space_id::text FROM content_nodes WHERE id = $1 AND ${liveNodeSql()}`, [reattach])).rows[0];
      if (p && p.space_id === toSpaceId) parentAfter = reattach;
    }
    // counted in the tree as the move leaves it: the root detached (or re-attached), so a loop it is on is opened (review of PR #1907, round 2, point 1)
    const ids = await movingIds(workspaceId, nodeId, parentAfter);
    // A task moving away from the note it is a line of leaves that note first, as "take out of note" does (taskSeam takeLinesOutForMove).
    // Who may write the target space is answered before any note is edited (mutate below asks again): a mover refused there is told so,
    // not that a note is not theirs to edit.
    await assertAuthority(actor, { kind: "space", spaceId: toSpaceId, need: "write" });
    if ((await taskSeam()?.takeLinesOutForMove(actor, workspaceId, ids)) === "refused") {
      throw new SpaceMoveError(403, "task_line_note_not_writable", "this task is a line of a note you cannot edit, so it was not moved");
    }
    let eventId = "";
    await mutate({
      actor,
      workspaceId,
      authority: { kind: "space", spaceId: toSpaceId, need: "write" },
      affectsMembership: true,
      event: {
        type: "NODE_MOVED_SPACE",
        targetType: "node",
        targetId: nodeId,
        payload: { title: node.title, from_space_id: from.id, to_space_id: toSpaceId, notes: ids.length },
        txMeta: {
          inverse_op: "node.moved_space",
          prev_field_values: { space_id: from.id, parent_id: node.parent_id },
          ui_context: "space.move",
          ...(opts.triggeredBy ? { restored_from: opts.triggeredBy } : {}),
        },
      },
      apply: async ({ eventId: id }) => {
        eventId = id;
        await q(`UPDATE content_nodes SET parent_id = $2, updated_at = now() WHERE id = $1`, [nodeId, parentAfter]);
        await placeInSpace(workspaceId, ids, toSpaceId, nodeId);
        // One observation per moved descendant, chained to this move: the sync
        // re-ships every node an event targets, so other devices learn each
        // row's new space. Undo moves the whole subtree from the root event;
        // these are skipped by the cascade (no inverse of their own).
        for (const child of ids.slice(1)) {
          await mutate({
            actor, workspaceId,
            authority: { kind: "cascade" },
            affectsMembership: false, // the move's own mutation above bumps, once
            event: { type: "NODE_SPACE_CHANGED", targetType: "node", targetId: child,
              payload: { space_id: toSpaceId, moved_with: nodeId } },
            apply: async () => {},
          });
        }
      },
    });
    // In the move's transaction: modules whose output follows a note's space
    // (the published site) record their follow-up with it.
    await spaceAudienceCommitted({ workspaceId, actor: authenticated });
    return { moved: ids.length, from: from.id, event_id: eventId };
  });
  return result;
}

/**
 * Put `ids` (notes that move together) in `toSpaceId`: their slugs, settled, and their links, resolved again in the new space. `root`: the one note the move
 * wrote (its `updated_at` moves), or null when every note moves because of where it is. Inside a mutate that asserted the move (moveToSpace,
 * namingNotesFollow).
 */
async function placeInSpace(workspaceId: string, ids: readonly string[], toSpaceId: string, root: string | null): Promise<void> {
  // Slugs are unique per space. Every moved note holds `~<id>` while the space changes (in one statement, so a note never holds a slug in a space
  // where it may be another note's), then takes its slug by the rule a node that takes this move by bundle runs too (spine/noteSlugs.ts settleSlugs):
  // this move is the newest write here, so a moved note whose slug a note of the target space holds takes the next free one, and that note keeps its own.
  const movedSlugs = await q<{ id: string; slug: string }>(
    `SELECT id::text, slug FROM content_nodes WHERE id = ANY($1::uuid[]) AND ${liveNodeSql()}`, [ids]);
  const slugs = new Map(movedSlugs.rows.map((row) => [row.id, `~${row.id}`] as const));
  // Only the root is written (its space; migration 218): the notes under it are in the target space because of where they are, so their
  // `updated_at`, a function of their own writes (migration 206 sync_touch_updated_at), stays as it was, on this node as on every node that takes the move.
  await q(
    `UPDATE content_nodes c SET space_id = $2, updated_at = CASE WHEN c.id = $5::uuid THEN now() ELSE c.updated_at END, slug = COALESCE(v.slug, c.slug)
       FROM unnest($1::uuid[]) AS i(id)
       LEFT JOIN unnest($3::uuid[], $4::text[]) AS v(id, slug) ON v.id = i.id
      WHERE c.id = i.id`,
    [ids, toSpaceId, [...slugs.keys()], [...slugs.values()], root]);
  await settleSlugs(workspaceId, movedSlugs.rows);
  await relinkAfterMove(workspaceId, [...ids]);
}

/**
 * A note made here again under an id that notes still name (another device made them under it, and it was deleted for good before they arrived; migration 265:
 * the id stays in their parent column) has them back: they and every note under them take its space, as a note is in its parent's space
 * (content_nodes_check_space, at COMMIT). This is a move to a space like moveToSpace, under the maker's current permissions: they may take each note out of
 * the space it is in (sourceAuthority; the new note's own space the creation checked). Each note moved records a NODE_SPACE_CHANGED chained to the creation
 * (the sync re-ships it), and the workspace's membership_epoch moves (who can read those notes changed). Refused (AuthorityError) before anything is moved,
 * and the creation with it. Call inside the creation's mutate, after its row is in; returns how many notes moved (0: none named it, or all are in its space).
 *   await namingNotesFollow(current, workspaceId, { noteId: id, spaceId });
 */
export async function namingNotesFollow(actor: ActorCtx, workspaceId: string, made: { noteId: string; spaceId: string | null }): Promise<number> {
  if (!made.spaceId) return 0;
  const toSpaceId = made.spaceId;
  // the notes that follow it: the same subtree a move to a space and a received move take (dbRows.ts notesMovedWith), its root (the note itself) left out
  const parent = (await db.selectFrom("content_nodes").select("parent_id").where("id", "=", made.noteId).executeTakeFirst())?.parent_id ?? null;
  const under = (await notesMovedWith(workspaceId, made.noteId, parent)).slice(1);
  if (!under.length) return 0;
  const moving = await db.selectFrom("content_nodes").select(["id", "space_id"])
    .where("id", "in", under).where((eb) => eb.or([eb("space_id", "is", null), eb("space_id", "<>", toSpaceId)]))
    .orderBy("id").execute();
  if (!moving.length) return 0;
  // Who may take each note out of its space, as moveToSpace asks; a space that cannot be read is refused, never skipped. A system job's own write (the
  // task scheduler making a repeating task's next occurrence) holds the system authority its mutate asserted, which no space permission adds to.
  if (!systemJobOf(actor)) {
    for (const fromId of new Set(moving.map((n) => n.space_id))) {
      const from = fromId ? await loadSpace(workspaceId, fromId) : null;
      if (!from) throw new SpaceMoveError(404, "not_found", "space not found");
      await sourceAuthority(actor, from);
    }
  }
  const ids = moving.map((n) => n.id);
  // a task moving away from the note it is a line of leaves that note first, as a move to a space does (taskSeam takeLinesOutForMove); the new note
  // is passed with them as moveToSpace passes its root
  if ((await taskSeam()?.takeLinesOutForMove(actor, workspaceId, [made.noteId, ...ids])) === "refused") {
    throw new SpaceMoveError(403, "task_line_note_not_writable", "this task is a line of a note you cannot edit, so it was not moved");
  }
  for (const [i, id] of ids.entries()) {
    await mutate({
      actor, workspaceId,
      authority: { kind: "cascade" },
      // the first carries the move itself and the epoch; each note's event tells the sync to re-ship it
      affectsMembership: i === 0,
      event: { type: "NODE_SPACE_CHANGED", targetType: "node", targetId: id, payload: { space_id: toSpaceId, moved_with: made.noteId } },
      apply: async () => { if (i === 0) await placeInSpace(workspaceId, ids, toSpaceId, null); },
    });
  }
  // modules whose output follows a note's space (the published site) record their follow-up in this transaction, as after moveToSpace
  await spaceAudienceCommitted({ workspaceId, actor });
  return ids.length;
}

/** [[title]] links resolve within a space: after a move, drop wikilink edges
 *  that now cross spaces and resolve the moved notes' links (out and in) in
 *  their new space. Also what a node runs for the notes whose space a change
 *  bundle changed (services/receivedDerivation.ts): derived edges only. */
export async function relinkAfterMove(workspaceId: string, ids: string[]): Promise<void> {
  await q(
    `DELETE FROM node_edges e
      USING content_nodes s, content_nodes t
      WHERE e.workspace_id = $1 AND e.origin = 'wikilink'
        AND s.id = e.source_node_id AND t.id = e.target_node_id
        AND (e.source_node_id = ANY($2::uuid[]) OR e.target_node_id = ANY($2::uuid[]))
        AND ${notTagNodeSql("t")} AND s.space_id IS DISTINCT FROM t.space_id`,
    [workspaceId, ids]);
  const moved = await q<{ id: string; markdown: string | null }>(
    `SELECT id::text, ${SHOWN_MARKDOWN_OF_CONTENT_NODES} AS markdown FROM content_nodes WHERE id = ANY($1::uuid[]) AND ${liveNodeSql()}`, [ids]);
  await syncWikilinkEdges(workspaceId, moved.rows.map((n) => ({ id: n.id, markdown: n.markdown ?? "" })));
  await relinkTarget(workspaceId, moved.rows.map((n) => n.id));
}

// ── Managing spaces ─────────────────────────────────────────────────────────
//
// Only the workspace owner creates shared spaces, names them, sets their
// capabilities and manages their members (docs/architecture/proposals/
// roles-owner-member-2026-10-22.md decisions 2, 3). A personal space has
// exactly its owner and no one else, and its switches are theirs.

const CAPABILITY_KEYS = ["publish", "backup", "shared_seen", "members_can_move_out"] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number] | `page:${string}`;
/** `page:<feature>` only lists a row on the space's page; no reader or writer changes with it. */
export const isCapabilityKey = (k: string): k is CapabilityKey =>
  (CAPABILITY_KEYS as readonly string[]).includes(k) || /^page:[a-z_]{1,40}$/.test(k);

/** The switch older versions had (「AI 可以讀」). An old app may still send it: `false` takes every AI out of the space, `true`
 *  changes nothing, so what it sends can only narrow who reads. Never stored. */
export const RETIRED_AI_SWITCH = "external_ai";

export async function createSharedSpace(authenticated: ActorCtx, workspaceId: string, name: string, opts: { id?: string } = {}): Promise<{ id: string }> {
  return withEventTransaction(workspaceId, async () => {
    const actor = await resolveCurrentActor(authenticated, workspaceId);
    requirePerson(actor, "space");
    let spaceId = "";
    await mutate({
      actor, workspaceId,
      authority: { kind: "principal_admin" },
      affectsMembership: true,
      event: { type: "SPACE_CREATED", targetType: "space", targetId: (r: { id: string }) => r.id, payload: { name } },
      timing: "after",
      apply: async () => {
        const r = await q<{ id: string }>(
          `INSERT INTO spaces (id, workspace_id, name, kind, capabilities)
           VALUES (COALESCE($3::uuid, gen_random_uuid()), $1, $2, 'shared', '{"publish": false, "backup": true, "shared_seen": false}'::jsonb)
           ON CONFLICT (id) DO NOTHING
           RETURNING id::text`,
          [workspaceId, name, opts.id ?? null],
        );
        if (!r.rows[0]) throw new SpaceMoveError(409, "already_exists", "a space with this id already exists");
        spaceId = r.rows[0].id;
        // The owner reads a shared space only as a member (decision 8): the one
        // who creates it starts in it.
        await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2::uuid, 'edit')`, [spaceId, actor.id]);
        return { id: spaceId };
      },
    });
    return { id: spaceId };
  });
}

export async function updateSpace(
  authenticated: ActorCtx, workspaceId: string, spaceId: string,
  changes: { name?: string; capabilities?: Partial<Record<CapabilityKey | typeof RETIRED_AI_SWITCH, boolean>> },
): Promise<void> {
  let egressSwitched = false;
  await withEventTransaction(workspaceId, async () => {
    const actor = await resolveCurrentActor(authenticated, workspaceId);
    const space = await loadSpace(workspaceId, spaceId);
    if (!space) throw new SpaceMoveError(404, "not_found", "space not found");
    // A personal space's switches belong to its owner alone.
    if (space.kind === "personal" && space.owner_actor_id !== actor.id) throw new SpaceMoveError(404, "not_found", "space not found");
    const { [RETIRED_AI_SWITCH]: oldAiReads, ...wanted } = changes.capabilities ?? {};
    // The site is the workspace owner's (owner 2026-11-14): a member's personal
    // space cannot be switched onto it (switching it off stays allowed). The
    // served set ignores such a space regardless (spaceScope.publishableSpaceNodeIds).
    if (space.kind === "personal" && wanted.publish === true && space.capabilities.publish !== true && !(await isWorkspaceOwner(actor))) {
      throw new SpaceMoveError(403, "owner_only", "only the workspace owner can put a space on the site");
    }
    const name = changes.name === undefined || space.kind !== "personal" ? changes.name : personalSpaceNameToStore(changes.name);
    const caps: Record<string, boolean> = { ...space.capabilities, ...wanted };
    const switched = (key: (typeof CAPABILITY_KEYS)[number]) =>
      wanted[key] !== undefined && (caps[key] === true) !== (space.capabilities[key] === true);
    // publish decides what anonymous readers see: flipping it changes someone's readable set.
    const audienceChanged = switched("publish");
    egressSwitched = audienceChanged || switched("backup");
    await mutate({
      actor, workspaceId,
      authority: { kind: "space", spaceId, need: "manage" },
      affectsMembership: audienceChanged,
      event: { type: "SPACE_UPDATED", targetType: "space", targetId: spaceId,
        payload: { ...(name ? { name } : {}), ...(changes.capabilities ? { capabilities: wanted } : {}) },
        txMeta: { prev_field_values: { name: space.name, capabilities: space.capabilities } } },
      apply: async () => {
        await q(`UPDATE spaces SET name = COALESCE($2, name), capabilities = $3 WHERE id = $1`,
          [spaceId, name ?? null, JSON.stringify(caps)]);
      },
    });
    if (egressSwitched) await spaceAudienceCommitted({ workspaceId, actor: authenticated });
    if (oldAiReads === false && space.kind === "shared") {
      for (const ai of await aiMemberships([spaceId])) await setMember(authenticated, workspaceId, spaceId, ai.actor_id, null);
    }
  });
}

/** Every switch a left member's space loses. */
const ORPHANED_CAPABILITIES = { publish: false, backup: false, shared_seen: false } as const;

/** A removed member's personal space would be left with no owner and no
 *  member, its notes out of every API's reach. It becomes a shared space
 *  nobody is in, named "<name> (left)", with every switch off; the owner sees
 *  it in Settings › Spaces and decides (add someone, or delete it).
 *
 *  Called by services/actors.ts removeActor INSIDE its ACTOR_DELETED
 *  mutation's apply: each space change is a nested SPACE_UPDATED (triggered
 *  by the removal, with prev_field_values like updateSpace), and a space
 *  whose publish or backup was on tells the space-audience hook
 *  in the same transaction, so the website module takes the leaver's pages
 *  off the static host at once (D118). */
export async function orphanPersonalSpace(
  actor: ActorCtx, workspaceId: string, ownerActorId: string, ownerName: string,
): Promise<void> {
  const spaces = await q<{ id: string; name: string; capabilities: Record<string, unknown> }>(
    `SELECT id::text, name, capabilities FROM spaces
      WHERE workspace_id = $1 AND owner_actor_id = $2 AND kind = 'personal' AND deleted_at IS NULL`,
    [workspaceId, ownerActorId]);
  let egressSwitched = false;
  for (const space of spaces.rows) {
    const name = `${ownerName} (left)`;
    const caps = { ...space.capabilities, ...ORPHANED_CAPABILITIES };
    const wasOn = (key: CapabilityKey) => space.capabilities[key] === true;
    const audienceChanged = wasOn("publish");
    egressSwitched ||= audienceChanged || wasOn("backup");
    await mutate({
      actor, workspaceId,
      authority: { kind: "cascade" }, // the removal's principal_admin check covers it
      affectsMembership: audienceChanged,
      event: { type: "SPACE_UPDATED", targetType: "space", targetId: space.id,
        payload: { name, capabilities: ORPHANED_CAPABILITIES, kind: "shared", owner_left: ownerActorId },
        txMeta: { prev_field_values: { name: space.name, capabilities: space.capabilities, kind: "personal", owner_actor_id: ownerActorId } } },
      apply: async () => {
        await q(`UPDATE spaces SET kind = 'shared', owner_actor_id = NULL, name = $2, capabilities = $3 WHERE id = $1`,
          [space.id, name, JSON.stringify(caps)]);
      },
    });
  }
  if (egressSwitched) await spaceAudienceCommitted({ workspaceId, actor });
}

export async function listMembers(authenticated: ActorCtx, workspaceId: string, spaceId: string) {
  const actor = await resolveCurrentActor(authenticated, workspaceId);
  await assertAuthority(actor, { kind: "space", spaceId, need: "read" });
  return members(spaceId);
}

/** Who the owner can add to a shared space: the workspace's people and its
 *  agents (an agent's tokens reach the spaces the agent belongs to). Names
 *  only; the full roster with tokens stays owner-only. */
export async function memberCandidates(authenticated: ActorCtx, workspaceId: string, spaceId: string) {
  const actor = await resolveCurrentActor(authenticated, workspaceId);
  await assertAuthority(actor, { kind: "space", spaceId, need: "manage" });
  const r = await q<{ id: string; name: string; type: string }>(
    `SELECT id::text, name, type FROM actors
      WHERE workspace_id = $1 AND external_id IS DISTINCT FROM ${SYSTEM_EXTERNAL_ID_SQL} AND type <> 'session' ORDER BY type DESC, name, id`, [workspaceId]);
  return r.rows;
}

/** What an AI member's changes to this space's notes do (spine/aiWrite.ts): wait to be accepted, or go straight in. */
export type AiWrite = "suggest" | "apply";

/** Set (permission) or remove (null) a member. `aiWrite` is an AI member's way of writing here; without it the member keeps
 *  the one it has, a new one only suggests, and one who may not edit is put back to suggesting, so that giving the right to
 *  edit again never brings direct writing back by itself. */
export async function setMember(
  authenticated: ActorCtx, workspaceId: string, spaceId: string, memberId: string, permission: StoredSpacePermission | null,
  aiWrite?: AiWrite,
): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    const actor = await resolveCurrentActor(authenticated, workspaceId);
    const space = await loadSpace(workspaceId, spaceId);
    if (!space) throw new SpaceMoveError(404, "not_found", "space not found");
    if (space.kind === "personal") throw new SpaceMoveError(409, "personal_space", "a personal space has only its owner");
    if (space.kind === "system") throw new SpaceMoveError(409, "system_space", "the system space has no members to manage");
    const target = (await q<{ id: string; type: string }>(`SELECT id::text, type FROM actors WHERE id::text = $1 AND workspace_id = $2`, [memberId, workspaceId])).rows[0];
    if (!target) throw new SpaceMoveError(404, "not_found", "member not found");
    if (aiWrite !== undefined && target.type !== "agent") throw new SpaceMoveError(409, "not_an_ai", "only an AI has a way of writing");
    const stored = (await q<{ permission: StoredSpacePermission; ai_write_mode: AiWrite }>(
      `SELECT permission, ai_write_mode FROM space_members WHERE space_id = $1 AND actor_id::text = $2`, [spaceId, memberId])).rows[0];
    const previous = stored?.permission ?? null;
    // only a member who may edit writes any way but suggesting; the two columns are one unit between nodes, so this holds after a merge
    const nextAiWrite: AiWrite = permission === "edit" ? aiWrite ?? stored?.ai_write_mode ?? "suggest" : "suggest";
    await mutate({
      actor, workspaceId,
      authority: { kind: "space", spaceId, need: "manage" },
      affectsMembership: true,
      event: { type: "SPACE_MEMBER_SET", targetType: "space", targetId: spaceId,
        payload: { actor_id: memberId, permission, previous_permission: previous,
          ...(target.type === "agent" ? { ai_write: nextAiWrite, previous_ai_write: stored?.ai_write_mode ?? null } : {}) } },
      apply: async () => {
        if (permission === null) await q(`DELETE FROM space_members WHERE space_id = $1 AND actor_id::text = $2`, [spaceId, memberId]);
        else await q(`INSERT INTO space_members (space_id, actor_id, permission, ai_write_mode) VALUES ($1, $2::uuid, $3, $4)
                      ON CONFLICT (space_id, actor_id) DO UPDATE SET permission = EXCLUDED.permission, ai_write_mode = EXCLUDED.ai_write_mode`,
          [spaceId, memberId, permission, nextAiWrite]);
      },
    });
  });
}

/** Every id of `ids` is among `of`. */
const isSubsetOf = (ids: readonly string[], of: readonly string[]) => { const among = new Set(of); return ids.every((id) => among.has(id)); };

async function deletableSpace(actor: ActorCtx, workspaceId: string, spaceId: string): Promise<SpaceMeta> {
  // A temporary session must not be able to tell a space it cannot read from one that is not there. (A member keeps the 403 they have always had.)
  if (isTemporarySessionActor(actor)) {
    const access = await spaceAccess(actor, spaceId);
    if (!access || (!access.read && !access.manage)) throw new SpaceMoveError(404, "not_found", "space not found");
  }
  const space = await loadSpace(workspaceId, spaceId);
  if (!space) throw new SpaceMoveError(404, "not_found", "space not found");
  if (space.kind !== "shared") throw new SpaceMoveError(409, "not_deletable", "only a shared space can be deleted");
  const isDefault = (await q(`SELECT 1 FROM spaces WHERE id = $1 AND is_default`, [spaceId])).rows.length > 0;
  if (isDefault) throw new SpaceMoveError(409, "default_space", "the default space cannot be deleted");
  await assertAuthority(actor, { kind: "space", spaceId, need: "manage" });
  return space;
}

async function personalSpaceOf(workspaceId: string, actor: ActorCtx): Promise<string | null> {
  const r = await q<{ id: string }>(
    `SELECT id::text FROM spaces WHERE workspace_id = $1 AND kind = 'personal' AND owner_actor_id::text = $2 AND deleted_at IS NULL`,
    [workspaceId, actor.id]);
  return r.rows[0]?.id ?? null;
}

async function spaceContents(workspaceId: string, spaceId: string) {
  const live = await q<{ n: string }>(
    `SELECT count(*)::text AS n FROM content_nodes
      WHERE workspace_id = $1 AND space_id = $2 AND ${liveNodeSql()} AND ${notTagNodeSql()}`,
    [workspaceId, spaceId]);
  const deleted = await q<{ id: string; title: string; task: boolean }>(
    `SELECT n.id::text, n.title,
            ${hasTaskRefSql("n")} AS task
       FROM content_nodes n
      WHERE n.workspace_id = $1 AND n.space_id = $2 AND n.deleted_at IS NOT NULL AND ${notTagNodeSql("n")}
      ORDER BY n.deleted_at, n.id`,
    [workspaceId, spaceId]);
  // Subscriptions are settings in a table (migration 145); deleting the space would
  // leave them fetching into nowhere, so like live notes they must be moved or cancelled first.
  const subscriptions = await q<{ n: string }>(
    `SELECT count(*)::text AS n FROM rss_subscriptions WHERE workspace_id = $1 AND space_id = $2`,
    [workspaceId, spaceId]);
  return { live: Number(live.rows[0]?.n ?? 0), subscriptions: Number(subscriptions.rows[0]?.n ?? 0), deleted: deleted.rows };
}

/** What deleting `spaceId` would meet (SpaceDeletePreview), with the same
 *  checks as deleteSpace: the owner. */
export async function previewSpaceDelete(authenticated: ActorCtx, workspaceId: string, spaceId: string): Promise<SpaceDeletePreview> {
  return withEventTransaction(workspaceId, async () => {
    const actor = await resolveCurrentActor(authenticated, workspaceId);
    await deletableSpace(actor, workspaceId, spaceId);
    const contents = await spaceContents(workspaceId, spaceId);
    return {
      live_notes: contents.live,
      subscriptions: contents.subscriptions,
      deleted_notes: contents.deleted.filter((row) => !row.task).map(({ id, title }) => ({ id, title })),
      deleted_count: contents.deleted.length,
      deleted_ids: contents.deleted.map((row) => row.id),
      can_move_to_personal: (await personalSpaceOf(workspaceId, actor)) !== null,
    };
  });
}

/** Delete a shared space with no live notes. Its deleted notes, if any, need
 *  `deletedNotes`: "purge" deletes them for good first (NODES_PURGED, the
 *  same erasure as History's 永久刪除), "move" moves them to the deleter's
 *  personal space, still deleted and restorable from History. Then
 *  SPACE_DELETED. "move" is one transaction; "purge" is one transaction per batch of notes (nodeTrash.ts purgeSpaceDeletedBatch), the last
 *  batch with SPACE_DELETED, and every transaction checks everything again as the first did (a refusal after some batches leaves those notes gone
 *  for good, the rest still deleted and the space there). A delete stopped half way (the process killed, the request lost) is finished by the
 *  same delete again: `expectedDeletedIds` refuses only a deleted note it does not name, so the confirmation that started it still holds.
 *  `afterBatch`: called after each batch that left notes to go has committed (tests stop the process there). Needs the owner.
 *  Throws SpaceMoveError 409 not_empty (live notes), has_subscriptions (RSS feeds), deleted_notes
 *  (deleted notes and no choice), plan_changed ("purge" while a deleted note of the space is not among
 *  `expectedDeletedIds`), no_personal_space ("move" by someone
 *  without one), not_deletable / default_space, 404 not_found. */
export async function deleteSpace(
  authenticated: ActorCtx, workspaceId: string, spaceId: string,
  opts: { deletedNotes?: DeletedNotesChoice; expectedDeletedIds?: readonly string[]; batchNotes?: number; afterBatch?: (batch: number) => Promise<void> } = {},
): Promise<{ purged: number; moved: number }> {
  let purged = 0;
  for (let batch = 1; ; batch++) {
    const step = await deleteSpaceStep(authenticated, workspaceId, spaceId, opts, purged);
    purged += step.purged;
    if (step.done) return { purged, moved: step.moved };
    await opts.afterBatch?.(batch);
  }
}

/** One transaction of deleteSpace: the checks, then a batch of the purge that leaves notes to go (done: false), or the last batch, the move or nothing,
 *  and SPACE_DELETED (done: true). `purgedBefore`: notes the earlier batches of this delete purged (the event's count; and a batch after one goes on
 *  until the space has no deleted note, also one the trash holds only by its view). */
async function deleteSpaceStep(
  authenticated: ActorCtx, workspaceId: string, spaceId: string,
  opts: { deletedNotes?: DeletedNotesChoice; expectedDeletedIds?: readonly string[]; batchNotes?: number }, purgedBefore: number,
): Promise<{ done: boolean; purged: number; moved: number }> {
  return withEventTransaction(workspaceId, async () => {
    const actor = await resolveCurrentActor(authenticated, workspaceId);
    const space = await deletableSpace(actor, workspaceId, spaceId);
    const contents = await spaceContents(workspaceId, spaceId);
    if (contents.live > 0) {
      throw new SpaceMoveError(409, "not_empty", "move or delete the notes in this space first");
    }
    if (contents.subscriptions > 0) {
      throw new SpaceMoveError(409, "has_subscriptions", "move the feeds in this space elsewhere or unsubscribe first");
    }
    let purged = 0;
    let moved = 0;
    let movedTo: string | null = null;
    // `purgedBefore > 0`: a later batch goes on while only notes the trash holds by its view are left (not in contents.deleted). purgeGroups puts each
    // with the note it is in the trash with, so this does not happen today; the clause keeps such a note from being left in a deleted space if it did.
    if (contents.deleted.length > 0 || (opts.deletedNotes === "purge" && purgedBefore > 0)) {
      if (!opts.deletedNotes) {
        throw new SpaceMoveError(409, "deleted_notes", "choose what happens to the space's deleted notes");
      }
      if (opts.deletedNotes === "purge") {
        // Nothing the person did not see goes for good (SpaceDeletePreview.deleted_ids); one they saw that is gone already (an earlier batch) is no change.
        if (opts.expectedDeletedIds !== undefined && !isSubsetOf(contents.deleted.map((row) => row.id), opts.expectedDeletedIds)) {
          throw new SpaceMoveError(409, "plan_changed", "the space's deleted notes changed since the confirmation; check again");
        }
        const batch = await purgeSpaceDeletedBatch(actor, workspaceId, spaceId, opts.batchNotes ? { notes: opts.batchNotes } : {});
        if (batch.left > 0) return { done: false, purged: batch.purged, moved: 0 };
        purged = batch.purged;
      } else {
        movedTo = await personalSpaceOf(workspaceId, actor);
        if (!movedTo) throw new SpaceMoveError(409, "no_personal_space", "you have no personal space to move them to");
        // Every row moves (a deleted subtree stays whole: content_nodes_check_space);
        // slugs are unique among live notes only, so none clashes. Restoring
        // one later finds it a free slug there (nodeTrash.ts markLive).
        const r = await q(
          `UPDATE content_nodes SET space_id = $3 WHERE workspace_id = $1 AND space_id = $2 AND deleted_at IS NOT NULL`,
          [workspaceId, spaceId, movedTo]);
        moved = r.rowCount ?? 0;
      }
    }
    const purgedInAll = purgedBefore + purged;
    await mutate({
      actor, workspaceId,
      authority: { kind: "space", spaceId, need: "manage" },
      affectsMembership: true,
      event: {
        type: "SPACE_DELETED", targetType: "space", targetId: spaceId,
        payload: {
          name: space.name,
          ...(purgedInAll > 0 ? { deleted_notes: "purged", purged: purgedInAll } : {}),
          ...(moved > 0 ? { deleted_notes: "moved", moved, moved_to_space_id: movedTo } : {}),
        },
      },
      apply: async () => { await q(`UPDATE spaces SET deleted_at = now() WHERE id = $1`, [spaceId]); },
    });
    return { done: true, purged, moved };
  });
}
