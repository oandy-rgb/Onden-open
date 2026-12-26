// runWorkspaceQuery (services/collectionViewQuery.ts), the one executor of a WorkspaceQuery
// (docs/architecture/workspace-query.md), against a real database:
//   1. a bare date is a WORKSPACE day (zone and day-start hour, localDay.ts) for updated_at, created_at
//      and date properties — Asia/Taipei with the day starting at 04:00, with the old rule as the negative
//      control (it compared the instant of the date's UTC midnight);
//   2. the read rule is inside the statement (readableScopeSql), and gives what the old way gave
//      (readableNodeIdSet, then `id = ANY(...)`) for every kind of reader, on every page;
//   3. what a reader may not read never shows — as a row, in `total`, or through a filter that names it;
//   4. pages: `total` and `next` on every page, also through the AI's queryView;
//   5. an onden-query block, run as a spec, answers what runNodeQuery answers.
//
// SAFETY: only runs against a *_test database; skips otherwise. Each run makes its own workspace.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { queryFromQueryBlock, type QueryBlockBody, type WorkspaceQuery } from "@onden/markdown/contract";
import { pool, q } from "../db.js";
import { runWorkspaceQuery } from "../services/collectionViewQuery.js";
import { readableNodeIdSet } from "../services/readPolicy.js";
import { runNodeQuery } from "../services/nodeQuery.js";
import { createTagView, viewCreateSchema } from "../services/tagViews.js";
import { queryView } from "../services/agentTools/queryView.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { resolveTemporarySessionActor } from "../services/participantSessions.js";
import { resetDayClock, setDayClock } from "../localDay.js";
import type { ActorCtx } from "../types.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { newPerson, openAs, standardWorld } from "./helpers/sessionWorld.js";
import { seedClassTag } from "./helpers/seedClassTag.js";
import { seedQ } from "./helpers/seedQ.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));

afterAll(async () => {
  resetDayClock();
  await pool.end();
});

const page = { limit: 500, offset: 0 };
const ids = (r: { rows: Array<{ id: string }> }) => r.rows.map((row) => row.id);

async function note(ws: string, title: string, spaceId: string, extra: { parentId?: string; updatedAt?: string; createdAt?: string; trashed?: boolean } = {}): Promise<string> {
  return (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id, parent_id, updated_at, created_at, deleted_at)
     VALUES ($1,'manual','content',$2,$3,'',$4,$5,COALESCE($6::timestamptz, now()),COALESCE($7::timestamptz, now()),$8) RETURNING id::text`,
    [ws, title, randomUUID(), spaceId, extra.parentId ?? null, extra.updatedAt ?? null, extra.createdAt ?? null, extra.trashed ? new Date() : null],
  )).rows[0]!.id;
}
const tagNote = (nodeId: string, tagId: string) => seedQ(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1,$2)`, [nodeId, tagId]);
const setAttr = (ws: string, nodeId: string, key: string, value: string, valueType: string) => seedQ(
  `INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source) VALUES ($1,$2,$3,$4,$5,'explicit')`,
  [ws, nodeId, key, value, valueType]);

describe.skipIf(!isTestDatabase())("runWorkspaceQuery", () => {
  let w: Awaited<ReturnType<typeof standardWorld>>;
  let tagId = "", tagName = "";
  // Space A (owner and member) and space B (owner only).
  let a1 = "", a2 = "", aTrashed = "", root = "", child = "", grandchild = "", bSecret = "", bChild = "";
  // Dates, all in space A under the date tag.
  let dateTag = "";
  const at: Record<string, string> = {};
  const prop: Record<string, string> = {};
  let session: ActorCtx, aiOn: ActorCtx, stranger: ActorCtx;

  beforeAll(async () => {
    w = await standardWorld("workspace-query");
    ownWorkspace = w.ws;
    tagName = `course-${randomUUID().slice(0, 6)}`;
    tagId = (await seedClassTag(w.ws, { name: tagName })).tagId;
    a1 = await note(w.ws, "alpha", w.spaceA);
    a2 = await note(w.ws, "beta", w.spaceA);
    aTrashed = await note(w.ws, "gone", w.spaceA, { trashed: true });
    root = await note(w.ws, "root", w.spaceA);
    child = await note(w.ws, "child", w.spaceA, { parentId: root });
    grandchild = await note(w.ws, "grandchild", w.spaceA, { parentId: child });
    bSecret = await note(w.ws, "secret plan", w.spaceB);
    bChild = await note(w.ws, "secret child", w.spaceB, { parentId: bSecret }); // a note is always in its parent's space
    for (const id of [a1, a2, aTrashed, bSecret, bChild]) await tagNote(id, tagId);
    await setAttr(w.ws, a1, "status", "open", "text");
    await setAttr(w.ws, bSecret, "status", "open", "text");

    // AI: a read token of the owner; space A lets external AI in, B does not.
    await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": true}'::jsonb WHERE id = $1`, [w.spaceA]);
    await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": false}'::jsonb WHERE id = $1`, [w.spaceB]);
    const token = await createToken(w.owner.id, { access: "read", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null });
    aiOn = (await resolveBearerActor(token.plaintext, w.ws))!;
    expect(aiOn.tokenScope).toBeTruthy();
    // A temporary session the owner opened on space A only.
    const opened = await openAs(w.owner, w.ws, { spaces: [{ spaceId: w.spaceA, permission: "view" }] });
    session = (await resolveTemporarySessionActor(opened.credential, w.ws))!;
    expect(session.type).toBe("session");
    stranger = (await newPerson(w.ws, "Stranger")).ctx; // in no space

    // Workspace days in Asia/Taipei, the day starting at 04:00. Taipei is UTC+8, so the workspace day
    // 2026-11-14 runs from 2026-11-13T20:00Z (Taipei 11-14 04:00) to 2026-11-14T20:00Z.
    dateTag = (await seedClassTag(w.ws, { name: `dates-${randomUUID().slice(0, 6)}` })).tagId;
    const stamps = {
      taipei0030: "2026-11-13T16:30:00Z", // Taipei 11-14 00:30: still the 13th's workspace day
      taipei0359: "2026-11-13T19:59:00Z", // Taipei 11-14 03:59: still the 13th
      taipei0400: "2026-11-13T20:00:00Z", // Taipei 11-14 04:00: the 14th begins
      utcMidnight: "2026-11-14T00:00:00Z", // Taipei 11-14 08:00: the 14th (the only instant the old eq matched)
    };
    for (const [name, stamp] of Object.entries(stamps)) {
      at[name] = await note(w.ws, name, w.spaceA, { updatedAt: stamp, createdAt: stamp });
      await tagNote(at[name]!, dateTag);
    }
    const props = {
      bareDay: ["2026-11-14", "date"],           // a bare date is its own day
      wall0300: ["2026-11-14T03:00", "date"],    // a wall time in the workspace zone, before 04:00: the 13th
      wall0400: ["2026-11-14T04:00", "date"],    // the 14th
      zoned0030: ["2026-11-13T16:30:00Z", "date"], // an instant: Taipei 11-14 00:30, the 13th
      zoned0400: ["2026-11-13T20:00:00+00:00", "date"], // an instant: Taipei 11-14 04:00, the 14th
      textDay: ["2026-11-14", "text"],           // typed as text: equal by its text, never in a range
    };
    for (const [name, [value, type]] of Object.entries(props)) {
      prop[name] = await note(w.ws, `prop ${name}`, w.spaceA);
      await tagNote(prop[name]!, dateTag);
      await setAttr(w.ws, prop[name]!, "due", value!, type!);
    }
  });

  afterAll(async () => {
    resetDayClock();
    if (w?.ws) await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [w.ws]);
  });

  describe("a bare date is a workspace day (Asia/Taipei, the day starts at 04:00)", () => {
    beforeAll(() => setDayClock({ timeZone: "Asia/Taipei", dayStartHour: 4 }));
    afterAll(() => resetDayClock());
    const run = async (field: string, op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte", value: string) =>
      new Set(ids(await runWorkspaceQuery(w.owner.ctx, w.ws, { source: { kind: "tag", tagId: dateTag }, filters: [{ field, op, value }], sorts: [], page }, { within: null, published: false })));
    const only = (...names: string[]) => new Set(names.map((n) => at[n]!));
    const props = (...names: string[]) => new Set(names.map((n) => prop[n]!));
    const timeNotes = (s: Set<string>) => new Set([...s].filter((id) => Object.values(at).includes(id)));
    const propNotes = (s: Set<string>) => new Set([...s].filter((id) => Object.values(prop).includes(id)));

    it("the stamps are stored as written", async () => {
      const r = await q<{ id: string; u: string }>(`SELECT id::text, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS u FROM content_nodes WHERE id = ANY($1::uuid[])`, [Object.values(at)]);
      expect(Object.fromEntries(r.rows.map((row) => [row.id, row.u]))[at.taipei0030!]).toBe("2026-11-13T16:30");
    });

    it.each(["updated_at", "created_at"])("%s: the last day a date can write is a day like any other", async (field) => {
      const every = timeNotes(await run(field, "lt", "9999-12-31"));
      expect(every).toEqual(only("taipei0030", "taipei0359", "taipei0400", "utcMidnight"));
      expect(timeNotes(await run(field, "lte", "9999-12-31"))).toEqual(every);
      expect(timeNotes(await run(field, "ne", "9999-12-31"))).toEqual(every);
      for (const op of ["eq", "gt", "gte"] as const) expect(timeNotes(await run(field, op, "9999-12-31"))).toEqual(only());
    });

    it.each(["updated_at", "created_at"])("%s: eq, ne and every range cut at the workspace day's start", async (field) => {
      expect(timeNotes(await run(field, "eq", "2026-11-14"))).toEqual(only("taipei0400", "utcMidnight"));
      expect(timeNotes(await run(field, "eq", "2026-11-13"))).toEqual(only("taipei0030", "taipei0359"));
      expect(timeNotes(await run(field, "ne", "2026-11-14"))).toEqual(only("taipei0030", "taipei0359"));
      expect(timeNotes(await run(field, "lt", "2026-11-14"))).toEqual(only("taipei0030", "taipei0359"));
      expect(timeNotes(await run(field, "lte", "2026-11-13"))).toEqual(only("taipei0030", "taipei0359"));
      expect(timeNotes(await run(field, "lte", "2026-11-14"))).toEqual(only("taipei0030", "taipei0359", "taipei0400", "utcMidnight"));
      expect(timeNotes(await run(field, "gt", "2026-11-13"))).toEqual(only("taipei0400", "utcMidnight"));
      expect(timeNotes(await run(field, "gte", "2026-11-14"))).toEqual(only("taipei0400", "utcMidnight"));
      expect(timeNotes(await run(field, "gt", "2026-11-14"))).toEqual(new Set());
    });

    it("negative control: the old rule (the instant of the date's UTC midnight) misses the day", async () => {
      // What `updated_at eq 2026-11-14` used to run: equal to one instant. It found only the note stamped exactly
      // at UTC midnight, and with real edit times nothing at all; the workspace day has two notes here.
      const old = (await q<{ id: string }>(
        `SELECT id::text FROM content_nodes WHERE id = ANY($1::uuid[]) AND updated_at = '2026-11-14'::timestamptz`, [Object.values(at)])).rows.map((r) => r.id);
      expect(old).toEqual([at.utcMidnight]);
      expect(timeNotes(await run("updated_at", "eq", "2026-11-14"))).toEqual(only("taipei0400", "utcMidnight"));
      // `lte 2026-11-13` used to stop at 11-13 00:00Z and missed both notes of Taipei's early 14th, which are the 13th's day.
      const oldLte = (await q<{ id: string }>(
        `SELECT id::text FROM content_nodes WHERE id = ANY($1::uuid[]) AND updated_at <= '2026-11-13'::timestamptz`, [Object.values(at)])).rows;
      expect(oldLte).toEqual([]);
      expect(timeNotes(await run("updated_at", "lte", "2026-11-13"))).toEqual(only("taipei0030", "taipei0359"));
    });

    it("a date-time value still compares as that instant", async () => {
      expect(timeNotes(await run("updated_at", "eq", "2026-11-13T20:00:00Z"))).toEqual(only("taipei0400"));
      expect(timeNotes(await run("updated_at", "lt", "2026-11-13T20:00:00Z"))).toEqual(only("taipei0030", "taipei0359"));
    });

    it("a date property: its own day when bare, the workspace day of a time or an instant", async () => {
      expect(propNotes(await run("due", "eq", "2026-11-14"))).toEqual(props("bareDay", "wall0400", "zoned0400", "textDay"));
      expect(propNotes(await run("due", "ne", "2026-11-14"))).toEqual(props("wall0300", "zoned0030"));
      expect(propNotes(await run("due", "lte", "2026-11-13"))).toEqual(props("wall0300", "zoned0030"));
      expect(propNotes(await run("due", "lt", "2026-11-14"))).toEqual(props("wall0300", "zoned0030"));
      expect(propNotes(await run("due", "gte", "2026-11-14"))).toEqual(props("bareDay", "wall0400", "zoned0400"));
      expect(propNotes(await run("due", "gt", "2026-11-13"))).toEqual(props("bareDay", "wall0400", "zoned0400"));
    });

    it("negative control: the old property rule compared instants and missed the early hours", async () => {
      // Old `due lte 2026-11-13`: the value's instant ≤ 11-13T00:00 (zoneless read as UTC) — none of these.
      const old = (await q<{ id: string }>(
        `SELECT node_id::text AS id FROM node_attributes WHERE node_id = ANY($1::uuid[]) AND key = 'due' AND value_type = 'date'
            AND value::timestamptz <= '2026-11-13'::timestamptz`, [Object.values(prop)])).rows;
      expect(old).toEqual([]);
      // Old `due eq 2026-11-14`: the text only — the 14th's 04:00 entries were not that day.
      const oldEq = (await q<{ id: string }>(
        `SELECT node_id::text AS id FROM node_attributes WHERE node_id = ANY($1::uuid[]) AND key = 'due' AND value = '2026-11-14' ORDER BY 1`, [Object.values(prop)])).rows.map((r) => r.id);
      expect(new Set(oldEq)).toEqual(props("bareDay", "textDay"));
    });

    it("on UTC with the day at midnight, the same notes fall on the UTC days", async () => {
      setDayClock({ timeZone: "UTC", dayStartHour: 0 });
      try {
        expect(timeNotes(await run("updated_at", "eq", "2026-11-13"))).toEqual(only("taipei0030", "taipei0359", "taipei0400"));
        expect(timeNotes(await run("updated_at", "eq", "2026-11-14"))).toEqual(only("utcMidnight"));
      } finally {
        setDayClock({ timeZone: "Asia/Taipei", dayStartHour: 4 });
      }
    });
  });

  describe("the read rule in the statement", () => {
    const readers = () => ({ owner: w.owner.ctx, member: w.member.ctx, session, ai: aiOn, stranger, nobody: null as ActorCtx | null });
    const queries = (): WorkspaceQuery[] => {
      const base = { filters: [], sorts: [], page };
      return [
        { ...base, source: { kind: "tag", tagId } },
        { ...base, source: { kind: "tagNamed", names: [tagName.toUpperCase()] } },
        { ...base, source: { kind: "workspace" } },
        { ...base, source: { kind: "subtree", rootId: root, depth: "children" } },
        { ...base, source: { kind: "subtree", rootId: root, depth: "all" } },
        { ...base, source: { kind: "subtree", rootId: bSecret, depth: "all" } },
        { ...base, source: { kind: "tag", tagId }, filters: [{ field: "title", op: "contains", value: "secret" }] },
        { ...base, source: { kind: "tag", tagId }, filters: [{ field: "status", op: "eq", value: "open" }], sorts: [{ field: "status", dir: "desc" }] },
      ];
    };

    it("gives what the old way gave (the read set, then `id = ANY`), for every reader, query and page", async () => {
      // The old way: the reader's readableNodeIdSet, matched by id. The owner reads both spaces, so running as the
      // owner narrowed to that set is exactly the old statement.
      for (const [name, reader] of Object.entries(readers())) {
        const readable = [...await readableNodeIdSet(reader, w.ws)];
        for (const query of queries()) {
          for (const p of [{ limit: 1, offset: 0 }, { limit: 1, offset: 1 }, { limit: 2, offset: 2 }, page]) {
            const now = await runWorkspaceQuery(reader, w.ws, { ...query, page: p }, { within: null, published: false });
            const old = await runWorkspaceQuery(w.owner.ctx, w.ws, { ...query, page: p }, { within: readable, published: false });
            const label = `${name} ${JSON.stringify(query.source)} ${JSON.stringify(query.filters)} ${JSON.stringify(p)}`;
            expect({ rows: ids(now), total: now.total, next: now.next }, label).toEqual({ rows: ids(old), total: old.total, next: old.next });
          }
        }
      }
    });

    it("the owner sees both spaces (the positive control)", async () => {
      const r = await runWorkspaceQuery(w.owner.ctx, w.ws, { source: { kind: "tag", tagId }, filters: [], sorts: [], page }, { within: null, published: false });
      expect(new Set(ids(r))).toEqual(new Set([a1, a2, bSecret, bChild]));
      expect(r.total).toBe(4);
      expect(ids(await runWorkspaceQuery(w.owner.ctx, w.ws, { source: { kind: "subtree", rootId: root, depth: "all" }, filters: [], sorts: [], page }, { within: null, published: false })).sort())
        .toEqual([child, grandchild].sort());
      expect(ids(await runWorkspaceQuery(w.owner.ctx, w.ws, { source: { kind: "subtree", rootId: bSecret, depth: "children" }, filters: [], sorts: [], page }, { within: null, published: false }))).toEqual([bChild]);
    });

    it("member, session, AI, stranger, nobody: a note of space B never shows — as a row, in total, or named by a filter", async () => {
      const { owner: _owner, ...others } = readers();
      for (const [name, reader] of Object.entries(others)) {
        for (const query of queries()) {
          const r = await runWorkspaceQuery(reader, w.ws, query, { within: null, published: false });
          expect(ids(r), `${name} ${JSON.stringify(query.source)}`).not.toContain(bSecret);
          expect(ids(r), `${name} ${JSON.stringify(query.source)}`).not.toContain(bChild);
          expect(r.total, name).toBe(r.rows.length); // one page of 500 holds all: total counts only what is shown
        }
        const named = await runWorkspaceQuery(reader, w.ws, { source: { kind: "workspace" }, filters: [{ field: "title", op: "eq", value: "secret plan" }], sorts: [], page }, { within: null, published: false });
        expect({ rows: named.rows, total: named.total }, name).toEqual({ rows: [], total: 0 });
        // The trash is never read, by anyone.
        expect(ids(await runWorkspaceQuery(reader, w.ws, { source: { kind: "tag", tagId }, filters: [], sorts: [], page }, { within: null, published: false }))).not.toContain(aTrashed);
      }
    });

    it("what each reader does see: member, session and AI read space A; stranger and nobody read nothing", async () => {
      const tagQuery: WorkspaceQuery = { source: { kind: "tag", tagId }, filters: [], sorts: [], page };
      for (const reader of [w.member.ctx, session, aiOn]) expect(ids(await runWorkspaceQuery(reader, w.ws, tagQuery, { within: null, published: false })).sort(), reader.name).toEqual([a1, a2].sort());
      for (const reader of [stranger, null]) expect(ids(await runWorkspaceQuery(reader, w.ws, tagQuery, { within: null, published: false }))).toEqual([]);
      // The owner's own trash stays out too.
      expect(ids(await runWorkspaceQuery(w.owner.ctx, w.ws, tagQuery, { within: null, published: false }))).not.toContain(aTrashed);
    });

    it("AI: a space that does not let external AI in is not read, though the token's person is in it", async () => {
      await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": false}'::jsonb WHERE id = $1`, [w.spaceA]);
      try {
        const ai = (await resolveBearerActor((await createToken(w.owner.id, { access: "read", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).plaintext, w.ws))!;
        expect(ids(await runWorkspaceQuery(ai, w.ws, { source: { kind: "tag", tagId }, filters: [], sorts: [], page }, { within: null, published: false }))).toEqual([]);
      } finally {
        await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": true}'::jsonb WHERE id = $1`, [w.spaceA]);
      }
    });

    it("revoked: a member taken out of space A reads none of it on the next query", async () => {
      const tagQuery: WorkspaceQuery = { source: { kind: "tag", tagId }, filters: [], sorts: [], page };
      const gone = await newPerson(w.ws, "Leaver");
      await seedQ(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1,$2,'view')`, [w.spaceA, gone.id]);
      expect(ids(await runWorkspaceQuery(gone.ctx, w.ws, tagQuery, { within: null, published: false })).sort()).toEqual([a1, a2].sort());
      await seedQ(`DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2`, [w.spaceA, gone.id]);
      expect(await runWorkspaceQuery(gone.ctx, w.ws, tagQuery, { within: null, published: false })).toMatchObject({ rows: [], total: 0, next: null });
    });

    it("`within` only narrows: it never lets in what the reader may not read", async () => {
      const r = await runWorkspaceQuery(w.member.ctx, w.ws, { source: { kind: "workspace" }, filters: [], sorts: [], page }, { within: [bSecret, a1], published: false });
      expect(ids(r)).toEqual([a1]);
    });
  });

  describe("pages", () => {
    it("every page says the total and the next offset; the pages add up to the whole, without repeats", async () => {
      const query: WorkspaceQuery = { source: { kind: "tag", tagId }, filters: [], sorts: [{ field: "status", dir: "asc" }], page: { limit: 1, offset: 0 } };
      const seen: string[] = [];
      for (let offset: number | null = 0; offset !== null;) {
        const r = await runWorkspaceQuery(w.owner.ctx, w.ws, { ...query, page: { limit: 1, offset } }, { within: null, published: false });
        expect(r.total).toBe(4);
        seen.push(...ids(r));
        offset = r.next;
      }
      expect(new Set(seen).size).toBe(4);
      expect(seen).toHaveLength(4);
      // Past the end: no rows, the total still told.
      expect(await runWorkspaceQuery(w.owner.ctx, w.ws, { ...query, page: { limit: 1, offset: 10 } }, { within: null, published: false })).toMatchObject({ rows: [], total: 4, next: null });
    });

    it("the AI's queryView pages: offset in, total and next out, count still the page's rows", async () => {
      const view = await createTagView(w.owner.ctx, w.ws, tagId, viewCreateSchema.parse({ name: `all ${randomUUID().slice(0, 4)}` }));
      expect(view).toBeTruthy();
      const first = await queryView.handler({ viewId: view!.id, limit: 1 }, { actor: w.owner.ctx, workspaceId: w.ws });
      expect(first).toMatchObject({ count: 1, total: 4, next: 1 });
      const last = await queryView.handler({ viewId: view!.id, limit: 3, offset: 1 }, { actor: w.owner.ctx, workspaceId: w.ws });
      expect(last).toMatchObject({ count: 3, total: 4, next: null });
      expect(new Set([...first.rows, ...last.rows].map((r) => r.id))).toEqual(new Set([a1, a2, bSecret, bChild]));
      // A member's AI pages over what the member reads, and its total says so.
      const memberToken = (await resolveBearerActor((await createToken(w.member.id, { access: "read", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).plaintext, w.ws))!;
      expect(await queryView.handler({ viewId: view!.id }, { actor: memberToken, workspaceId: w.ws })).toMatchObject({ count: 2, total: 2, next: null });
    });
  });

  describe("an onden-query block as a spec answers what runNodeQuery answers", () => {
    const bodies: QueryBlockBody[] = [
      { tags: [tagName] },
      { tags: [tagName.toUpperCase(), "no-such-tag"], sort: "-title", limit: 2 },
      { tags: [tagName], limit: 2, offset: 2 },
      { where: { status: "open" } },
      { tags: [tagName], where: { title: { op: "contains", value: "a" } }, sort: "status" },
      { where: { title: { op: "gte", value: "b" } }, sort: "-updated_at", limit: 3 },
    ];
    it.each(bodies.map((b, i) => [i, b] as const))("block %i", async (_i, body) => {
      for (const reader of [w.owner.ctx, w.member.ctx, session, aiOn]) {
        const old = await runNodeQuery(reader, w.ws, body, { within: null });
        const now = await runWorkspaceQuery(reader, w.ws, queryFromQueryBlock(body), { within: null, published: false });
        expect({ rows: ids(now), total: now.total, next: now.next }, reader.name).toEqual({ rows: old.rows.map((r) => r.id), total: old.total, next: old.next });
      }
    });
  });
});
