// Every authority kind assertAuthority (spine/authority.ts) answers, for every kind of actor, pinned as one table: "ok" or the reason of the
// refusal. Each row is an operation a mutation can declare, including `irreversible` around a node, a tag membership, the config node and
// `open`. A change to the top of assertAuthority that is meant to keep every decision (a branch taken out, a guard moved) must leave this
// table as it is; a change meant to alter a decision changes the row and says why. authorityDecisions.integration.test.ts explains
// single decisions; this file only says that none of them moved.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { assertAuthority, AuthorityError, type Authority } from "../spine/authority.js";
import type { ActorCtx } from "../types.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";
import { ensureConfigNode } from "./helpers/siteConfigFixture.js";

type Who = "owner" | "editor" | "viewer" | "outsider" | "writeAgent" | "readAgent" | "session";
const WHO: readonly Who[] = ["owner", "editor", "viewer", "outsider", "writeAgent", "readAgent", "session"];

/** The expected decision of each row, per actor in WHO order. */
const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  //                                                 owner  editor  viewer  outsider  writeAgent  readAgent  session
  "open":                                           ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
  "cascade":                                        ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
  "system":                                         ["system", "system", "system", "system", "system", "system", "system"],
  "own_personal":                                   ["ok", "ok", "ok", "ok", "ok", "ok", "session"],
  "any_space_write":                                ["ok", "ok", "ok", "ok", "ok", "space", "space"],
  "review":                                         ["ok", "role", "role", "role", "role", "role", "role"],
  "principal_admin":                                ["ok", "owner", "owner", "owner", "principal", "principal", "owner"],
  "space read":                                     ["ok", "ok", "ok", "space", "space", "space", "space"],
  "space write":                                    ["ok", "ok", "space", "space", "space", "space", "space"],
  "space manage":                                   ["ok", "space", "space", "space", "space", "space", "space"],
  "space_write":                                    ["ok", "ok", "space", "space", "ok", "space", "space"],
  "space_write owner-only":                         ["ok", "space", "space", "space", "space", "space", "space"],
  "node read":                                      ["ok", "ok", "ok", "space", "ok", "ok", "space"],
  "node write_node":                                ["ok", "ok", "space", "space", "ok", "space", "space"],
  "node delete_node":                               ["ok", "ok", "space", "space", "ok", "space", "space"],
  "node read private":                              ["ok", "space", "space", "space", "space", "space", "space"],
  "node write_node private":                        ["ok", "space", "space", "space", "space", "space", "space"],
  "node read trashed":                              ["space", "space", "space", "space", "space", "space", "space"],
  "retained_node read trashed":                     ["ok", "ok", "ok", "space", "ok", "ok", "space"],
  "retained_node write_node trashed":               ["ok", "ok", "space", "space", "ok", "space", "space"],
  // The owner's "space" here is today's behaviour pinned as it is, not a bug to fix in the table: in this setup the config note sits in no
  // space, so a check that goes through the note's space refuses even the owner.
  "node write_node config":                         ["space", "reserved", "reserved", "reserved", "reserved", "reserved", "reserved"],
  "node delete_node config":                        ["reserved", "reserved", "reserved", "reserved", "reserved", "reserved", "reserved"],
  "tag read":                                       ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
  "tag apply":                                      ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
  "tag write_node":                                 ["ok", "owner", "owner", "owner", "owner", "owner", "owner"],
  "tag write_node config":                          ["ok", "reserved", "reserved", "reserved", "reserved", "reserved", "reserved"],
  "tag_membership apply":                           ["ok", "ok", "space", "space", "ok", "space", "space"],
  "tag_membership apply config tag":                ["ok", "reserved", "space", "space", "reserved", "space", "space"],
  // Same as "node write_node config": the config note is in no space.
  "tag_membership remove on config node":           ["space", "reserved", "reserved", "reserved", "reserved", "reserved", "reserved"],
  "irreversible open":                              ["ok", "ok", "ok", "ok", "ok", "ok", "session_irreversible"],
  "irreversible node delete_node":                  ["ok", "ok", "space", "space", "ok", "space", "session_irreversible"],
  "irreversible retained_node delete_node trashed": ["ok", "ok", "space", "space", "ok", "space", "session_irreversible"],
  "irreversible node delete_node private":          ["ok", "space", "space", "space", "space", "space", "session_irreversible"],
  "irreversible node delete_node config":           ["reserved", "reserved", "reserved", "reserved", "reserved", "reserved", "session_irreversible"],
  "irreversible tag_membership remove":             ["ok", "ok", "space", "space", "ok", "space", "session_irreversible"],
  "irreversible tag write_node":                    ["ok", "owner", "owner", "owner", "owner", "owner", "session_irreversible"],
};

describe.skipIf(!isTestDatabase())("assertAuthority: every kind, every actor", () => {
  let ws = "";
  const actors = {} as Record<Who, ActorCtx>;
  let rows: Record<string, Authority> = {};

  const human = (role: "admin" | "editor" | "viewer", name: string) =>
    persistActor(ws, { id: "", name: `${name} ${randomUUID().slice(0, 6)}`, role, type: "human" });
  const agent = (access: "read" | "write", name: string) =>
    persistActor(ws, { id: "", name: `${name} ${randomUUID().slice(0, 6)}`, role: "editor", type: "agent",
      tokenScope: { tokenId: "", allowedTools: null, access, writeMode: "apply", expiresAt: null } });
  const insert = async (title: string, type: "content" | "class_tag", opts: { trashed?: boolean } = {}) =>
    (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, tag_color, deleted_at)
       VALUES ($1,'manual',$2,$3,$4,'body',$5,$6) RETURNING id::text`,
      [ws, type, `${title} ${randomUUID().slice(0, 6)}`, randomUUID(), type === "class_tag" ? "#888" : null, opts.trashed ? new Date() : null])).rows[0]!.id;

  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Authority matrix', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    actors.owner = await human("admin", "owner");
    actors.editor = await human("editor", "editor");
    actors.viewer = await human("viewer", "viewer");
    actors.outsider = await human("editor", "outsider");
    actors.writeAgent = await agent("write", "write agent");
    actors.readAgent = await agent("read", "read agent");
    // A temporary session as resolveCurrentActor builds one: type 'session' with its scope (opened by the editor).
    const session = await persistActor(ws, { id: "", name: `session ${randomUUID().slice(0, 6)}`, type: "session" });
    actors.session = { ...session, sessionScope: { sessionId: randomUUID(), openedBy: actors.editor.id } } as ActorCtx;
    const defaultSpace = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;
    await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": true}'::jsonb WHERE id = $1`, [defaultSpace]);
    // The outsider is in no shared space.
    await q(`DELETE FROM space_members WHERE actor_id = $1 AND space_id = $2`, [actors.outsider.id, defaultSpace]);
    const ownerOnlySpace = await makeSpace(ws, "owner only", [{ id: actors.owner.id, permission: "edit" }]);

    const note = await insert("note", "content");
    const privateNote = await insert("private note", "content");
    await putInSpace(privateNote, ownerOnlySpace);
    const trashedNote = await insert("trashed note", "content", { trashed: true });
    const tagDef = await insert("tag", "class_tag");
    const configNode = await ensureConfigNode(ws);
    const configTag = (await q<{ tag_id: string }>(`SELECT tag_id::text FROM node_tags WHERE node_id = $1`, [configNode])).rows[0]!.tag_id;

    rows = {
      "open": { kind: "open", why: "test" },
      "cascade": { kind: "cascade" },
      "system": { kind: "system" },
      "own_personal": { kind: "own_personal" },
      "any_space_write": { kind: "any_space_write" },
      "review": { kind: "review" },
      "principal_admin": { kind: "principal_admin" },
      "space read": { kind: "space", spaceId: defaultSpace, need: "read" },
      "space write": { kind: "space", spaceId: defaultSpace, need: "write" },
      "space manage": { kind: "space", spaceId: defaultSpace, need: "manage" },
      "space_write": { kind: "space_write", spaceId: defaultSpace },
      "space_write owner-only": { kind: "space_write", spaceId: ownerOnlySpace },
      "node read": { kind: "node", nodeId: note, op: "read" },
      "node write_node": { kind: "node", nodeId: note, op: "write_node" },
      "node delete_node": { kind: "node", nodeId: note, op: "delete_node" },
      "node read private": { kind: "node", nodeId: privateNote, op: "read" },
      "node write_node private": { kind: "node", nodeId: privateNote, op: "write_node" },
      "node read trashed": { kind: "node", nodeId: trashedNote, op: "read" },
      "retained_node read trashed": { kind: "retained_node", nodeId: trashedNote, op: "read" },
      "retained_node write_node trashed": { kind: "retained_node", nodeId: trashedNote, op: "write_node" },
      "node write_node config": { kind: "node", nodeId: configNode, op: "write_node" },
      "node delete_node config": { kind: "node", nodeId: configNode, op: "delete_node" },
      "tag read": { kind: "tag", tagId: tagDef, op: "read" },
      "tag apply": { kind: "tag", tagId: tagDef, op: "apply" },
      "tag write_node": { kind: "tag", tagId: tagDef, op: "write_node" },
      "tag write_node config": { kind: "tag", tagId: configTag, op: "write_node" },
      "tag_membership apply": { kind: "tag_membership", nodeId: note, tagId: tagDef, op: "apply" },
      "tag_membership apply config tag": { kind: "tag_membership", nodeId: note, tagId: configTag, op: "apply" },
      "tag_membership remove on config node": { kind: "tag_membership", nodeId: configNode, tagId: tagDef, op: "remove" },
      "irreversible open": { kind: "irreversible", of: { kind: "open", why: "test" } },
      "irreversible node delete_node": { kind: "irreversible", of: { kind: "node", nodeId: note, op: "delete_node" } },
      "irreversible retained_node delete_node trashed": { kind: "irreversible", of: { kind: "retained_node", nodeId: trashedNote, op: "delete_node" } },
      "irreversible node delete_node private": { kind: "irreversible", of: { kind: "node", nodeId: privateNote, op: "delete_node" } },
      "irreversible node delete_node config": { kind: "irreversible", of: { kind: "node", nodeId: configNode, op: "delete_node" } },
      "irreversible tag_membership remove": { kind: "irreversible", of: { kind: "tag_membership", nodeId: note, tagId: tagDef, op: "remove" } },
      "irreversible tag write_node": { kind: "irreversible", of: { kind: "tag", tagId: tagDef, op: "write_node" } },
    };
  });
  afterAll(async () => {
    // The actors stay: a temporary session's actors row lives as long as its workspace (migration 217; helpers/setOwner.ts deleteWorkspaceActors).
    if (ws) await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
  });

  /** "ok", or the reason of the AuthorityError; any other error fails the test. */
  async function outcome(actor: ActorCtx, a: Authority): Promise<string> {
    try {
      await assertAuthority(actor, a);
      return "ok";
    } catch (e) {
      if (e instanceof AuthorityError) return e.reason;
      throw e;
    }
  }

  it("each row answers as pinned", async () => {
    const actual: Record<string, string[]> = {};
    for (const [label, a] of Object.entries(rows)) {
      actual[label] = [];
      for (const who of WHO) actual[label]!.push(await outcome(actors[who], a));
    }
    expect(actual).toEqual(EXPECTED);
  });
});
