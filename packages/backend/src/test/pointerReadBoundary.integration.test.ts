// Real database, real routes: a pointer (note_pointers) may sit in another
// space than the note it points at, so it names two notes that can live in two
// spaces. Whoever cannot read EITHER end must get neither the pointer row nor
// the hidden note's title from any read: the cold start (/api/bootstrap, full
// and slim, lean2), the sync delta (/api/sync), hydrating newly readable notes
// (/api/sync/nodes) and the event log (/api/events, bootstrap.events). Each
// case has its negative control: the owner, who reads both ends, gets the row.
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import * as db from "../db.js";
import { apiOnError } from "../httpError.js";
import syncRouter from "../routes/sync.js";
import bootstrapRouter from "../routes/bootstrap.js";
import eventsRouter from "../routes/events.js";
import pointerRouter from "../routes/pointers.js";
import { mutate } from "../spine/mutate.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { adminOnlySpace, putInSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";
import { eventAudience, eventVisible, type EventAudience } from "../services/eventVisibility.js";
import { readableNodeIdSet } from "../services/readPolicy.js";
import { purgeDeleted, trashNode } from "../services/nodeTrash.js";

let ws: string;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));
vi.mock("../services/workspaceId.js", async (original) => ({ ...await original<typeof import("../services/workspaceId.js")>(), getWorkspaceId: async () => ws }));
let owner: ActorCtx = { id: "ptr-boundary-owner", name: "Owner", role: "admin", type: "human" };
let member: ActorCtx = { ...owner, id: "ptr-boundary-member", name: "Member", role: "editor" };

type Pointer = { id: string; parent_id: string | null; target_id: string };

function appFor(actor: ActorCtx) {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  app.route("/api/sync", syncRouter);
  app.route("/api/bootstrap", bootstrapRouter);
  app.route("/api/events", eventsRouter);
  app.route("/api/pointers", pointerRouter);
  return app;
}
async function getJson(actor: ActorCtx, path: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  const res = await appFor(actor).request(path, { headers });
  return { status: res.status, text: await res.text() };
}
async function postJson(actor: ActorCtx, path: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = await appFor(actor).request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, text: await res.text() };
}
async function createNote(title: string): Promise<string> {
  const id = randomUUID();
  await mutate({
    actor: owner, workspaceId: ws, authority: { kind: "principal_admin" },
    event: { type: "NODE_CREATED", targetType: "node", targetId: id, payload: { title } },
    apply: async () => {
      await seedQ(`INSERT INTO content_nodes(id,workspace_id,source_type,node_type,title,slug,markdown)
        VALUES($1::uuid,$2,'manual','content',$3,$4,'')`, [id, ws, title, `${title}-${id}`]);
    },
  });
  return id;
}

/** Every read a client of `actor` makes that could carry a pointer, as the raw
 *  response text (so a title or an id in any field is caught, not only in
 *  `pointers`). `since` is a cursor from before the pointers were made. */
async function everyRead(actor: ActorCtx, since: string, hydrate: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const read = (name: string, r: { status: number; text: string }) => { expect(r.status, name).toBe(200); out[name] = r.text; };
  read("bootstrap full", await getJson(actor, "/api/bootstrap"));
  read("bootstrap slim", await getJson(actor, "/api/bootstrap?bodies=none"));
  read("bootstrap lean2", await getJson(actor, "/api/bootstrap?bodies=none", { "x-onden-bootstrap": "lean2" }));
  // /api/sync parses `since` as a number: back off a margin (see syncPointers.integration.test.ts).
  const safe = BigInt(since) - 256n;
  read("sync delta", await postJson(actor, "/api/sync", { since: Number(safe < 0n ? 0n : safe) }));
  const epoch = (await db.q<{ epoch: string }>("SELECT membership_epoch::text AS epoch FROM workspaces WHERE id=$1", [ws])).rows[0].epoch;
  read("sync nodes", await postJson(actor, "/api/sync/nodes", { ids: hydrate, expected_epoch: Number(epoch), expected_event_cursor: await cursor() }));
  read("events", await getJson(actor, "/api/events?limit=200"));
  return out;
}
function pointersIn(text: string): Pointer[] {
  const body = JSON.parse(text) as { pointers?: Pointer[] | { upsert: Pointer[] } };
  const p = body.pointers;
  if (!p) return [];
  return Array.isArray(p) ? p : p.upsert;
}
async function cursor(): Promise<string> {
  return (await db.q<{ id: string }>("SELECT COALESCE(MAX(id),0)::text AS id FROM domain_events WHERE workspace_id=$1", [ws])).rows[0].id;
}

// The one-row form of the rule (inbox groups, cascade previews, an agent session's revert), without a database.
describe("eventVisible: a pointer event names its parent", () => {
  const event = (event_type: string, parent_id: string | null) => ({ event_type, target_type: "node", target_id: "note", actor_id: null, payload: { parent_id }, tx_meta: null });
  const member: EventAudience = { readable: new Set(["note", "folder"]), self: "m", others: { actorId: "m", spaceIds: [], unreadableNoteIds: new Set(["secret"]), hiddenTagIds: new Set() } };
  const token: EventAudience = { readable: new Set(["note", "folder"]), self: null, others: "none" };
  it("hides it when that parent is a note the reader cannot read", () => {
    for (const audience of [member, token]) {
      expect(eventVisible(event("POINTER_CREATED", "secret"), audience)).toBe(false);
      expect(eventVisible(event("POINTER_DELETED", "secret"), audience)).toBe(false);
    }
  });
  it("shows the owner every pointer event, also under a parent that is in the trash or deleted for good", () => {
    // `readable` holds live notes only; the owner reads every note, so a parent outside it is not one they cannot read.
    const ownerAudience: EventAudience = { readable: new Set(["note"]), self: "owner", others: "all" };
    expect(eventVisible(event("POINTER_CREATED", "trashed-or-gone"), ownerAudience)).toBe(true);
    expect(eventVisible(event("POINTER_DELETED", "trashed-or-gone"), ownerAudience)).toBe(true);
  });
  it("shows it when the parent is readable or absent, and leaves other events alone (negative control)", () => {
    for (const audience of [member, token]) {
      expect(eventVisible(event("POINTER_CREATED", "folder"), audience)).toBe(true);
      expect(eventVisible(event("POINTER_CREATED", null), audience)).toBe(true);
      expect(eventVisible(event("NODE_UPDATED", "secret"), audience)).toBe(true);
    }
  });
});

describe.skipIf(!/_test\b/.test(process.env.DATABASE_URL ?? ""))("a pointer across spaces never reaches a reader of only one end", () => {
  // `shared`: a note both can read. `hidden`: a note only the owner can read
  // (an owner-only space). Its title is distinctive so any field carrying it is found.
  const HIDDEN_TITLE = `Hidden original ${randomUUID().slice(0, 8)}`;
  const HIDDEN_PARENT_TITLE = `Hidden folder ${randomUUID().slice(0, 8)}`;
  let shared: string, sharedFolder: string, hidden: string, hiddenFolder: string;
  let toHidden: string, underHidden: string, visible: string;
  let since: string;

  beforeAll(async () => {
    ws = (await db.q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Pointer boundary',$1) RETURNING id", [randomUUID()])).rows[0].id;
    owner = await persistActor(ws, owner);
    member = await persistActor(ws, member);
    shared = await createNote("shared note");
    sharedFolder = await createNote("shared folder");
    hidden = await createNote(HIDDEN_TITLE);
    hiddenFolder = await createNote(HIDDEN_PARENT_TITLE);
    const defaultSpace = (await db.q<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=$1 AND is_default", [ws])).rows[0].id;
    await putInSpace(shared, defaultSpace);
    await putInSpace(sharedFolder, defaultSpace);
    const ownerOnly = await adminOnlySpace(ws, `owner-only-${randomUUID()}`, [owner.id]);
    await putInSpace(hidden, ownerOnly);
    await putInSpace(hiddenFolder, ownerOnly);
    since = await cursor();
    const pin = async (targetId: string, parentId: string) => {
      const r = await postJson(owner, "/api/pointers", { target_id: targetId, parent_id: parentId });
      expect(r.status).toBe(201);
      return (JSON.parse(r.text) as { id: string }).id;
    };
    // The original is unreadable to the member; the place it is shown is readable.
    toHidden = await pin(hidden, sharedFolder);
    // The original is readable; the place it is shown is unreadable.
    underHidden = await pin(shared, hiddenFolder);
    // Negative control for the member: both ends readable.
    visible = await pin(shared, sharedFolder);
  });
  afterAll(async () => {
    await seedQ("DELETE FROM note_pointers WHERE workspace_id=$1", [ws]);
    await seedQ("DELETE FROM content_nodes WHERE workspace_id=$1", [ws]);
  });

  it("the member, who reads neither hidden note, gets no pointer to or under one and no hidden title", async () => {
    const reads = await everyRead(member, since, [shared, sharedFolder]);
    for (const [name, text] of Object.entries(reads)) {
      const ids = pointersIn(text).map((p) => p.id);
      expect(ids, name).not.toContain(toHidden);
      expect(ids, name).not.toContain(underHidden);
      // Nothing in the response names them, in any field (events included).
      expect(text, name).not.toContain(toHidden);
      expect(text, name).not.toContain(underHidden);
      expect(text, name).not.toContain(HIDDEN_TITLE);
      expect(text, name).not.toContain(HIDDEN_PARENT_TITLE);
      expect(text, name).not.toContain(hidden);
      expect(text, name).not.toContain(hiddenFolder);
    }
    // The pointer with both ends readable does reach them (the check above is not vacuous).
    for (const name of ["bootstrap full", "bootstrap slim", "bootstrap lean2", "sync delta", "sync nodes"]) {
      expect(pointersIn(reads[name]!).map((p) => p.id), name).toContain(visible);
    }
  });

  it("the owner, who reads both ends, gets all three (negative control)", async () => {
    const reads = await everyRead(owner, since, [shared, sharedFolder, hidden, hiddenFolder]);
    for (const name of ["bootstrap full", "bootstrap slim", "bootstrap lean2", "sync delta", "sync nodes"]) {
      const ids = pointersIn(reads[name]!).map((p) => p.id);
      expect(ids, name).toEqual(expect.arrayContaining([toHidden, underHidden, visible]));
    }
    expect(reads["bootstrap full"]).toContain(HIDDEN_TITLE);
  });

  it("the member cannot make a pointer to the hidden note or under the hidden folder either (404, as if absent)", async () => {
    expect((await postJson(member, "/api/pointers", { target_id: hidden, parent_id: sharedFolder })).status).toBe(404);
    expect((await postJson(member, "/api/pointers", { target_id: shared, parent_id: hiddenFolder })).status).toBe(404);
  });

  it("the owner keeps a pointer's events after its parent goes to the trash, and after it is deleted for good", async () => {
    const folder = await createNote("folder to delete");
    const defaultSpace = (await db.q<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=$1 AND is_default", [ws])).rows[0].id;
    await putInSpace(folder, defaultSpace);
    const r = await postJson(owner, "/api/pointers", { target_id: shared, parent_id: folder });
    expect(r.status).toBe(201);
    const pointerEvent = async () => (await db.q<{ id: string; target_type: string; target_id: string; event_type: string; actor_id: string | null; payload: Record<string, unknown>; tx_meta: unknown }>(
      `SELECT id::text, target_type, target_id, event_type, actor_id::text, payload, tx_meta FROM domain_events
        WHERE workspace_id=$1 AND event_type='POINTER_CREATED' AND payload->>'parent_id' = $2`, [ws, folder])).rows[0]!;
    const ownerSees = async (stage: string) => {
      // The SQL form, through the event feed.
      const feed = JSON.parse((await getJson(owner, "/api/events?limit=200")).text) as { events: Array<{ id: string | number }> };
      const row = await pointerEvent();
      expect(feed.events.map((e) => String(e.id)), `${stage}: event feed`).toContain(row.id);
      // The one-row form, with the owner's real audience.
      const audience = await eventAudience(owner, ws, await readableNodeIdSet(owner, ws));
      expect(eventVisible(row, audience), `${stage}: eventVisible`).toBe(true);
    };
    await ownerSees("parent live");
    await trashNode(owner, ws, folder);
    await ownerSees("parent in the trash");
    await purgeDeleted(owner, ws, folder, { expected: null });
    expect((await db.q("SELECT 1 FROM content_nodes WHERE id=$1", [folder])).rowCount).toBe(0);
    await ownerSees("parent deleted for good");
  });
});
