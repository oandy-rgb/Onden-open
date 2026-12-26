// What a reader may see, asked three ways that must agree: the set of node ids
// (readPolicy.readableNodeIdSet / readableTrashedNodeIds), the SQL predicate that
// list queries push down (readableScopeSql), and the one-node questions (canReadNode,
// canReadRetainedNode, canSeeTag). Plus spaceAccess for an agent session's token, the
// access explanation, and the idempotency replay error. Added after mutation testing
// (docs/archive/research/mutation-2026-10-24.md) showed the live / trashed / retained switch,
// the default lifecycle and the session token's edit condition could change unnoticed. Also: managing, temporary sessions, deleted spaces, batch and tag
// reads, the website, and what a copy or a change bundle carries, each with its own workspaces.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { pool, q } from "../db.js";
import { canReadNode, canReadRetainedNode, canSeeTag, readableNodeIdSet, readableScopeSql, readableTrashedNodeIds, restrictRowsToScope,
  bundleScopeFor, liveReadableTags, readableAmong, readableSpaceScopeSql, snapshotScope, snapshotScopeFor } from "../services/readPolicy.js";
import { canWriteSomewhere, filterByCapability, hiddenTagIds, publishableSpaceNodeIds, spaceCanRead, spaceCanWrite, spaceReadableNodeIds, spaceWritable } from "../spine/spaceScope.js";
import { explainAccess, spaceAccess, workspaceOwnerSql, writableSpaceIds, type AgentAccessFacts } from "../spine/spaceAccess.js";
import { IdempotentReplay } from "../spine/idempotency.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { deleteWorkspaceActors, setWorkspaceOwner } from "./helpers/setOwner.js";
import { markAsTask } from "./helpers/taskRef.js";
import { newNote, newPerson, newWorkspace, standardWorld, type Person } from "./helpers/sessionWorld.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDb)("the read rule, asked as a set, as SQL and one node at a time", () => {
  let ws = "";
  let owner: ActorCtx, editor: ActorCtx, viewer: ActorCtx, stranger: ActorCtx, readAgent: ActorCtx, writeAgent: ActorCtx;
  let note = "", trashed = "", closedNote = "", closedTrashed = "", tag = "", trashedTag = "";
  let closedSpace = "";

  const insert = async (title: string, type: "content" | "class_tag", trashedAt: Date | null = null) =>
    (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, tag_color, deleted_at)
       VALUES ($1,'manual',$2,$3,$4,'',$5,$6) RETURNING id::text`,
      [ws, type, `${title} ${randomUUID().slice(0, 6)}`, randomUUID(), type === "class_tag" ? "#888" : null, trashedAt])).rows[0]!.id;
  const sqlIds = async (actor: ActorCtx | null) => {
    const params: unknown[] = [ws];
    const where = readableScopeSql(actor, "n", params);
    return new Set((await q<{ id: string }>(`SELECT n.id::text FROM content_nodes n WHERE n.workspace_id = $1 AND ${where}`, params)).rows.map((r) => r.id));
  };
  const mine = (ids: Set<string>) => new Set([note, trashed, closedNote, closedTrashed, tag, trashedTag].filter((id) => ids.has(id)));

  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Space read rules', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(ws, { id: "", name: "owner", role: "admin", type: "human" });
    editor = await persistActor(ws, { id: "", name: "editor", role: "editor", type: "human" });
    viewer = await persistActor(ws, { id: "", name: "viewer", role: "viewer", type: "human" });
    stranger = await persistActor(ws, { id: "", name: "stranger", role: "editor", type: "human" });
    readAgent = await persistActor(ws, { id: "", name: "read agent", role: "editor", type: "agent", tokenScope: { tokenId: "", allowedTools: null, access: "read", writeMode: "apply", expiresAt: null } });
    writeAgent = await persistActor(ws, { id: "", name: "write agent", role: "editor", type: "agent", tokenScope: { tokenId: "", allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } });
    await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": true}'::jsonb WHERE workspace_id = $1 AND is_default`, [ws]);
    // a shared space only the owner is in
    closedSpace = await makeSpace(ws, "closed", [{ id: owner.id, permission: "edit" }]);
    note = await insert("note", "content");
    trashed = await insert("trashed", "content", new Date());
    closedNote = await insert("closed note", "content");
    closedTrashed = await insert("closed trashed", "content", new Date());
    await putInSpace(closedNote, closedSpace);
    await putInSpace(closedTrashed, closedSpace);
    tag = await insert("tag", "class_tag");
    trashedTag = await insert("trashed tag", "class_tag", new Date());
    // `stranger` has left the default space: a member of nothing
    await q(`DELETE FROM space_members WHERE actor_id = $1 AND space_id IN (SELECT id FROM spaces WHERE workspace_id = $2 AND is_default)`, [stranger.id, ws]);
  });
  afterAll(async () => {
    if (ws) {
      await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
      await deleteWorkspaceActors(ws);
    }
  });

  it("live ids: members see live notes and every live tag, never a trashed row or a closed space", async () => {
    for (const who of [editor, viewer, readAgent, writeAgent]) {
      expect(mine(await readableNodeIdSet(who, ws)), who.name).toEqual(new Set([note, tag]));
    }
    expect(mine(await readableNodeIdSet(owner, ws))).toEqual(new Set([note, closedNote, tag]));
    // a member of no space still reads tag definitions, which belong to no space
    expect(mine(await readableNodeIdSet(stranger, ws))).toEqual(new Set([tag]));
    expect(mine(await readableNodeIdSet(null, ws))).toEqual(new Set([tag]));
  });

  it("trashed ids: only trashed rows, by the same space rule", async () => {
    expect(mine(await readableTrashedNodeIds(editor, ws))).toEqual(new Set([trashed, trashedTag]));
    expect(mine(await readableTrashedNodeIds(owner, ws))).toEqual(new Set([trashed, closedTrashed, trashedTag]));
    expect(mine(await readableTrashedNodeIds(stranger, ws))).toEqual(new Set([trashedTag]));
  });

  it("spaceReadableNodeIds: 'live' leaves out the trash; 'any' is both", async () => {
    expect(mine(await spaceReadableNodeIds(editor, ws, "live"))).toEqual(new Set([note, tag]));
    expect(mine(await spaceReadableNodeIds(editor, ws, "live"))).toEqual(new Set([note, tag]));
    expect(mine(await spaceReadableNodeIds(editor, ws, "trashed"))).toEqual(new Set([trashed, trashedTag]));
    expect(mine(await spaceReadableNodeIds(editor, ws, "any"))).toEqual(new Set([note, trashed, tag, trashedTag]));
    expect(mine(await spaceReadableNodeIds(owner, ws, "any"))).toEqual(new Set([note, trashed, closedNote, closedTrashed, tag, trashedTag]));
  });

  it("the pushed-down SQL predicate returns what the id set does, for every kind of reader", async () => {
    for (const who of [owner, editor, viewer, stranger, readAgent, writeAgent, null]) {
      expect(await sqlIds(who), who?.name ?? "nobody").toEqual(await readableNodeIdSet(who, ws));
    }
  });

  it("one node at a time: canReadNode is live only, canReadRetainedNode includes the trash, neither crosses a closed space", async () => {
    expect(await canReadNode(editor, note)).toBe(true);
    expect(await canReadNode(editor, trashed)).toBe(false);
    expect(await canReadRetainedNode(editor, note)).toBe(true);
    expect(await canReadRetainedNode(editor, trashed)).toBe(true);
    expect(await canReadNode(editor, closedNote)).toBe(false);
    expect(await canReadRetainedNode(editor, closedNote)).toBe(false);
    expect(await canReadRetainedNode(editor, closedTrashed)).toBe(false);
    expect(await canReadRetainedNode(owner, closedTrashed)).toBe(true);
    // a purged or never-existing row is denied, not an error
    expect(await canReadNode(editor, randomUUID())).toBe(false);
    expect(await canReadRetainedNode(owner, randomUUID())).toBe(false);
  });

  it("canSeeTag: a live definition, by anyone in the workspace; a trashed one is gone", async () => {
    for (const who of [owner, editor, viewer, readAgent]) expect(await canSeeTag(who, tag), who.name).toBe(true);
    expect(await canSeeTag(editor, trashedTag)).toBe(false);
    expect(await canSeeTag(owner, trashedTag)).toBe(false);
    expect(await canSeeTag(editor, randomUUID())).toBe(false);
  });

  it("spaceCanRead / spaceCanWrite / spaceWritable follow the same lifecycle and the permission", async () => {
    expect(await spaceCanRead(editor, trashed, "live")).toBe(false);
    expect(await spaceCanRead(editor, trashed, "retained")).toBe(true);
    expect(await spaceCanRead(null, note, "live")).toBe(false);
    expect(await spaceCanWrite(editor, note, "live")).toBe(true);
    expect(await spaceCanWrite(viewer, note, "live")).toBe(false);
    expect(await spaceCanWrite(editor, trashed, "live")).toBe(false);
    expect(await spaceCanWrite(editor, trashed, "retained")).toBe(true);
    expect(await spaceCanWrite(editor, tag, "live")).toBe(false); // a tag definition is in no space
    expect(await spaceCanWrite(readAgent, note, "live")).toBe(false);
    expect(await spaceCanWrite(writeAgent, note, "live")).toBe(true);
    const defaultSpace = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;
    expect(await spaceWritable(editor, defaultSpace)).toBe(true);
    expect(await spaceWritable(viewer, defaultSpace)).toBe(false);
    expect(await spaceWritable(editor, closedSpace)).toBe(false);
    expect(await spaceWritable(editor, randomUUID())).toBe(false);
  });

  it("restrictRowsToScope keeps every row for no restriction and only allowed rows otherwise", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const id = (r: { id: string }) => r.id;
    expect(restrictRowsToScope(rows, id, null)).toBe(rows);
    expect(restrictRowsToScope(rows, id, new Set(["a", "c"]))).toEqual([{ id: "a" }, { id: "c" }]);
    expect(restrictRowsToScope(rows, id, new Set())).toEqual([]);
  });

  it("workspaceOwnerSql defaults to the aliases a and w, and selects the owner and nobody else", async () => {
    expect(workspaceOwnerSql()).toBe(workspaceOwnerSql("a", "w"));
    const owners = (await q<{ id: string }>(
      `SELECT a.id::text FROM actors a JOIN workspaces w ON w.id = a.workspace_id WHERE w.id = $1 AND ${workspaceOwnerSql()}`, [ws])).rows;
    expect(owners.map((r) => r.id)).toEqual([owner.id]);
  });
});

describe.skipIf(!isTestDb)("an agent session's token reaches one space, for as long as the person who sent it can", () => {
  let ws = "";
  let initiator: ActorCtx, agent: ActorCtx;
  let sessionSpace = "", otherSpace = "";
  let session = "";

  const sessionToken = async (): Promise<ActorCtx> => {
    const tokenId = (await q<{ id: string }>(
      `INSERT INTO agent_tokens (actor_id, token_hash, name, access, expires_at, issued_by, session_id)
       VALUES ($1, $2, 'session', 'write', now() + interval '1 hour', $3, $4) RETURNING id::text`,
      [agent.id, randomBytes(16).toString("hex"), initiator.id, session])).rows[0]!.id;
    return { ...agent, tokenScope: { tokenId, allowedTools: null, access: "write", writeMode: "apply", expiresAt: null, issuedBy: initiator.id, sessionId: session } };
  };
  const setInitiator = (space: string, permission: "view" | "edit" | null) =>
    permission === null
      ? q(`DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2`, [space, initiator.id])
      : q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1,$2,$3) ON CONFLICT (space_id, actor_id) DO UPDATE SET permission = EXCLUDED.permission`, [space, initiator.id, permission]);

  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Session token', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    initiator = await persistActor(ws, { id: "", name: "initiator", role: "admin", type: "human" });
    agent = await persistActor(ws, { id: "", name: "agent", role: "editor", type: "agent", tokenScope: { tokenId: "", allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } });
    sessionSpace = await makeSpace(ws, "session space", [{ id: initiator.id, permission: "edit" }, { id: agent.id, permission: "edit" }]);
    otherSpace = await makeSpace(ws, "other space", [{ id: initiator.id, permission: "edit" }, { id: agent.id, permission: "edit" }]);
    const note = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1,'manual','content','host',$2,'') RETURNING id::text`,
      [ws, randomUUID()])).rows[0]!.id;
    await putInSpace(note, sessionSpace);
    session = (await q<{ id: string }>(
      `INSERT INTO agent_sessions (workspace_id, agent_actor_id, initiator_id, node_id, space_id, anchor_block_id, prompt, deadline_at)
       VALUES ($1,$2,$3,$4,$5,'blk','do it', now() + interval '1 hour') RETURNING id::text`,
      [ws, agent.id, initiator.id, note, sessionSpace])).rows[0]!.id;
  });
  afterAll(async () => {
    if (ws) {
      await q(`DELETE FROM agent_sessions WHERE workspace_id = $1`, [ws]);
      await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
      await deleteWorkspaceActors(ws);
    }
  });

  it("reads and writes the session's space while the sender can edit there", async () => {
    await setInitiator(sessionSpace, "edit");
    const token = await sessionToken();
    expect(await spaceAccess(token, sessionSpace)).toMatchObject({ read: true, write: true, manage: false });
  });

  it("writes only as far as the sender can: a sender who can only view leaves the agent read-only", async () => {
    await setInitiator(sessionSpace, "view");
    const token = await sessionToken();
    expect(await spaceAccess(token, sessionSpace)).toMatchObject({ read: true, write: false });
    await setInitiator(sessionSpace, "edit");
  });

  it("loses the space when the sender is no longer in it", async () => {
    await setInitiator(sessionSpace, null);
    const token = await sessionToken();
    expect(await spaceAccess(token, sessionSpace)).toMatchObject({ read: false, write: false });
    await setInitiator(sessionSpace, "edit");
  });

  it("is closed by its sender leaving, even while somebody else who is in the space has a session open on it", async () => {
    const other = await persistActor(ws, { id: "", name: "other sender", role: "editor", type: "human" });
    await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1,$2,'edit')`, [sessionSpace, other.id]);
    await q(`INSERT INTO agent_sessions (workspace_id, agent_actor_id, initiator_id, node_id, space_id, anchor_block_id, prompt, deadline_at)
             SELECT workspace_id, agent_actor_id, $2, node_id, space_id, 'blk2', 'do it too', deadline_at FROM agent_sessions WHERE id = $1`, [session, other.id]);
    await setInitiator(sessionSpace, null);
    const token = await sessionToken();
    expect(await spaceAccess(token, sessionSpace)).toMatchObject({ read: false, write: false });
    await setInitiator(sessionSpace, "edit");
  });

  it("never reaches another space, though the agent is an editor there and the sender too", async () => {
    await setInitiator(sessionSpace, "edit");
    const token = await sessionToken();
    expect(await spaceAccess(token, otherSpace)).toMatchObject({ read: false, write: false });
    // the same agent without the session limit does reach it
    expect(await spaceAccess(agent, otherSpace)).toMatchObject({ read: true, write: true });
  });
});

describe("explainAccess says why an agent cannot, and only where the gate says no", () => {
  const facts = (over: Partial<AgentAccessFacts> = {}): AgentAccessFacts =>
    ({ liveTokens: 1, writeTokens: 1, externalAi: true, permission: "edit", ...over });
  const open = { read: true, write: true };

  it("gives no reason when the gate lets the agent through", () => {
    expect(explainAccess(facts(), open)).toEqual({ readBlockedBy: null, writeBlockedBy: null });
    // facts that look bad do not matter once the gate has said yes: the explanation never contradicts the rule
    expect(explainAccess(facts({ liveTokens: 0, permission: null, externalAi: false }), open)).toEqual({ readBlockedBy: null, writeBlockedBy: null });
  });

  it("explains a refused read in the order: no token, not a member, external AI off", () => {
    const shut = { read: false, write: false };
    expect(explainAccess(facts({ liveTokens: 0, permission: null, externalAi: false }), shut).readBlockedBy).toBe("no_live_token");
    expect(explainAccess(facts({ permission: null, externalAi: false }), shut).readBlockedBy).toBe("not_member");
    expect(explainAccess(facts({ externalAi: false }), shut).readBlockedBy).toBe("external_ai_off");
    // all three facts fine yet the gate says no: it cannot be explained, and says "not_member"
    expect(explainAccess(facts(), shut).readBlockedBy).toBe("not_member");
  });

  it("a refused read also blocks writing, for the same reason", () => {
    const shut = { read: false, write: false };
    for (const f of [facts({ liveTokens: 0 }), facts({ permission: null }), facts({ externalAi: false })]) {
      const r = explainAccess(f, shut);
      expect(r.writeBlockedBy).toBe(r.readBlockedBy);
    }
  });

  it("explains a refused write where reading works: view-only permission, or only read tokens", () => {
    const readOnly = { read: true, write: false };
    expect(explainAccess(facts({ permission: "view" }), readOnly)).toEqual({ readBlockedBy: null, writeBlockedBy: "view_only" });
    expect(explainAccess(facts({ permission: "view", writeTokens: 0 }), readOnly).writeBlockedBy).toBe("view_only");
    expect(explainAccess(facts({ writeTokens: 0 }), readOnly).writeBlockedBy).toBe("token_read_only");
    // an editor with a write token that the gate still refuses: reported as view_only (unreachable while gate and facts agree)
    expect(explainAccess(facts(), readOnly).writeBlockedBy).toBe("view_only");
  });
});

describe("IdempotentReplay", () => {
  it("names itself, carries the key it replays and has a stable message callers can match", () => {
    const e = new IdempotentReplay("key-1");
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("IdempotentReplay");
    expect(e.message).toBe("idempotent_replay");
    expect(e.key).toBe("key-1");
  });
});

// Own workspaces from here on: nothing below shares the rows above.
const personalSpace = async (actorId: string) =>
  (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE owner_actor_id = $1 AND kind = 'personal'`, [actorId])).rows[0]!.id;
const newTag = async (ws: string, title: string, extra: { parent?: string; trashed?: boolean; reserved?: string } = {}) =>
  (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes(workspace_id, source_type, node_type, title, slug, markdown, parent_id, deleted_at, reserved_key)
     VALUES($1,'manual','class_tag',$2,$3,'',$4,$5,$6) RETURNING id::text`,
    [ws, `${title}-${randomUUID().slice(0, 6)}`, randomUUID(), extra.parent ?? null, extra.trashed ? new Date() : null, extra.reserved ?? null])).rows[0]!.id;
const tagNote = async (nodeId: string, tagId: string) => { await seedQ(`INSERT INTO node_tags(node_id, tag_id) VALUES($1,$2)`, [nodeId, tagId]); };
const trash = async (nodeId: string) => { await seedQ(`UPDATE content_nodes SET deleted_at = now() WHERE id = $1`, [nodeId]); };
const botIn = async (ws: string) =>
  (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type) VALUES ($1,'bot','agent') RETURNING id::text`, [ws])).rows[0]!.id;
/** A temporary session opened by `openedBy` on `spaceId`, as the rows stand (the service that opens one is participantSessions.integration.test.ts). */
const sessionOn = async (ws: string, openedBy: string, spaceId: string, permission: "view" | "edit" = "edit"): Promise<ActorCtx> => {
  const id = (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type) VALUES ($1,'','session') RETURNING id::text`, [ws])).rows[0]!.id;
  await seedQ(`INSERT INTO participant_sessions (workspace_id, actor_id, opened_by, credential_hash, expires_at, max_requests, max_bytes)
               VALUES ($1,$2,$3,$4, now() + interval '1 hour', 10, 10)`, [ws, id, openedBy, randomUUID()]);
  await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1,$2,$3)`, [spaceId, id, permission]);
  return { id, name: "", type: "session", sessionScope: { sessionId: randomUUID(), openedBy, expiresAt: new Date(Date.now() + 3600_000) } };
};

describe.skipIf(!isTestDb)("who manages a space", () => {
  it("a delegated token never does, not even held by the workspace owner, on a shared or the owner's personal space", async () => {
    const { owner, spaceA } = await standardWorld("mra-manage");
    const own = await personalSpace(owner.id);
    expect((await spaceAccess(owner.ctx, spaceA))!.manage).toBe(true);
    expect((await spaceAccess(owner.ctx, own))!.manage).toBe(true);
    const held: ActorCtx = { ...owner.ctx, tokenScope: { tokenId: randomUUID(), allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } };
    expect((await spaceAccess(held, spaceA))!.manage).toBe(false);
    expect((await spaceAccess(held, own))!.manage).toBe(false);
  });

  it("being recorded as the maker of a shared space does not make a member manage it", async () => {
    const { member, spaceA } = await standardWorld("mra-maker");
    await q(`UPDATE spaces SET owner_actor_id = $2 WHERE id = $1`, [spaceA, member.id]);
    expect((await spaceAccess(member.ctx, spaceA))!.manage).toBe(false);
  });

  it("an owner of one workspace has nothing in another one's spaces", async () => {
    const here = await standardWorld("mra-ws-a");
    const there = await standardWorld("mra-ws-b");
    expect(await spaceAccess(there.owner.ctx, here.spaceA)).toBeNull();
  });
});

describe.skipIf(!isTestDb)("a temporary session is never wider than the person who opened it", () => {
  let ws = "", a = "", note = "";
  let opener: Person, another: Person;
  const setMember = async (id: string, permission: "view" | "edit" | null) => {
    await q(`DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2`, [a, id]);
    if (permission) await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1,$2,$3)`, [a, id, permission]);
  };

  beforeAll(async () => {
    ws = await newWorkspace("mra-temporary");
    opener = await newPerson(ws, "Opener");
    another = await newPerson(ws, "Another");
    a = await makeSpace(ws, "a", [{ id: another.id, permission: "edit" }]);
    note = await newNote(ws, "n", a);
  });

  it("when the opener is gone from the space, so is the session, whoever else opened a session there", async () => {
    await setMember(opener.id, null);
    const session = await sessionOn(ws, opener.id, a);
    await sessionOn(ws, another.id, a); // somebody who IS still a member opened one too
    expect(await spaceAccess(session, a)).toEqual({ read: false, write: false, manage: false });
    expect(await spaceCanRead(session, note, "live")).toBe(false);
  });

  it("an opener who may only view makes it a viewer, however many others edit there", async () => {
    await setMember(opener.id, "view");
    const session = await sessionOn(ws, opener.id, a);
    expect(await spaceAccess(session, a)).toEqual({ read: true, write: false, manage: false });
    expect(await spaceCanWrite(session, note, "live")).toBe(false);
  });

  it("the session is as wide as its opener while the opener edits there", async () => {
    await setMember(opener.id, "edit");
    const session = await sessionOn(ws, opener.id, a);
    expect(await spaceAccess(session, a)).toEqual({ read: true, write: true, manage: false });
  });
});

describe.skipIf(!isTestDb)("writing and deleted things", () => {
  it("a task of a note in the trash is neither read nor written as a live note", async () => {
    const { ws, member, spaceA } = await standardWorld("mra-trash-task");
    const host = await newNote(ws, "host", spaceA);
    const task = await newNote(ws, "task", spaceA);
    await seedQ(`UPDATE content_nodes SET parent_id = $2 WHERE id = $1`, [task, host]);
    await markAsTask(ws, task);
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value) VALUES ($1, $2, '_task_status', '"todo"'::jsonb)`, [ws, task]);
    expect(await spaceCanRead(member.ctx, task, "live")).toBe(true);
    await trash(host);
    expect(await spaceCanRead(member.ctx, task, "live")).toBe(false);
    expect(await spaceCanWrite(member.ctx, task, "live")).toBe(false);
    expect((await spaceReadableNodeIds(member.ctx, ws, "live")).has(task)).toBe(false);
    expect(await readableAmong(member.ctx, ws, [task])).toEqual(new Set());
  });

  it("a deleted space is read and written by nobody, live or trashed; the trash of a live space stays readable", async () => {
    const { ws, member, spaceA } = await standardWorld("mra-deleted-space");
    const doomed = await makeSpace(ws, "doomed", [{ id: member.id }]);
    const note = await newNote(ws, "n", doomed);
    const binned = await newNote(ws, "binned", doomed);
    const kept = await newNote(ws, "kept", spaceA);
    await trash(binned);
    await trash(kept);
    const trashSeen = async () => {
      const ids = await readableTrashedNodeIds(member.ctx, ws);
      return [ids.has(binned), ids.has(kept), await canReadRetainedNode(member.ctx, binned), await canReadRetainedNode(member.ctx, kept)];
    };
    expect(await trashSeen()).toEqual([true, true, true, true]);
    expect(await spaceCanWrite(member.ctx, note, "live")).toBe(true);
    await q(`UPDATE spaces SET deleted_at = now() WHERE id = $1`, [doomed]);
    expect(await trashSeen()).toEqual([false, true, false, true]);
    expect(await spaceAccess(member.ctx, doomed)).toBeNull();
    expect(await spaceCanRead(member.ctx, note, "live")).toBe(false);
    expect(await spaceCanWrite(member.ctx, note, "live")).toBe(false);
    expect(await spaceWritable(member.ctx, doomed)).toBe(false);
    expect((await writableSpaceIds(member.ctx)).includes(doomed)).toBe(false);
  });

  it("someone with no space to write cannot write anywhere; one space to edit is enough", async () => {
    const ws = await newWorkspace("mra-nowhere");
    const bot: ActorCtx = { id: await botIn(ws), name: "bot", type: "agent" };
    expect(await canWriteSomewhere(bot)).toBe(false);
    await makeSpace(ws, "one", [{ id: bot.id }]);
    expect(await canWriteSomewhere(bot)).toBe(true);
  });
});

describe.skipIf(!isTestDb)("batch and tag reads return only what the reader may read", () => {
  let ws = "", otherWs = "", a = "", closed = "";
  let owner: Person, member: Person;
  let open = "", hidden = "", trashed = "", elsewhere = "";
  let tag = "", deadTag = "", foreignTag = "";

  beforeAll(async () => {
    ({ ws, owner, member, spaceA: a, spaceB: closed } = await standardWorld("mra-batch"));
    const other = await standardWorld("mra-batch-other");
    otherWs = other.ws;
    open = await newNote(ws, "open", a);
    hidden = await newNote(ws, "hidden", closed);
    trashed = await newNote(ws, "trashed", a);
    await trash(trashed);
    elsewhere = await newNote(otherWs, "elsewhere", other.spaceA);
    tag = await newTag(ws, "t");
    deadTag = await newTag(ws, "d", { trashed: true });
    foreignTag = await newTag(otherWs, "f");
  });

  it("readableAmong: none of a closed space, the trash or another workspace", async () => {
    expect(await readableAmong(member.ctx, ws, [open, hidden, trashed, elsewhere])).toEqual(new Set([open]));
    expect(await readableAmong(owner.ctx, ws, [open, hidden, trashed, elsewhere])).toEqual(new Set([open, hidden]));
    expect(await readableAmong(member.ctx, ws, [])).toEqual(new Set());
  });

  it("liveReadableTags: live tag definitions of this workspace only", async () => {
    expect(await liveReadableTags(member.ctx, ws, [tag, deadTag, foreignTag, open])).toEqual([tag]);
    expect(await liveReadableTags(member.ctx, ws, [])).toEqual([]);
  });

  it("a row of a space that is deleted or closed to the reader is not readable", async () => {
    const deleted = await makeSpace(ws, "deleted", [{ id: member.id }]);
    await q(`UPDATE spaces SET deleted_at = now() WHERE id = $1`, [deleted]);
    const readable = async () => {
      const params: unknown[] = [[a, closed, deleted]];
      const where = readableSpaceScopeSql(member.ctx, "x", params);
      return (await q<{ id: string }>(`SELECT x.space_id::text AS id FROM (SELECT unnest($1::uuid[]) AS space_id) x WHERE ${where}`, params)).rows.map((r) => r.id);
    };
    expect(await readable()).toEqual([a]);
  });
});

describe.skipIf(!isTestDb)("a temporary session is not told about the tags of spaces it was not given", () => {
  let ws = "", a = "", b = "";
  let session: ActorCtx, ownerCtx: ActorCtx, outsiderOfB: ActorCtx;
  let inA = "", inB = "", unused = "", reserved = "", parentOfB = "", childOfB = "", onlyOnTrashed = "", otherWsTag = "";

  beforeAll(async () => {
    const world = await standardWorld("mra-tags");
    ({ ws, spaceA: a, spaceB: b } = world);
    ownerCtx = world.owner.ctx;
    outsiderOfB = world.member.ctx;
    const noteA = await newNote(ws, "a", a);
    const noteB = await newNote(ws, "b", b);
    const gone = await newNote(ws, "gone", b);
    inA = await newTag(ws, "in-a");
    inB = await newTag(ws, "in-b");
    unused = await newTag(ws, "unused");
    reserved = await newTag(ws, "reserved", { reserved: "page" });
    parentOfB = await newTag(ws, "parent");
    childOfB = await newTag(ws, "child", { parent: parentOfB });
    onlyOnTrashed = await newTag(ws, "trashed-use");
    for (const [n, t] of [[noteA, inA], [noteB, inB], [noteB, childOfB], [noteB, reserved], [gone, onlyOnTrashed]]) await tagNote(n, t);
    await trash(gone);
    const other = await standardWorld("mra-tags-other");
    otherWsTag = await newTag(other.ws, "foreign");
    await tagNote(await newNote(other.ws, "o", other.spaceB), otherWsTag);
    session = await sessionOn(ws, world.owner.id, a, "view");
  });

  it("hides a tag in use only elsewhere, and every tag above it; keeps the reachable, the unused, the reserved and the ones only the trash carries", async () => {
    expect(await hiddenTagIds(session, ws)).toEqual(new Set([inB, childOfB, parentOfB]));
    for (const id of [inB, childOfB, parentOfB]) expect(await spaceCanRead(session, id, "live")).toBe(false);
    for (const id of [inA, unused, reserved, onlyOnTrashed]) expect(await spaceCanRead(session, id, "live")).toBe(true);
  });

  it("a person is told about every tag, also one in use only in a space they are not in", async () => {
    expect(await hiddenTagIds(ownerCtx, ws)).toEqual(new Set());
    expect(await spaceCanRead(outsiderOfB, inB, "live")).toBe(true);
  });
});

describe.skipIf(!isTestDb)("what may go on the public website", () => {
  let ws = "", otherWs = "";
  let owner: Person, member: Person;
  const notes: Record<string, string> = {};

  beforeAll(async () => {
    ws = await newWorkspace("mra-site");
    owner = await newPerson(ws, "Owner");
    member = await newPerson(ws, "Member");
    await setWorkspaceOwner(ws, owner.id);
    const publish = { publish: true, external_ai: false, backup: false };
    const onSpace = await makeSpace(ws, "on", [{ id: owner.id }], publish);
    const offSpace = await makeSpace(ws, "off", [{ id: owner.id }], { publish: false, external_ai: true, backup: true });
    const deleted = await makeSpace(ws, "deleted", [{ id: owner.id }], publish);
    for (const id of [await personalSpace(owner.id), await personalSpace(member.id)]) await q(`UPDATE spaces SET capabilities = $2 WHERE id = $1`, [id, JSON.stringify(publish)]);
    notes.on = await newNote(ws, "on", onSpace);
    notes.off = await newNote(ws, "off", offSpace);
    notes.gone = await newNote(ws, "gone", deleted);
    notes.trashed = await newNote(ws, "trashed", onSpace);
    notes.ownerPersonal = await newNote(ws, "mine", await personalSpace(owner.id));
    notes.memberPersonal = await newNote(ws, "theirs", await personalSpace(member.id));
    await trash(notes.trashed);
    await q(`UPDATE spaces SET deleted_at = now() WHERE id = $1`, [deleted]);
    const other = await standardWorld("mra-site-other");
    otherWs = other.ws;
    await q(`UPDATE spaces SET capabilities = $2 WHERE id = $1`, [other.spaceA, JSON.stringify({ publish: true, external_ai: true, backup: true })]);
    notes.elsewhere = await newNote(otherWs, "elsewhere", other.spaceA);
  });

  it("only live notes of a publishing space of this workspace, never somebody else's personal one", async () => {
    const ids = await publishableSpaceNodeIds(ws);
    expect(ids).toEqual(new Set([notes.on, notes.ownerPersonal]));
  });

  it("filterByCapability keeps only ids whose space has the switch, of this workspace", async () => {
    const all = new Set(Object.values(notes));
    expect(await filterByCapability(ws, "external_ai", all)).toEqual(new Set([notes.off]));
    expect(await filterByCapability(ws, "backup", all)).toEqual(new Set([notes.off]));
  });
});

describe.skipIf(!isTestDb)("what a copy of the workspace carries", () => {
  let ws = "", a = "", closed = "", system = "", foreignSystem = "", foreignTag = "";
  let owner: Person, member: Person;
  let openNote = "", closedNote = "", systemNote = "", goneNote = "", goneOwnNote = "", foreignGone = "";
  let goneSpace = "", goneOwnSpace = "";

  const systemSpace = async (workspaceId: string) =>
    (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND kind = 'system' AND deleted_at IS NULL`, [workspaceId])).rows[0]?.id
      ?? (await q<{ id: string }>(`INSERT INTO spaces (workspace_id, name, kind, capabilities) VALUES ($1,'system','system','{"publish":false,"external_ai":false,"backup":false}') RETURNING id::text`, [workspaceId])).rows[0]!.id;
  // `node` and `space` are asked with no workspace filter of the test's own: the scope has to keep other workspaces out itself.
  const rows = async (scope: (params: unknown[]) => ReturnType<typeof snapshotScope>) => {
    const params: unknown[] = [ws];
    const s = scope(params);
    const nodes = (await q<{ id: string }>(`SELECT n.id::text FROM content_nodes n WHERE n.workspace_id = $1 AND ${s.nodeRow("n")}`, params)).rows.map((r) => r.id);
    const p2: unknown[] = [ws];
    const s2 = scope(p2);
    const byId = (await q<{ id: string }>(`SELECT x.id::text FROM content_nodes x WHERE $1::uuid IS NOT NULL AND ${s2.node("x.id")}`, p2)).rows.map((r) => r.id);
    const p3: unknown[] = [ws];
    const s3 = scope(p3);
    const spaces = (await q<{ id: string }>(`SELECT sp.id::text FROM spaces sp WHERE $1::uuid IS NOT NULL AND ${s3.space("sp.id")}`, p3)).rows.map((r) => r.id);
    expect(new Set(byId), "nodeRow and node agree").toEqual(new Set(nodes));
    return { nodes: new Set(nodes), spaces: new Set(spaces) };
  };

  beforeAll(async () => {
    ({ ws, owner, member, spaceA: a, spaceB: closed } = await standardWorld("mra-copy"));
    system = await systemSpace(ws);
    openNote = await newNote(ws, "open", a);
    closedNote = await newNote(ws, "closed", closed);
    systemNote = await newNote(ws, "config", system);
    goneSpace = await makeSpace(ws, "gone", [{ id: member.id }]);
    goneOwnSpace = await makeSpace(ws, "gone-theirs", [{ id: owner.id }]);
    goneNote = await newNote(ws, "gone", goneSpace);
    goneOwnNote = await newNote(ws, "gone-theirs", goneOwnSpace);
    const other = await standardWorld("mra-copy-other");
    foreignSystem = await systemSpace(other.ws);
    foreignTag = await newTag(other.ws, "foreign");
    foreignGone = await makeSpace(other.ws, "gone", [{ id: member.id }]);
    await q(`UPDATE spaces SET deleted_at = now() WHERE id = ANY($1::uuid[])`, [[goneSpace, goneOwnSpace, foreignGone]]);
  });

  it("a member's copy holds what they read, without the system space or a deleted space", async () => {
    const scope = await snapshotScopeFor(member.ctx);
    const got = await rows(scope);
    expect([openNote, closedNote, systemNote, goneNote].map((id) => got.nodes.has(id))).toEqual([true, false, false, false]);
    expect([a, closed, system, goneSpace].map((id) => got.spaces.has(id))).toEqual([true, false, false, false]);
  });

  it("the owner's copy also holds the system space; without asking for it, a scope does not", async () => {
    const got = await rows(await snapshotScopeFor(owner.ctx));
    expect([got.nodes.has(systemNote), got.spaces.has(system)]).toEqual([true, true]);
    expect([got.spaces.has(foreignSystem), got.nodes.has(foreignTag)]).toEqual([false, false]);
    const plain = await rows((params) => snapshotScope(owner.ctx, params, false));
    expect([plain.nodes.has(systemNote), plain.spaces.has(system)]).toEqual([false, false]);
  });

  it("a change bundle also carries the deleted spaces the reader was in, and only theirs, of this workspace", async () => {
    const got = await rows(await bundleScopeFor(member.ctx));
    expect([goneNote, goneOwnNote, closedNote, openNote].map((id) => got.nodes.has(id))).toEqual([true, false, false, true]);
    expect([goneSpace, goneOwnSpace, foreignGone, closed, a].map((id) => got.spaces.has(id))).toEqual([true, false, false, false, true]);
    expect(got.nodes.has(foreignTag)).toBe(false);
  });
});
