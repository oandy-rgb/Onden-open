// Arguments the permission code requires (forgottenPermissionArguments.test.ts) whose effect no other test shows: an implementation that
// took one and ignored it would still compile, so each one here changes an answer.
//
// SAFETY: only runs against a *_test database; skips otherwise. Each test makes its own workspace.
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { pool, q, withTransaction } from "../db.js";
import { checkInviteToken } from "../services/actorInvites.js";
import { createToken, revokeTokensIssuedBy, setTokenAccess } from "../services/agentTokens.js";
import { blockQuerySql } from "../services/blockNodes.js";
import { eventAudience, eventVisible } from "../services/eventVisibility.js";
import { resolveTemporarySessionActor } from "../services/participantSessions.js";
import { readableNodeIdSet } from "../services/readPolicy.js";
import { newNoteSpace } from "../services/spaces.js";
import { sha256Hex } from "../utils.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { newNote, newWorkspace, openAs, standardWorld } from "./helpers/sessionWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();
afterAll(async () => { await pool.end(); });

const newTag = async (ws: string): Promise<string> => (await seedQ<{ id: string }>(
  `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1,'manual','class_tag',$2,$2,'') RETURNING id::text`,
  [ws, `tag-${randomUUID()}`])).rows[0]!.id;

describe.skipIf(!isTestDatabase())("required permission arguments change the answer (DB)", () => {
  it("setTokenAccess issuedBy: the token is then the one who widened it's, and leaves with them", async () => {
    const w = await standardWorld("args-issuer");
    const agent = (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type, external_id) VALUES ($1,'Agent','agent',$2) RETURNING id::text`, [w.ws, randomUUID()])).rows[0]!.id;
    const token = await createToken(agent, { allowedTools: null, expiresAt: null, issuedBy: w.owner.id, sessionId: null });
    expect(await setTokenAccess(agent, token.id, { access: "write", allowedTools: null, issuedBy: w.member.id })).toBe(true);
    expect(await revokeTokensIssuedBy(w.ws, w.member.id)).toEqual([token.id]);
  });

  it("checkInviteToken workspaceId and forUpdate: another workspace's invite is not one here, and a claim locks its row", async () => {
    const ws = await newWorkspace("args-invite");
    const other = await newWorkspace("args-invite-other");
    const raw = `ondi_${randomUUID()}`;
    const invited = (await q<{ id: string }>(
      `INSERT INTO actors (workspace_id, name, type, invite_email, invite_token_hash, invite_expires_at)
       VALUES ($1,'Invited','human','a@example.com',$2, now() + interval '1 hour') RETURNING id::text`, [ws, sha256Hex(raw)])).rows[0]!.id;
    expect(await checkInviteToken(raw, "a@example.com", { workspaceId: other, forUpdate: false })).toEqual({ ok: false, refusal: "invite_invalid" });
    expect((await checkInviteToken(raw, "a@example.com", { workspaceId: ws, forUpdate: false })).ok).toBe(true);
    // A row lock is written into the row (`xmax`): none after a plain check, the locking transaction's after a claim's.
    const lockedBy = () => q<{ mine: boolean }>(`SELECT xmax::text = (txid_current() % 4294967296)::text AS mine FROM actors WHERE id = $1`, [invited]);
    await withTransaction(async () => {
      await checkInviteToken(raw, "a@example.com", { workspaceId: ws, forUpdate: false });
      expect((await lockedBy()).rows[0]!.mine).toBe(false);
      await checkInviteToken(raw, "a@example.com", { workspaceId: ws, forUpdate: true });
      expect((await lockedBy()).rows[0]!.mine).toBe(true);
    });
  });

  it("blockQuerySql within: only the listed notes' paragraphs", async () => {
    const w = await standardWorld("args-blocks");
    const tag = await newTag(w.ws);
    const listed = await newNote(w.ws, "listed", w.spaceA), unlisted = await newNote(w.ws, "unlisted", w.spaceA);
    for (const note of [listed, unlisted]) {
      const block = (await seedQ<{ id: string }>(
        `INSERT INTO block_nodes (workspace_id, note_id, block_ref, kind, label) VALUES ($1,$2,$3,'paragraph','line') RETURNING id::text`,
        [w.ws, note, randomUUID().slice(0, 8)])).rows[0]!.id;
      await seedQ(`INSERT INTO block_node_tags (workspace_id, block_node_id, tag_id) VALUES ($1,$2,$3)`, [w.ws, block, tag]);
    }
    const notesOf = async (within: readonly string[] | null) => {
      const params: unknown[] = [w.ws];
      const sql = blockQuerySql(params, { tagIds: [tag], actor: w.owner.ctx, within });
      return (await q<{ note_id: string }>(sql, params)).rows.map((row) => row.note_id).sort();
    };
    expect(await notesOf(null)).toEqual([listed, unlisted].sort());
    expect(await notesOf([listed])).toEqual([listed]);
  });

  it("an event audience's hiddenTagIds: a temporary session is not told of a tag only another space uses", async () => {
    const w = await standardWorld("args-hidden-tag");
    const tag = await newTag(w.ws);
    const elsewhere = await newNote(w.ws, "elsewhere", w.spaceB);
    await seedQ(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1,$2)`, [elsewhere, tag]);
    const opened = await openAs(w.owner, w.ws, { spaces: [{ spaceId: w.spaceA, permission: "edit" }] });
    const session = (await resolveTemporarySessionActor(opened.credential, w.ws))!;
    const event = { target_type: "tag", target_id: tag, event_type: "NODE_UPDATED", actor_id: w.owner.id, payload: {}, tx_meta: null };
    const seenBy = async (actor: typeof session) => eventVisible(event, await eventAudience(actor, w.ws, await readableNodeIdSet(actor, w.ws)));
    expect(await seenBy(session)).toBe(false);
    expect(await seenBy(w.owner.ctx)).toBe(true);
  });

  it("an event row's actor_id, payload and tx_meta: a member's own event naming a note they cannot read is hidden", () => {
    const member = { readable: new Set<string>(), self: "m", others: { actorId: "m", spaceIds: [], unreadableNoteIds: new Set(["secret"]), hiddenTagIds: new Set<string>() } };
    const row = { target_type: "edge", target_id: "e", event_type: "EDGE_CREATED", actor_id: "m", payload: null, tx_meta: null };
    expect(eventVisible(row, member)).toBe(true);
    expect(eventVisible({ ...row, actor_id: "someone else" }, member)).toBe(false);
    expect(eventVisible({ ...row, payload: { target_node_id: "secret" } }, member)).toBe(false);
    expect(eventVisible({ ...row, tx_meta: { args: { ids: { tag_ids: ["secret"] } } } }, member)).toBe(false);
  });

  it("newNoteSpace parentId: under a note the parent's space decides, not the personal or named one", async () => {
    const w = await standardWorld("args-parent");
    const parent = await newNote(w.ws, "parent", w.spaceA);
    expect(await newNoteSpace(w.member.ctx, w.ws, { parentId: parent, spaceId: null })).toBeNull();
    await expect(newNoteSpace(w.member.ctx, w.ws, { parentId: null, spaceId: w.spaceB })).rejects.toMatchObject({ name: "AuthorityError" });
  });
});
