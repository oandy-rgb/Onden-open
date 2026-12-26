// Both query blocks read through runWorkspaceQuery (query unification step 2). This holds the new road to the old one
// over random workspaces and random blocks, in several time zones:
//   - onden-query: the executor as it was (helpers/queryBlockRoadBefore.ts) — rows, block rows, total, next;
//   - onden-base: the app's evaluator (@onden/markdown applyView, what the block ran in the browser and at publish)
//     over every note the reader has — the same notes in the same order, the same shown properties.
// Where the two are meant to differ, the difference has its own test at the end.
//
// SAFETY: only runs against a *_test database; skips otherwise. Each run makes its own workspace.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  applyView, isTitleColumn, linkNamesNote, parseBaseSpec,
  type AttributeValueType, type BaseEvalNode, type BaseSpec,
} from "@onden/markdown";
import { noteLinksTo } from "@onden/markdown/base-query";
import { seedFrom } from "./helpers/propsConfig.js";
import { pool, q } from "../db.js";
import { dayClock, resetDayClock, setDayClock } from "../localDay.js";
import { baseView, runBaseBlock } from "../services/baseBlockQuery.js";
import { runNodeQuery, type NodeQuery } from "../services/nodeQuery.js";
import { NODE_EVENT_META_COLUMNS_SQL } from "../services/nodeRowProjection.js";
import { readableScopeSql } from "../services/readPolicy.js";
import { memberTagIdsNamed } from "../services/tagHierarchy.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { resolveTemporarySessionActor } from "../services/participantSessions.js";
import type { ActorCtx } from "../types.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { openAs, standardWorld } from "./helpers/sessionWorld.js";
import { seedClassTag } from "./helpers/seedClassTag.js";
import { seedQ } from "./helpers/seedQ.js";
import { runNodeQueryBefore } from "./helpers/queryBlockRoadBefore.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));

/** A seeded generator, so a failure names the run that made it. */
function random(seed: number) {
  let s = seed >>> 0;
  const next = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  return { next, pick, chance: (p: number) => next() < p, int: (n: number) => Math.floor(next() * n) };
}
type Random = ReturnType<typeof random>;

const CLOCKS = [
  { timeZone: "UTC", dayStartHour: 0 },
  { timeZone: "Asia/Taipei", dayStartHour: 4 },
  { timeZone: "America/New_York", dayStartHour: 2 },
];
const STAMPS = ["2026-11-13T16:30:00.000Z", "2026-11-13T19:59:00.000Z", "2026-11-13T20:00:00.000Z", "2026-11-14T00:00:00.000Z",
  "2026-11-14T06:59:00.000Z", "2026-11-14T07:00:00.000Z", "2026-11-15T12:00:00.000Z"];
const DATES = ["2026-11-13", "2026-11-14", "2026-11-14T03:00", "2026-11-14T04:00", "2026-11-13T20:00:00Z", "2026-11-14T00:00:00+08:00", "2026-11-15"];
const TITLES = ["Alpha", "alpha", "beta", "Gamma ray", "筆記一", "筆記二", "Zed", "delta", "Delta", "épée"];
const PROPS: Record<string, Array<[string, AttributeValueType]>> = {
  stage: [["draft", "text"], ["done", "text"], ["Draft", "text"], ['["draft","ml"]', "text"], ["[draft", "text"], ["", "text"]],
  due: [...DATES.map((d): [string, AttributeValueType] => [d, "date"]), ["2026-11-14", "text"], ["soon", "text"]],
  rank: [["1", "number"], ["9", "number"], ["10", "number"], ["-2.5", "number"], ["5", "text"], ["many", "text"]],
  title: [["own title", "text"], ["zzz", "text"]],
};

describe.skipIf(!isTestDatabase())("query blocks: the old road and runWorkspaceQuery", () => {
  let w: Awaited<ReturnType<typeof standardWorld>>;
  let readers: Record<string, ActorCtx> = {};
  const tags: Array<{ id: string; name: string }> = [];
  const SEED = seedFrom("QUERY_ROADS_SEED"); // replay: QUERY_ROADS_SEED=<n>
  const r = random(SEED);
  const stamp = randomUUID().slice(0, 6);

  beforeAll(async () => {
    w = await standardWorld("query-old-new");
    ownWorkspace = w.ws;
    for (const name of [`course-${stamp}`, `algo-${stamp}`, `ml-${stamp}`, `read-${stamp}`]) {
      tags.push({ id: (await seedClassTag(w.ws, { name })).tagId, name });
    }
    await seedQ(`UPDATE content_nodes SET parent_id = $1 WHERE id = $2`, [tags[0]!.id, tags[1]!.id]); // algo is under course
    await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": true}'::jsonb WHERE id = $1`, [w.spaceA]);
    await q(`UPDATE spaces SET capabilities = capabilities || '{"external_ai": false}'::jsonb WHERE id = $1`, [w.spaceB]);

    const made: Array<{ id: string; title: string }> = [];
    for (let i = 0; i < 90; i++) {
      const space = r.chance(0.75) ? w.spaceA : w.spaceB; // B: the owner only
      const title = i < TITLES.length ? TITLES[i]! : `${r.pick(TITLES)} ${i}`;
      const links = made.length > 0 && r.chance(0.35)
        ? Array.from({ length: 1 + r.int(2) }, () => `[[${r.chance(0.85) ? r.pick(made).title : "Nowhere"}]]`).join(" ")
        : "";
      const id = (await seedQ<{ id: string }>(
        `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id, hidden, updated_at, created_at, deleted_at, order_key)
         VALUES ($1,'manual','content',$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id::text`,
        [w.ws, title, randomUUID(), `text ${"x".repeat(r.int(30))} ${links}`, space, r.chance(0.08), r.pick(STAMPS), r.pick(STAMPS),
          r.chance(0.08) ? new Date() : null, `a${r.pick(["0", "1", "2", "3"])}`],
      )).rows[0]!.id;
      made.push({ id, title });
      for (const tag of tags) if (r.chance(0.25)) await seedQ(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1,$2)`, [id, tag.id]);
      for (const [key, values] of Object.entries(PROPS)) {
        if (!r.chance(key === "title" ? 0.1 : 0.5)) continue;
        const [value, type] = r.pick(values);
        await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source) VALUES ($1,$2,$3,$4,$5,'explicit')`,
          [w.ws, id, key, value, type]);
      }
      if (r.chance(0.6)) {
        for (const actor of [w.owner.id, w.member.id]) {
          if (r.chance(0.6)) {
            await q(`INSERT INTO node_event_meta (node_id, actor_id, last_event_at) VALUES ($1,$2,$3)
                     ON CONFLICT (node_id, actor_id) DO UPDATE SET last_event_at = EXCLUDED.last_event_at`,
              [id, actor, r.chance(0.5) ? r.pick(STAMPS) : new Date(Date.now() - r.int(60) * 86_400_000).toISOString()]);
          }
        }
      }
    }

    const token = await createToken(w.owner.id, { access: "read", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null });
    const opened = await openAs(w.owner, w.ws, { spaces: [{ spaceId: w.spaceA, permission: "view" }] });
    readers = {
      owner: w.owner.ctx, member: w.member.ctx,
      ai: (await resolveBearerActor(token.plaintext, w.ws))!,
      session: (await resolveTemporarySessionActor(opened.credential, w.ws))!,
    };
  }, 120_000);

  afterAll(async () => {
    resetDayClock();
    if (w?.ws) await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [w.ws]);
    await pool.end();
  });

  // ── onden-query ──────────────────────────────────────────────────────────
  function queryBody(rng: Random): NodeQuery {
    const body: NodeQuery = {};
    if (rng.chance(0.6)) body.tags = rng.chance(0.3) ? [rng.pick(tags).name.toUpperCase(), rng.pick(tags).name] : [rng.pick(tags).name];
    if (rng.chance(0.5)) {
      const field = rng.pick(["stage", "due", "rank", "title", "updated_at", "created_at"]);
      const op = rng.pick(["eq", "ne", "contains", "empty", "nempty", "gt", "gte", "lt", "lte"] as const);
      const value = rng.pick(["draft", "2026-11-14", "2026-11-13", "5", "a", "2026-11-13T20:00:00Z", "ml"]);
      body.where = { [field]: rng.chance(0.3) ? value : { op, value } };
    }
    if (rng.chance(0.7)) body.sort = `${rng.chance(0.5) ? "-" : ""}${rng.pick(["title", "updated_at", "created_at", "sort_order", "stage", "due", "rank"])}`;
    if (rng.chance(0.5)) body.limit = 1 + rng.int(8);
    if (rng.chance(0.3)) body.offset = rng.int(12);
    return body;
  }

  it.each(CLOCKS)("onden-query answers as before ($timeZone)", async (clock) => {
    setDayClock(clock);
    const rng = random(SEED + clock.dayStartHour + 7);
    let listed = 0;
    for (let i = 0; i < 60; i++) {
      const body = queryBody(rng);
      for (const [name, reader] of Object.entries(readers)) {
        const old = await runNodeQueryBefore(reader, w.ws, body);
        const now = await runNodeQuery(reader, w.ws, body, { within: null });
        const wire = (res: unknown) => JSON.parse(JSON.stringify(res)) as unknown; // Date and ISO text are the same on the wire
        const oldWire = wire(old) as { rows: Array<{ updated_at: string }> };
        expect(wire(now), `${name} run ${i} ${JSON.stringify(body)}`).toEqual({
          ...oldWire, rows: oldWire.rows.map((row) => ({ ...row, updated_at: new Date(row.updated_at).toISOString() })),
        });
        listed += now.rows.length;
      }
    }
    expect(listed, `seed ${SEED}`).toBeGreaterThan(100); // the comparison compared something
  }, 120_000);

  // ── onden-base ───────────────────────────────────────────────────────────
  type OldNode = BaseEvalNode & { space_id: string | null };
  /** What the app's block evaluated: every live content note the reader has but tasks, in the list's order, with the
   *  event fields the server sends (nodeRowProjection). */
  async function appNotes(reader: ActorCtx) {
    const params: unknown[] = [w.ws];
    const scope = readableScopeSql(reader, "cn", params);
    const rows = (await q<{
      id: string; title: string; markdown: string; space_id: string | null; last_actor: string | null; last_modified_at: string | null;
      recent_actors: string[] | null; tag_ids: string[]; attrs: Record<string, string>; value_types: Record<string, AttributeValueType>; aliases: string[];
    }>(
      `SELECT cn.id::text, cn.title, cn.markdown, cn.space_id::text, em.last_actor, em.last_modified_at, em.recent_actors, '{}'::text[] AS aliases,
              COALESCE((SELECT array_agg(nt.tag_id::text) FROM node_tags nt WHERE nt.node_id = cn.id), '{}') AS tag_ids,
              COALESCE((SELECT jsonb_object_agg(na.key, na.value) FROM node_attributes na WHERE na.node_id = cn.id), '{}'::jsonb) AS attrs,
              COALESCE((SELECT jsonb_object_agg(na.key, na.value_type) FROM node_attributes na WHERE na.node_id = cn.id), '{}'::jsonb) AS value_types
         FROM content_nodes cn
         LEFT JOIN LATERAL (
           SELECT (array_agg(m.actor_id ORDER BY m.last_event_at DESC, m.actor_id))[1] AS last_actor,
                  to_char(max(m.last_event_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_modified_at,
                  array_agg(DISTINCT m.actor_id) FILTER (WHERE m.last_event_at > now() - interval '30 days') AS recent_actors
             FROM node_event_meta m WHERE m.node_id = cn.id::text) em ON true
        WHERE cn.workspace_id = $1 AND cn.node_type = 'content' AND ${scope}
        ORDER BY cn.order_key COLLATE "C", cn.order_stamp COLLATE "C", cn.id`,
      params,
    )).rows;
    return rows.map((n): OldNode => ({
      id: n.id, title: n.title, markdown: n.markdown, node_type: "content", space_id: n.space_id, tag_ids: n.tag_ids,
      // file.tags sorts by the names; the app's array is in no set order, so by name here as in the query.
      class_tag_names: n.tag_ids.map((id) => tags.find((t) => t.id === id)!.name).sort(),
      frontmatter: n.attrs, value_types: n.value_types, last_actor: n.last_actor ?? undefined,
      last_modified_at: n.last_modified_at ?? undefined, recent_actors: n.recent_actors ?? undefined,
    }));
  }

  async function oldRoad(notes: OldNode[], spec: BaseSpec, thisTitle: string | undefined) {
    const members = new Map<string, ReadonlySet<string>>();
    for (const tag of tags) members.set(tag.name.toLowerCase(), new Set(await memberTagIdsNamed(w.ws, [tag.name])));
    return applyView(notes, spec, spec.views[0]!, {
      thisTitle,
      dayReading: dayClock(),
      tagMembers: (name) => members.get(name.toLowerCase()) ?? new Set(),
      linksTo: (node, name) => noteLinksTo(node as OldNode, name, notes.filter((t) => linkNamesNote(name, t))),
    });
  }

  function leaf(rng: Random): string {
    const actor = rng.pick([w.owner.id, w.member.id, "nobody"]);
    const op = () => rng.pick(["==", "!=", ">", ">=", "<", "<="]);
    return rng.pick([
      () => `file.hasTag("${rng.chance(0.9) ? rng.pick(tags).name : "no-such-tag"}")`,
      () => `file.hasTag("${rng.pick(tags).name.toUpperCase()}")`,
      () => `stage ${op()} "${rng.pick(["draft", "done", "ml", "[draft"])}"`,
      () => `note.due ${op()} "${rng.pick(DATES)}"`,
      () => `due ${op()} "${rng.pick(["2026-11-14", "2026-11-13", "soon"])}"`,
      () => `rank ${op()} ${rng.pick(["5", "9", "-2.5"])}`,
      () => `rank ${op()} "5"`,
      () => `title ${op()} "own title"`,
      () => `file.hasLink("${rng.pick([...TITLES, "Nowhere"])}")`,
      () => `file.hasLink(this)`,
      () => `file.modifiedBy("${actor}")`,
      () => `file.lastActor ${rng.pick(["==", "!="])} "${actor}"`,
      () => `file.eventsSince("${rng.pick(["2026-11-13T20:00:00Z", "2026-11-15T12:00:00Z"])}")`,
      () => rng.pick(["true", "false", 'file.inFolder("x")', "nonsense(1)"]),
    ])();
  }

  function filterYaml(rng: Random, indent: string, depth: number): string[] {
    const group = rng.pick(["and", "or", "not"]);
    const lines = [`${indent}${group}:`];
    for (let i = 0; i < 1 + rng.int(2); i++) {
      if (depth < 1 && rng.chance(0.3)) {
        const [head, ...rest] = filterYaml(rng, "", depth + 1);
        lines.push(`${indent}  - ${head}`, ...rest.map((l) => `${indent}    ${l}`));
      } else {
        lines.push(`${indent}  - ${leaf(rng)}`);
      }
    }
    return lines;
  }

  function block(rng: Random): string {
    const lines: string[] = [];
    if (rng.chance(0.8)) lines.push("filters:", ...filterYaml(rng, "  ", 0));
    lines.push("views:", `  - type: ${rng.pick(["table", "list", "cards"])}`);
    const key = rng.pick(["file.name", "title", "note.title", "stage", "note.due", "due", "rank", "file.size", "file.mtime", "file.ctime", "file.tags", "file.links", "file.path", "formula.x", "id"]);
    if (rng.chance(0.8)) lines.push(`    order: ["${rng.chance(0.4) ? "-" : ""}${key}", "stage", "rank"]`);
    if (rng.chance(0.3)) lines.push(`    limit: ${1 + rng.int(9)}`);
    return lines.join("\n");
  }

  it.each(CLOCKS)("onden-base lists what the app's evaluator listed, in its order ($timeZone)", async (clock) => {
    setDayClock(clock);
    const rng = random(SEED + clock.dayStartHour + 99);
    let listed = 0;
    for (const [name, reader] of Object.entries(readers)) {
      const notes = await appNotes(reader);
      for (let i = 0; i < 90; i++) {
        const source = block(rng);
        const thisTitle = rng.pick(TITLES);
        const spec = parseBaseSpec(source);
        const view = spec.views[0]!;
        const old = await oldRoad(notes, spec, thisTitle);
        // Page by a small size, so paging and `limit` are compared too.
        const now: Array<{ id: string; attributes: Record<string, string | null> }> = [];
        let total = 0;
        for (let offset: number | null = 0; offset !== null;) {
          const page = await runBaseBlock(reader, w.ws, { spec, view }, { limit: 7, offset }, { thisTitle, within: null, published: false });
          now.push(...page.rows);
          total = page.total;
          offset = page.next;
        }
        const label = `seed ${SEED} ${name} run ${i} this=${thisTitle}\n${source}`;
        expect(now.map((n) => n.id), label).toEqual(old.map((n) => n.id));
        expect(total, label).toBe(old.length);
        const columns = (view.order ?? []).filter((k) => !isTitleColumn(k));
        expect(now.map((n) => columns.map((k) => n.attributes[k] ?? "")), label)
          .toEqual(old.map((n) => columns.map((k) => String(n.frontmatter?.[k] ?? ""))));
        listed += now.length;
      }
    }
    expect(listed, `seed ${SEED}`).toBeGreaterThan(500);
  }, 300_000);

  // The publish-time freeze read the same evaluator over less: only the listed (published) notes, none hidden from the
  // tree, ties by when a note was made, updated_at as its change time, and nothing about who edited it.
  it.each(CLOCKS)("a published page's frozen onden-base rows are the same, and never a note that is not listed ($timeZone)", async (clock) => {
    setDayClock(clock);
    const rng = random(SEED + clock.dayStartHour + 555);
    const reader = w.owner.ctx;
    const shown = (await q<{ id: string; updated_at: Date }>(
      `SELECT id::text, updated_at FROM content_nodes WHERE workspace_id = $1 AND NOT hidden ORDER BY created_at, id`, [w.ws])).rows;
    const listed = shown.filter(() => rng.chance(0.6)).map((n) => n.id);
    const byId = new Map((await appNotes(reader)).map((n) => [n.id, n]));
    const notes = shown.filter((n) => listed.includes(n.id) && byId.has(n.id)).map((n): OldNode => ({
      ...byId.get(n.id)!, last_actor: undefined, recent_actors: undefined, last_modified_at: n.updated_at.toISOString(),
    }));
    // A [[name]] may name any note the publisher reads, listed or not.
    const all = [...byId.values()];
    const members = new Map<string, ReadonlySet<string>>();
    for (const tag of tags) members.set(tag.name.toLowerCase(), new Set(await memberTagIdsNamed(w.ws, [tag.name])));
    let rows = 0;
    for (let i = 0; i < 60; i++) {
      const source = block(rng);
      const thisTitle = rng.pick(TITLES);
      const spec = parseBaseSpec(source);
      const view = spec.views[0]!;
      const old = applyView(notes, spec, view, {
        thisTitle, dayReading: dayClock(),
        tagMembers: (name) => members.get(name.toLowerCase()) ?? new Set(),
        linksTo: (node, name) => noteLinksTo(node as OldNode, name, all.filter((t) => linkNamesNote(name, t))),
      });
      const now = await runBaseBlock(reader, w.ws, { spec, view }, { limit: 200, offset: 0 }, { thisTitle, within: listed, published: true });
      const label = `seed ${SEED} run ${i} this=${thisTitle}\n${source}`;
      expect(now.rows.map((n) => n.id), label).toEqual(old.map((n) => n.id));
      expect(now.total, label).toBe(old.length);
      expect(now.rows.every((n) => listed.includes(n.id)), label).toBe(true);
      rows += now.rows.length;
    }
    expect(rows, `seed ${SEED}`).toBeGreaterThan(100);
  }, 200_000);

  // ── meant differences ────────────────────────────────────────────────────
  it("eventsSince with a bare date is the workspace's day, not UTC midnight", async () => {
    setDayClock({ timeZone: "Asia/Taipei", dayStartHour: 4 });
    const spec = parseBaseSpec('filters:\n  and:\n    - file.eventsSince("2026-11-14")\nviews:\n  - type: list');
    const note = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id)
       VALUES ($1,'manual','content','early',$2,'',$3) RETURNING id::text`, [w.ws, randomUUID(), w.spaceA])).rows[0]!.id;
    // Taipei 11-14 04:30, which is 11-13 20:30 UTC: the 14th's day, before UTC midnight of the 14th.
    await q(`INSERT INTO node_event_meta (node_id, actor_id, last_event_at) VALUES ($1,$2,'2026-11-13T20:30:00Z')`, [note, w.owner.id]);
    try {
      const now = await runBaseBlock(w.owner.ctx, w.ws, { spec, view: spec.views[0]! }, { limit: 500, offset: 0 }, { within: null, published: false });
      expect(now.rows.map((n) => n.id)).toContain(note);
      const old = await oldRoad(await appNotes(w.owner.ctx), spec, undefined);
      expect(old.map((n) => n.id)).not.toContain(note);
    } finally {
      await seedQ(`DELETE FROM content_nodes WHERE id = $1`, [note]);
    }
  });

  it("two people whose last changes share one moment: the note row and the block name the same one, whichever was stored first", async () => {
    const [first, second] = [w.owner.id, w.member.id].sort((a, b) => (a < b ? -1 : 1)) as [string, string];
    const made: string[] = [];
    try {
      for (const stored of [[first, second], [second, first]]) {
        const note = (await seedQ<{ id: string }>(
          `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id)
           VALUES ($1,'manual','content','together',$2,'',$3) RETURNING id::text`, [w.ws, randomUUID(), w.spaceA])).rows[0]!.id;
        made.push(note);
        for (const actor of stored)
          await q(`INSERT INTO node_event_meta (node_id, actor_id, last_event_at) VALUES ($1,$2,'2026-11-13T20:30:00Z')`, [note, actor]);
      }
      const named = await q<{ last_actor: string }>(
        `SELECT ${NODE_EVENT_META_COLUMNS_SQL} FROM node_event_meta m WHERE m.node_id = ANY($1::text[]) GROUP BY m.node_id`, [made]);
      expect(named.rows.map((r) => r.last_actor)).toEqual([first, first]);
      for (const [who, notes] of [[first, made], [second, []]] as const) {
        const spec = parseBaseSpec(`filters:\n  and:\n    - file.lastActor == "${who}"\nviews:\n  - type: list`);
        const now = await runBaseBlock(w.owner.ctx, w.ws, { spec, view: spec.views[0]! }, { limit: 500, offset: 0 }, { within: null, published: false });
        expect(now.rows.map((n) => n.id).filter((id) => made.includes(id)).sort()).toEqual([...notes].sort());
      }
    } finally {
      await seedQ(`DELETE FROM content_nodes WHERE id = ANY($1::uuid[])`, [made]);
    }
  });

  it.each(["0000-01-01", "-000001-01-01", "+010000-01-01"])("eventsSince(%s), outside the database's years, lists what the app listed, published or not", async (date) => {
    resetDayClock();
    const spec = parseBaseSpec(`filters:\n  and:\n    - file.eventsSince("${date}")\nviews:\n  - type: list`);
    const view = spec.views[0]!;
    const notes = await appNotes(w.owner.ctx);
    const old = (await oldRoad(notes, spec, undefined)).map((n) => n.id);
    const now = await runBaseBlock(w.owner.ctx, w.ws, { spec, view }, { limit: 500, offset: 0 }, { within: null, published: false });
    expect(now.rows.map((n) => n.id)).toEqual(old);
    await runBaseBlock(w.owner.ctx, w.ws, { spec, view }, { limit: 500, offset: 0 }, { within: old, published: true });
  });

  it("a block that asks too much is refused with a reason, not run", () => {
    const many = (n: number, line: (i: number) => string) => `filters:\n  or:\n${Array.from({ length: n }, (_, i) => `    - ${line(i)}`).join("\n")}\nviews:\n  - type: list`;
    const link = (i: number) => `file.hasLink("n${i}")`;
    expect(baseView(many(10, link))).toHaveProperty("view");
    expect(baseView(many(11, link))).toEqual({ problem: "too_big" });
    expect(baseView(many(200, () => link(1)))).toEqual({ problem: "too_big" });
    expect(baseView(many(101, () => "'true'"))).toEqual({ problem: "too_big" });
    expect(baseView(`views:\n  - type: list\n# ${"x".repeat(20_000)}`)).toEqual({ problem: "too_big" });
  });

  it("a reader never gets a note of a space they may not read, whatever the block says", async () => {
    resetDayClock();
    const hidden = new Set((await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND space_id = $2`, [w.ws, w.spaceB])).rows.map((x) => x.id));
    expect(hidden.size).toBeGreaterThan(5);
    const spec = parseBaseSpec('filters:\n  not:\n    - "false"\nviews:\n  - type: list');
    for (const [name, reader] of Object.entries(readers)) {
      const got = await runBaseBlock(reader, w.ws, { spec, view: spec.views[0]! }, { limit: 500, offset: 0 }, { within: null, published: false });
      expect(got.rows.filter((n) => hidden.has(n.id)).length > 0, name).toBe(name === "owner");
    }
  });
});
