// What the RSS module's and the external calendars' statements STORE, and what they do inside a transaction.
//
// Written against the hand-written SQL before it was rewritten to the typed `db` (be-raw-sql batch 01), and kept
// because those are the two things a rewrite can change without any returned row showing it:
//   1. the stored values and column types (arrays, timestamptz, date, bytea, boolean), read back with pg_typeof;
//   2. that a write made inside a transaction (mutatePersonal) is rolled back with it (db joins the open transaction).
// It also holds the paths no other test reached: shared "seen", dueCalendars, the calendar limit, a calendar
// deleted while it was being fetched.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { q } from "../db.js";
import { mutatePersonal } from "../spine/mutate.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { seedQ } from "./helpers/seedQ.js";
import type { ActorCtx } from "../types.js";
import {
  createSource, writeSourceSettings, removeSource, moveSources, recordFetch, findSource, hasSources, listSources, getSource,
} from "../modules/rss/sources.js";
import { markSeen, linkSavedNote, replaceStagingBody } from "../modules/rss/staging.js";
import { performRssFetch, sweepRssStaging, enqueueDueRssFetches, __setFeedFetchForTests, type ParsedFeed } from "../modules/rss/fetch.js";
import { moduleDefault } from "../modules/rss/destination.js";
import {
  addCalendar, changeCalendar, removeCalendar, listCalendars, getCalendar, loadCalendarUrl, dueCalendars, lastAttemptAt,
  saveFetchResult, eventsBetween, MAX_CALENDARS_PER_PERSON,
} from "../modules/external_calendars/store.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /_test\b/.test(DB) || /onden_test(\?|$)/.test(DB);

class Rollback extends Error {}

const rows = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) => (await q<T>(text, params)).rows;
const one = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) => (await rows<T>(text, params))[0]!;

describe.skipIf(!isTestDb)("rss and external calendars: stored values and transactions", () => {
  const stamp = Date.now();
  let WS = "";
  let owner: ActorCtx;
  let other: ActorCtx;
  let mine = "";     // a shared space the owner edits
  let lab = "";      // a shared space with the shared-"seen" switch on
  const savedKey = process.env.ONDEN_SECRET_KEY;
  let seq = 0;
  /** The transaction these writes run in in production: stamped personal tables (rss_subscriptions, rss_seen) refuse a write outside mutatePersonal. */
  const tx = <T,>(fn: () => Promise<T>) => mutatePersonal({ actor: owner, workspaceId: WS, apply: fn });

  /** A subscription row, written directly (the fixture; createSource is under test elsewhere). */
  const source = async (spaceId = mine, url = `https://feed.test/${stamp}-${++seq}.xml`) =>
    (await seedQ<{ id: string }>(
      `INSERT INTO rss_subscriptions (workspace_id, space_id, title, url, created_by_actor_id) VALUES ($1, $2, $3, $4, $5) RETURNING id::text`,
      [WS, spaceId, `Feed ${seq}`, url, owner.id])).rows[0]!.id;
  const article = async (subscriptionId: string, extra: { seenAt?: string | null; title?: string } = {}) =>
    (await seedQ<{ id: string }>(
      `INSERT INTO rss_staging (workspace_id, subscription_id, guid, title, seen_at) VALUES ($1, $2, $3, $4, $5::timestamptz) RETURNING id::text`,
      [WS, subscriptionId, `g-${randomUUID()}`, extra.title ?? "Article", extra.seenAt ?? null])).rows[0]!.id;

  beforeAll(async () => {
    process.env.ONDEN_SECRET_KEY = randomBytes(32).toString("hex");
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('RSS storage', $1) RETURNING id::text`, [`rss-storage-${randomUUID()}`])).rows[0]!.id;
    await setModulesOn(WS, null);
    owner = await persistActor(WS, { id: "o", name: "Owner", role: "admin", type: "human" });
    other = await persistActor(WS, { id: "x", name: "Other", role: "editor", type: "human" });
    mine = await makeSpace(WS, `Mine ${stamp}`, [{ id: owner.id, permission: "edit" }]);
    lab = await makeSpace(WS, `Lab ${stamp}`, [{ id: owner.id, permission: "edit" }, { id: other.id, permission: "edit" }], { publish: false, external_ai: true, backup: true, shared_seen: true });
  });
  afterAll(() => {
    __setFeedFetchForTests(null);
    if (savedKey === undefined) delete process.env.ONDEN_SECRET_KEY; else process.env.ONDEN_SECRET_KEY = savedKey;
  });

  describe("subscriptions (sources.ts)", () => {
    it("createSource stores the save default as uuid[] (null = none, [] = explicitly none) and the defaults of the other columns", async () => {
      const tags = [randomUUID(), randomUUID()];
      const made = await tx(() => createSource(WS, owner, {
        spaceId: mine, url: `https://feed.test/c1-${stamp}.xml`, title: "With tags", saveDefault: { tagIds: tags, parentId: null }, embed: true, autoDismissDays: 5, fetchIntervalMinutes: 15, voice: "person",
      }));
      const r = await one<{ t: string; v: string; ct: string; has_created: boolean; embed: boolean; days: number; every: number; voice: string; by: string; sp: string }>(
        `SELECT pg_typeof(default_tag_ids)::text AS t, default_tag_ids::text AS v, pg_typeof(created_at)::text AS ct, created_at IS NOT NULL AS has_created,
                embed, auto_dismiss_days AS days, fetch_interval_minutes AS every, voice, created_by_actor_id::text AS by, space_id::text AS sp
           FROM rss_subscriptions WHERE id = $1`, [made.id]);
      expect(r).toMatchObject({ t: "uuid[]", v: `{${tags.join(",")}}`, ct: "timestamp with time zone", has_created: true, embed: true, days: 5, every: 15, voice: "person", by: owner.id, sp: mine });
      // The first fetch is filed on the outbox in the same transaction.
      expect((await one<{ status: string; k: string }>(`SELECT status, dedup_key AS k FROM outbox WHERE id = $1`, [made.outboxId]))).toEqual({ status: "pending", k: `rss_fetch:${made.id}` });

      const bare = await tx(() => createSource(WS, owner, { spaceId: mine, url: `https://feed.test/c2-${stamp}.xml`, title: "Bare" }));
      expect(await one(`SELECT default_tag_ids IS NULL AS tags_null, default_parent_id IS NULL AS parent_null, embed, auto_dismiss_days IS NULL AS days_null, fetch_interval_minutes AS every, voice, auto_tag_id IS NULL AS tag_null FROM rss_subscriptions WHERE id = $1`, [bare.id]))
        .toEqual({ tags_null: true, parent_null: true, embed: false, days_null: true, every: 60, voice: "media", tag_null: true });

      const empty = await tx(() => createSource(WS, owner, { spaceId: mine, url: `https://feed.test/c3-${stamp}.xml`, title: "Empty", saveDefault: { tagIds: [], parentId: null } }));
      expect(await one(`SELECT pg_typeof(default_tag_ids)::text AS t, default_tag_ids::text AS v FROM rss_subscriptions WHERE id = $1`, [empty.id])).toEqual({ t: "uuid[]", v: "{}" });
    });

    it("writeSourceSettings: a save default is a uuid[] (null clears it), alwaysFulltext a boolean, voice and display mode text", async () => {
      const id = await source();
      const tag = randomUUID();
      await tx(() => writeSourceSettings(WS, id, { saveDefault: { tagIds: [tag], parentId: null }, alwaysFulltext: true, voice: "person", displayMode: "video" }));
      expect(await one(`SELECT pg_typeof(default_tag_ids)::text AS t, default_tag_ids::text AS v, always_fulltext AS f, voice, display_mode AS d FROM rss_subscriptions WHERE id = $1`, [id]))
        .toEqual({ t: "uuid[]", v: `{${tag}}`, f: true, voice: "person", d: "video" });
      await tx(() => writeSourceSettings(WS, id, { saveDefault: { tagIds: [], parentId: null } }));
      expect((await one<{ v: string }>(`SELECT default_tag_ids::text AS v FROM rss_subscriptions WHERE id = $1`, [id])).v).toBe("{}");
      await tx(() => writeSourceSettings(WS, id, { saveDefault: null, alwaysFulltext: false }));
      expect(await one(`SELECT default_tag_ids IS NULL AS n, default_parent_id IS NULL AS p, always_fulltext AS f, voice, display_mode AS d FROM rss_subscriptions WHERE id = $1`, [id]))
        .toEqual({ n: true, p: true, f: false, voice: "person", d: "video" });
      // Another workspace's id changes nothing.
      await tx(() => writeSourceSettings(randomUUID(), id, { alwaysFulltext: true }));
      expect((await one<{ f: boolean }>(`SELECT always_fulltext AS f FROM rss_subscriptions WHERE id = $1`, [id])).f).toBe(false);
    });

    it("moveSources moves exactly the listed ids (an array parameter) and nothing for an empty list", async () => {
      const a = await source(); const b = await source(); const c = await source();
      await tx(() => moveSources(WS, [a, b], lab));
      const where = async () => Object.fromEntries((await rows<{ id: string; s: string }>(`SELECT id::text, space_id::text AS s FROM rss_subscriptions WHERE id = ANY($1::uuid[])`, [[a, b, c]])).map((r) => [r.id, r.s]));
      expect(await where()).toEqual({ [a]: lab, [b]: lab, [c]: mine });
      await tx(() => moveSources(WS, [], lab));
      await tx(() => moveSources(randomUUID(), [c], lab));
      expect((await one<{ s: string }>(`SELECT space_id::text AS s FROM rss_subscriptions WHERE id = $1`, [c])).s).toBe(mine);
    });

    it("recordFetch: ok stamps the time (timestamptz) and the validators and clears the error; a failure only notes the error", async () => {
      const id = await source();
      await tx(() => recordFetch(WS, id, { ok: false, error: "boom" }));
      expect(await one(`SELECT last_error AS e, last_fetched_at IS NULL AS never, etag IS NULL AS no_etag FROM rss_subscriptions WHERE id = $1`, [id])).toEqual({ e: "boom", never: true, no_etag: true });
      await tx(() => recordFetch(WS, id, { ok: true, etag: '"abc"', lastModified: "Wed, 01 Jan 2026 00:00:00 GMT" }));
      const r = await one<{ e: string | null; etag: string; lm: string; t: string; fresh: boolean }>(
        `SELECT last_error AS e, etag, last_modified AS lm, pg_typeof(last_fetched_at)::text AS t, abs(extract(epoch FROM now() - last_fetched_at)) < 60 AS fresh FROM rss_subscriptions WHERE id = $1`, [id]);
      expect(r).toEqual({ e: null, etag: '"abc"', lm: "Wed, 01 Jan 2026 00:00:00 GMT", t: "timestamp with time zone", fresh: true });
      await tx(() => recordFetch(WS, id, { ok: false, error: "again" }));
      expect(await one(`SELECT last_error AS e, etag FROM rss_subscriptions WHERE id = $1`, [id])).toEqual({ e: "again", etag: '"abc"' });
      await tx(() => recordFetch(WS, id, { ok: true, etag: null, lastModified: null }));
      expect(await one(`SELECT etag IS NULL AS n, last_modified IS NULL AS m FROM rss_subscriptions WHERE id = $1`, [id])).toEqual({ n: true, m: true });
    });

    it("removeSource deletes the row and its stream buffer, and only in its own workspace", async () => {
      const id = await source();
      const staged = await article(id);
      await tx(() => removeSource(randomUUID(), id));
      expect(await hasSources(WS)).toBe(true);
      expect((await rows(`SELECT 1 FROM rss_subscriptions WHERE id = $1`, [id]))).toHaveLength(1);
      await tx(() => removeSource(WS, id));
      expect(await rows(`SELECT 1 FROM rss_subscriptions WHERE id = $1`, [id])).toHaveLength(0);
      expect(await rows(`SELECT 1 FROM rss_staging WHERE id = $1`, [staged])).toHaveLength(0);
    });

    it("reads: a subscription in a deleted space is inert; findSource matches a feed by its URL key within a space; created_by is text, default tags an array", async () => {
      const dead = await makeSpace(WS, `Dead ${stamp}`, [{ id: owner.id, permission: "edit" }]);
      const inDead = await source(dead);
      const tag = randomUUID();
      const url = `https://feed.test/key-${stamp}/feed/`;
      const live = await source(mine, url);
      await seedQ(`UPDATE rss_subscriptions SET default_tag_ids = $2::uuid[] WHERE id = $1`, [live, [tag]]);
      await seedQ(`UPDATE spaces SET deleted_at = now() WHERE id = $1`, [dead]);

      expect(await findSource(WS, { id: inDead })).toBeNull();
      expect((await listSources(owner, WS)).map((s) => s.id)).not.toContain(inDead);
      expect(await getSource(owner, WS, inDead)).toBeNull();

      const byId = (await findSource(WS, { id: live }))!;
      expect(byId.created_by_actor_id).toBe(owner.id);
      expect(byId.default_tag_ids).toEqual([tag]);
      expect(typeof byId.created_at).toBe("string");
      expect(new Date(byId.created_at).toISOString()).toBe(byId.created_at);
      expect(byId.last_fetched_at).toBeNull();
      expect((await findSource(WS, { url: url.replace(/\/$/, ""), spaceId: mine }))?.id).toBe(live);
      expect(await findSource(WS, { url, spaceId: lab })).toBeNull();
      expect(await findSource(randomUUID(), { id: live })).toBeNull();
    });

    it("listSources is ordered by title then id and bounded by what the actor may read", async () => {
      const ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('RSS list', $1) RETURNING id::text`, [`rss-list-${randomUUID()}`])).rows[0]!.id;
      const a = await persistActor(ws, { id: "a", name: "A", role: "admin", type: "human" });
      const b = await persistActor(ws, { id: "b", name: "B", role: "editor", type: "human" });
      const spaceA = await makeSpace(ws, "A only", [{ id: a.id, permission: "edit" }]);
      const spaceAB = await makeSpace(ws, "A and B", [{ id: a.id, permission: "edit" }, { id: b.id, permission: "view" }]);
      const add = async (space: string, title: string) => (await seedQ<{ id: string }>(
        `INSERT INTO rss_subscriptions (workspace_id, space_id, title, url) VALUES ($1, $2, $3, $4) RETURNING id::text`, [ws, space, title, `https://list.test/${randomUUID()}`])).rows[0]!.id;
      const zed = await add(spaceAB, "Zed"); const same1 = await add(spaceAB, "Same"); const same2 = await add(spaceAB, "Same"); const secret = await add(spaceA, "Aardvark");
      const expectedSame = [same1, same2].sort();
      expect((await listSources(a, ws)).map((s) => s.id)).toEqual([secret, ...expectedSame, zed]);
      expect((await listSources(b, ws)).map((s) => s.id)).toEqual([...expectedSame, zed]);
      expect(await getSource(b, ws, secret)).toBeNull();
      expect((await getSource(b, ws, zed))?.id).toBe(zed);
    });
  });

  describe("the stream buffer (staging.ts, fetch.ts)", () => {
    const seenAtOf = async (id: string) => (await one<{ s: string | null }>(`SELECT seen_at::text AS s FROM rss_staging WHERE id = $1`, [id])).s;
    const personal = async (id: string) => rows<{ actor_id: string; seen: boolean; ts: string }>(`SELECT actor_id::text, seen, pg_typeof(seen_at)::text AS ts FROM rss_seen WHERE (subscription_id, guid) = (SELECT x.subscription_id, x.guid FROM rss_staging x WHERE x.id = $1) ORDER BY actor_id::text`, [id]);

    it("markSeen in a private space: one mark per person (upsert flips it and bumps the time), the stream's own seen_at untouched", async () => {
      const s = await source(mine); const a = await article(s); const b = await article(s);
      await tx(() => markSeen([a, b], owner.id, true));
      expect(await personal(a)).toEqual([{ actor_id: owner.id, seen: true, ts: "timestamp with time zone" }]);
      await seedQ(`UPDATE rss_seen SET seen_at = '2020-01-01T00:00:00Z' WHERE (subscription_id, guid) = (SELECT x.subscription_id, x.guid FROM rss_staging x WHERE x.id = $1)`, [a]);
      await tx(() => markSeen([a], owner.id, false));
      expect((await personal(a)).map((r) => r.seen)).toEqual([false]);
      expect((await one<{ fresh: boolean }>(`SELECT seen_at > '2021-01-01'::timestamptz AS fresh FROM rss_seen WHERE (subscription_id, guid) = (SELECT x.subscription_id, x.guid FROM rss_staging x WHERE x.id = $1)`, [a])).fresh).toBe(true);
      expect(await seenAtOf(a)).toBeNull();
      await tx(() => markSeen([], owner.id, true));
    });

    it("markSeen in a space with the shared-seen switch: the stream's seen_at is set for everyone (the first time kept), personal marks go; unseen clears it", async () => {
      const s = await source(lab); const a = await article(s); const b = await article(s, { seenAt: "2025-05-05T00:00:00Z" });
      await seedQ(`INSERT INTO rss_seen (subscription_id, guid, workspace_id, actor_id, seen) SELECT x.subscription_id, x.guid, x.workspace_id, a.actor, a.seen FROM rss_staging x, (VALUES ($2, false), ($3, true)) a(actor, seen) WHERE x.id = $1`, [a, owner.id, other.id]);
      await tx(() => markSeen([a, b], other.id, true));
      expect(await seenAtOf(a)).not.toBeNull();
      expect((await seenAtOf(b))!.startsWith("2025-05-05")).toBe(true);
      expect(await personal(a)).toEqual([]);
      expect(await personal(b)).toEqual([]);
      await tx(() => markSeen([a, b], owner.id, false));
      expect(await seenAtOf(a)).toBeNull();
      expect(await seenAtOf(b)).toBeNull();
      expect(await personal(a)).toEqual([]);
    });

    it("markSeen with shared and private items in one call marks each its own way", async () => {
      const shared = await article(await source(lab)); const priv = await article(await source(mine));
      await tx(() => markSeen([shared, priv], owner.id, true));
      expect(await seenAtOf(shared)).not.toBeNull();
      expect(await personal(shared)).toEqual([]);
      expect(await seenAtOf(priv)).toBeNull();
      expect((await personal(priv)).map((r) => r.seen)).toEqual([true]);
    });

    it("linkSavedNote and replaceStagingBody write one row, keyed by id and workspace", async () => {
      const a = await article(await source());
      const note = randomUUID();
      await tx(async () => { await linkSavedNote(a, randomUUID(), note); await replaceStagingBody(a, randomUUID(), "x"); });
      expect(await one(`SELECT saved_node_id IS NULL AS n, body FROM rss_staging WHERE id = $1`, [a])).toEqual({ n: true, body: "" });
      // saved_node_id has a foreign key to content_nodes: use a real note.
      const node = (await seedQ<{ id: string }>(`INSERT INTO content_nodes (workspace_id, title, space_id, source_type, node_type, slug) VALUES ($1, 'Saved', $2, 'manual', 'content', 'rss-storage-saved-' || gen_random_uuid()::text) RETURNING id::text`, [WS, mine])).rows[0]!.id;
      await tx(async () => { await linkSavedNote(a, WS, node); await replaceStagingBody(a, WS, "Full text — ünïcode ✓"); });
      expect(await one(`SELECT saved_node_id::text AS n, body FROM rss_staging WHERE id = $1`, [a])).toEqual({ n: node, body: "Full text — ünïcode ✓" });
    });

    it("performRssFetch stores each item once: typed published_at, seen_at only for an old item, relative links resolved, a repeat creates nothing", async () => {
      const id = await source(mine, `https://feed.test/ingest-${stamp}/atom.xml`);
      const recent = new Date(Date.now() - 86_400_000).toISOString();
      const old = new Date(Date.now() - 60 * 86_400_000).toISOString();
      const feed: ParsedFeed = {
        title: "T", etag: '"e1"', lastModified: null, notModified: false,
        items: [
          { guid: "new", title: "New", url: "/posts/new", publishedAt: recent, contentHtml: '<p>Hi <a href="/x">x</a></p>' },
          { guid: "old", title: "Old", url: "https://elsewhere.test/old", publishedAt: old, contentHtml: "<p>Old</p>" },
          { guid: "undated", title: "Undated", url: null, publishedAt: null, contentHtml: "" },
        ],
      };
      __setFeedFetchForTests(async () => feed);
      expect(await performRssFetch({ workspaceId: WS, subscriptionId: id })).toEqual({ created: 3, skipped: 0 });
      const staged = await rows<{ guid: string; url: string | null; t: string; pub: string | null; seen: boolean; body: string; fetched: string }>(
        `SELECT guid, url, pg_typeof(published_at)::text AS t, to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS pub, seen_at IS NOT NULL AS seen, body, pg_typeof(fetched_at)::text AS fetched
           FROM rss_staging WHERE subscription_id = $1 ORDER BY guid`, [id]);
      expect(staged.map((r) => [r.guid, r.url, r.t, r.pub, r.seen, r.fetched])).toEqual([
        ["new", "https://feed.test/posts/new", "timestamp with time zone", recent, false, "timestamp with time zone"],
        ["old", "https://elsewhere.test/old", "timestamp with time zone", old, true, "timestamp with time zone"],
        ["undated", null, "timestamp with time zone", null, false, "timestamp with time zone"],
      ]);
      expect(staged[0]!.body).toContain("https://feed.test/x");
      // The id comes from the feed and the guid, so a second node makes the same row.
      const ids = await rows<{ id: string }>(`SELECT id::text FROM rss_staging WHERE subscription_id = $1 ORDER BY guid`, [id]);
      expect(new Set(ids.map((r) => r.id)).size).toBe(3);
      expect(await performRssFetch({ workspaceId: WS, subscriptionId: id })).toEqual({ created: 0, skipped: 3 });
      expect(await one(`SELECT etag, last_error IS NULL AS ok, last_fetched_at IS NOT NULL AS stamped FROM rss_subscriptions WHERE id = $1`, [id])).toEqual({ etag: '"e1"', ok: true, stamped: true });
    });

    it("sweepRssStaging: ages unseen items by the source's own days, tombstones long-seen ones past the newest 50, keeps saved notes' articles", async () => {
      const id = await source();
      await seedQ(`UPDATE rss_subscriptions SET auto_dismiss_days = 3 WHERE id = $1`, [id]);
      const insertAged = async (n: number, fetchedDaysAgo: number, seenDaysAgo: number | null) => (await seedQ<{ id: string }>(
        `INSERT INTO rss_staging (workspace_id, subscription_id, guid, title, body, fetched_at, published_at, seen_at)
         SELECT $1, $2, $3 || g, 'T', 'body', now() - ($4 || ' days')::interval, now() - ($4 || ' days')::interval,
                CASE WHEN $5::int IS NULL THEN NULL ELSE now() - ($5 || ' days')::interval END
           FROM generate_series(1, $6) g RETURNING id::text`, [WS, id, `sw-${randomUUID()}-`, String(fetchedDaysAgo), seenDaysAgo, n])).rows.map((r) => r.id);
      const unseenOld = await insertAged(2, 10, null);   // older than auto_dismiss_days: ages to seen
      const unseenNew = await insertAged(1, 1, null);    // not yet
      const longSeen = await insertAged(52, 200, 120);   // 52 long-seen: the oldest 2 are beyond the newest-50 floor
      const before = await one<{ n: string }>(`SELECT count(*)::text AS n FROM rss_staging WHERE subscription_id = $1 AND seen_at IS NULL`, [id]);
      expect(before.n).toBe("3");
      const swept = await sweepRssStaging();
      expect(swept.aged).toBeGreaterThanOrEqual(2);
      const state = await rows<{ id: string; seen: boolean; dead: boolean; body: string }>(`SELECT id::text, seen_at IS NOT NULL AS seen, tombstoned_at IS NOT NULL AS dead, body FROM rss_staging WHERE subscription_id = $1`, [id]);
      const by = new Map(state.map((r) => [r.id, r]));
      expect(unseenOld.every((x) => by.get(x)!.seen)).toBe(true);
      expect(unseenNew.every((x) => !by.get(x)!.seen)).toBe(true);
      expect(longSeen.filter((x) => by.get(x)!.dead)).toHaveLength(5); // 55 live rows, the newest 50 stay (the 3 short-lived ones rank first): the 5 oldest long-seen go
      expect(state.filter((r) => r.dead).every((r) => r.body === "")).toBe(true);
    });

    it("enqueueDueRssFetches files one pending intent for a due source in a workspace with the module on, none for one fetched a minute ago", async () => {
      const due = await source();
      const fresh = await source();
      await seedQ(`UPDATE rss_subscriptions SET last_fetched_at = now() WHERE id = $1`, [fresh]);
      await seedQ(`UPDATE rss_subscriptions SET last_fetched_at = now() - interval '2 hours', fetch_interval_minutes = 60 WHERE id = $1`, [due]);
      await enqueueDueRssFetches();
      expect(await rows(`SELECT 1 FROM outbox WHERE dedup_key = $1 AND status = 'pending'`, [`rss_fetch:${due}`])).toHaveLength(1);
      expect(await rows(`SELECT 1 FROM outbox WHERE dedup_key = $1`, [`rss_fetch:${fresh}`])).toHaveLength(0);
    });

    it("moduleDefault is null until the workspace config names a default", async () => {
      expect(await moduleDefault(randomUUID())).toBeNull();
    });
  });

  describe("external calendars (store.ts)", () => {
    const HREF = "https://calendar.example.com/private/TOKEN-1/basic.ics";
    const input = (over: Partial<{ id: string; name: string; color: string; href: string; host: string }> = {}) =>
      ({ id: randomUUID(), name: "Work", color: "#3b82f6", href: HREF, host: "calendar.example.com", ...over });
    beforeAll(async () => { await seedQ(`DELETE FROM external_calendars WHERE actor_id = ANY($1::uuid[])`, [[owner.id, other.id]]); });

    it("addCalendar stores the address as bytea ciphertext that opens back, answers without it, and refuses past the limit", async () => {
      const made = await addCalendar(WS, owner, input());
      expect(made).not.toBe("limit");
      const calendar = made as Exclude<typeof made, "limit">;
      expect(Object.keys(calendar).sort()).toEqual(["color", "enabled", "host", "id", "last_error", "last_fetched_at", "name"]);
      const r = await one<{ t: string; len: number; host: string; enabled: boolean; ct: string }>(
        `SELECT pg_typeof(url_ciphertext)::text AS t, length(url_ciphertext) AS len, url_host AS host, enabled, pg_typeof(created_at)::text AS ct FROM external_calendars WHERE id = $1`, [calendar.id]);
      expect(r).toMatchObject({ t: "bytea", host: "calendar.example.com", enabled: true, ct: "timestamp with time zone" });
      expect(r.len).toBeGreaterThan(HREF.length);
      expect(await loadCalendarUrl(calendar.id)).toBe(HREF);
      // Ciphertext is bound to its row id: the same bytes do not open under another id.
      expect(await loadCalendarUrl(randomUUID())).toBeNull();
      for (let i = 1; i < MAX_CALENDARS_PER_PERSON; i++) await addCalendar(WS, owner, input());
      expect(await addCalendar(WS, owner, input())).toBe("limit");
      expect(await listCalendars(owner)).toHaveLength(MAX_CALENDARS_PER_PERSON);
      await seedQ(`DELETE FROM external_calendars WHERE actor_id = $1`, [owner.id]);
    });

    it("addCalendar with an id that is already someone else's calendar says not found and changes nothing; the same person's id is kept", async () => {
      const theirs = (await addCalendar(WS, other, input())) as { id: string };
      await expect(addCalendar(WS, owner, input({ id: theirs.id, name: "Mine now" }))).rejects.toMatchObject({ status: 404 });
      expect((await getCalendar(other, theirs.id))?.name).toBe("Work");
      expect(await getCalendar(owner, theirs.id)).toBeNull();
      // The same person re-sending the id updates nothing but returns the row (ON CONFLICT … WHERE actor matches).
      const again = (await addCalendar(WS, other, input({ id: theirs.id, name: "Renamed" }))) as { id: string; name: string };
      expect(again).toMatchObject({ id: theirs.id, name: "Work" });
      await seedQ(`DELETE FROM external_calendars WHERE actor_id = $1`, [other.id]);
    });

    it("changeCalendar changes only the fields given (null keeps), only the owner's, and removeCalendar says whether it deleted", async () => {
      const c = (await addCalendar(WS, owner, input())) as { id: string };
      expect(await changeCalendar(WS, owner, c.id, { name: "Renamed" })).toMatchObject({ name: "Renamed", color: "#3b82f6", enabled: true });
      expect(await changeCalendar(WS, owner, c.id, { enabled: false, color: "#000000" })).toMatchObject({ name: "Renamed", color: "#000000", enabled: false });
      expect(await changeCalendar(WS, owner, c.id, {})).toMatchObject({ name: "Renamed", color: "#000000", enabled: false });
      expect(await changeCalendar(WS, other, c.id, { name: "Hijack" })).toBeNull();
      expect((await getCalendar(owner, c.id))?.name).toBe("Renamed");
      expect(await removeCalendar(WS, other, c.id)).toBe(false);
      expect(await removeCalendar(WS, owner, c.id)).toBe(true);
      expect(await removeCalendar(WS, owner, c.id)).toBe(false);
    });

    it("lastAttemptAt: undefined for a calendar that is not yours, null before any attempt, the time after", async () => {
      const c = (await addCalendar(WS, owner, input())) as { id: string };
      expect(await lastAttemptAt(other.id, c.id)).toBeUndefined();
      expect(await lastAttemptAt(owner.id, c.id)).toBeNull();
      await saveFetchResult(WS, c.id, { ok: false, reason: "unreachable" });
      const at = await lastAttemptAt(owner.id, c.id);
      expect(at).toBeInstanceOf(Date);
      expect(Math.abs(Date.now() - at!.getTime())).toBeLessThan(60_000);
      await seedQ(`DELETE FROM external_calendars WHERE actor_id = $1`, [owner.id]);
    });

    it("dueCalendars: switched on and not tried within minAgeMs, never-tried first, at most 200", async () => {
      await seedQ(`DELETE FROM external_calendars WHERE actor_id = ANY($1::uuid[])`, [[owner.id, other.id]]);
      const never = (await addCalendar(WS, owner, input())) as { id: string };
      const old = (await addCalendar(WS, owner, input())) as { id: string };
      const recent = (await addCalendar(WS, other, input())) as { id: string };
      const off = (await addCalendar(WS, other, input())) as { id: string };
      await seedQ(`UPDATE external_calendars SET last_attempt_at = now() - interval '1 hour' WHERE id = $1`, [old.id]);
      await seedQ(`UPDATE external_calendars SET last_attempt_at = now() - interval '10 seconds' WHERE id = $1`, [recent.id]);
      await seedQ(`UPDATE external_calendars SET enabled = false WHERE id = $1`, [off.id]);
      const ours = (await dueCalendars(15 * 60_000)).filter((d) => [never.id, old.id, recent.id, off.id].includes(d.id));
      expect(ours).toEqual([{ id: never.id, workspace_id: WS }, { id: old.id, workspace_id: WS }]);
      const loose = (await dueCalendars(5_000)).filter((d) => [never.id, old.id, recent.id, off.id].includes(d.id)).map((d) => d.id);
      expect(loose).toEqual([never.id, old.id, recent.id]);
      expect((await dueCalendars(0)).length).toBeLessThanOrEqual(200);
      await seedQ(`DELETE FROM external_calendars WHERE actor_id = ANY($1::uuid[])`, [[owner.id, other.id]]);
    });

    it("saveFetchResult stores events with their types, replaces them whole on a good fetch, keeps them on a failed one, ignores a calendar deleted meanwhile", async () => {
      const c = (await addCalendar(WS, owner, input())) as { id: string };
      const instances = [
        { key: "e1", title: "Planning", location: "Room 1", description: "Agenda ✓", allDay: false, startsAt: "2026-03-10T09:00:00.000Z", endsAt: "2026-03-10T10:30:00.000Z", startDate: null, endDate: null },
        { key: "e2", title: "Holiday", location: "", description: "", allDay: true, startsAt: "2026-03-11T00:00:00.000Z", endsAt: "2026-03-13T00:00:00.000Z", startDate: "2026-03-11", endDate: "2026-03-13" },
      ];
      await saveFetchResult(WS, c.id, { ok: true, instances });
      const stored = await rows<{ key: string; all_day: boolean; ts: string; ds: string; s: string; e: string; sd: string | null; ed: string | null; loc: string }>(
        `SELECT instance_key AS key, all_day, pg_typeof(starts_at)::text AS ts, pg_typeof(start_date)::text AS ds,
                to_char(starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS s, to_char(ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS e,
                to_char(start_date, 'YYYY-MM-DD') AS sd, to_char(end_date, 'YYYY-MM-DD') AS ed, location AS loc
           FROM external_calendar_events WHERE calendar_id = $1 ORDER BY instance_key`, [c.id]);
      expect(stored).toEqual([
        { key: "e1", all_day: false, ts: "timestamp with time zone", ds: "date", s: "2026-03-10T09:00:00", e: "2026-03-10T10:30:00", sd: null, ed: null, loc: "Room 1" },
        { key: "e2", all_day: true, ts: "timestamp with time zone", ds: "date", s: "2026-03-11T00:00:00", e: "2026-03-13T00:00:00", sd: "2026-03-11", ed: "2026-03-13", loc: "" },
      ]);
      expect(await one(`SELECT last_error IS NULL AS ok, last_fetched_at IS NOT NULL AS fetched, last_attempt_at IS NOT NULL AS tried FROM external_calendars WHERE id = $1`, [c.id])).toEqual({ ok: true, fetched: true, tried: true });
      const days = await eventsBetween(owner, "2026-03-10", "2026-03-13");
      expect(days.map((d) => [d.title, d.start_day, d.end_day, d.all_day])).toEqual([["Planning", "2026-03-10", "2026-03-10", false], ["Holiday", "2026-03-11", "2026-03-12", true]]);

      // A failed fetch notes the reason and keeps the events.
      await saveFetchResult(WS, c.id, { ok: false, reason: "not_calendar" });
      expect(await one(`SELECT last_error AS e, (SELECT count(*) FROM external_calendar_events WHERE calendar_id = $1)::int AS n FROM external_calendars WHERE id = $1`, [c.id])).toEqual({ e: "not_calendar", n: 2 });
      // A good one replaces them whole and clears the error; a duplicate key within the batch is skipped.
      await saveFetchResult(WS, c.id, { ok: true, instances: [instances[0]!, instances[0]!] });
      expect(await one(`SELECT last_error IS NULL AS ok, (SELECT count(*) FROM external_calendar_events WHERE calendar_id = $1)::int AS n FROM external_calendars WHERE id = $1`, [c.id])).toEqual({ ok: true, n: 1 });
      // More than one insert chunk (200 rows each).
      const many = Array.from({ length: 450 }, (_, i) => ({ ...instances[0]!, key: `m${i}` }));
      await saveFetchResult(WS, c.id, { ok: true, instances: many });
      expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM external_calendar_events WHERE calendar_id = $1`, [c.id])).n).toBe(450);

      // Deleted while the fetch ran: nothing is written for it.
      await seedQ(`DELETE FROM external_calendars WHERE id = $1`, [c.id]);
      await saveFetchResult(WS, c.id, { ok: true, instances });
      expect(await rows(`SELECT 1 FROM external_calendar_events WHERE calendar_id = $1`, [c.id])).toHaveLength(0);
    });
  });

  describe("a write inside a transaction (mutatePersonal) is rolled back with it", () => {
    const stateOf = async () => ({
      sources: await rows(`SELECT id::text, space_id::text, title, default_tag_ids::text, always_fulltext, last_error, etag, last_fetched_at::text FROM rss_subscriptions WHERE workspace_id = $1 ORDER BY id`, [WS]),
      staging: await rows(`SELECT id::text, saved_node_id::text, body, seen_at::text, tombstoned_at::text FROM rss_staging WHERE workspace_id = $1 ORDER BY id`, [WS]),
      seen: await rows(`SELECT subscription_id::text, guid, actor_id::text, seen, seen_at::text FROM rss_seen ORDER BY subscription_id, guid, actor_id`),
      outbox: await rows(`SELECT id::text FROM outbox WHERE workspace_id = $1 ORDER BY id`, [WS]),
      calendars: await rows(`SELECT id::text, name, color, enabled, last_error, last_attempt_at::text, last_fetched_at::text FROM external_calendars WHERE workspace_id = $1 ORDER BY id`, [WS]),
      events: await rows(`SELECT calendar_id::text, instance_key FROM external_calendar_events WHERE calendar_id IN (SELECT id FROM external_calendars WHERE workspace_id = $1) ORDER BY 1, 2`, [WS]),
    });
    /** Run `write` in a transaction that rolls back: the write must show inside it and be gone after. */
    const rollsBack = async (write: () => Promise<unknown>) => {
      const before = await stateOf();
      await expect(tx(async () => {
        await write();
        expect(await stateOf()).not.toEqual(before);
        throw new Rollback();
      })).rejects.toBeInstanceOf(Rollback);
      expect(await stateOf()).toEqual(before);
    };
    const calendarWithEvent = async () => {
      const c = (await addCalendar(WS, owner, { id: randomUUID(), name: "RB", color: "#111111", href: "https://calendar.example.com/rb.ics", host: "calendar.example.com" })) as { id: string };
      await saveFetchResult(WS, c.id, { ok: true, instances: [{ key: "k", title: "T", location: "", description: "", allDay: false, startsAt: "2026-04-01T09:00:00.000Z", endsAt: "2026-04-01T10:00:00.000Z", startDate: null, endDate: null }] });
      return c.id;
    };

    it("createSource (and the outbox intent it files)", async () => {
      await rollsBack(() => createSource(WS, owner, { spaceId: mine, url: `https://feed.test/rb-${stamp}.xml`, title: "RB", saveDefault: { tagIds: [randomUUID()], parentId: null } }));
    });
    it("writeSourceSettings, moveSources, recordFetch, removeSource", async () => {
      const id = await source();
      await rollsBack(() => writeSourceSettings(WS, id, { saveDefault: { tagIds: [randomUUID()], parentId: null } }));
      await rollsBack(() => writeSourceSettings(WS, id, { alwaysFulltext: true }));
      await rollsBack(() => moveSources(WS, [id], lab));
      await rollsBack(() => recordFetch(WS, id, { ok: true, etag: "e", lastModified: null }));
      await rollsBack(() => recordFetch(WS, id, { ok: false, error: "x" }));
      await rollsBack(() => removeSource(WS, id));
    });
    it("markSeen (private and shared), linkSavedNote, replaceStagingBody", async () => {
      const priv = await article(await source(mine)); const shared = await article(await source(lab));
      const node = (await seedQ<{ id: string }>(`INSERT INTO content_nodes (workspace_id, title, space_id, source_type, node_type, slug) VALUES ($1, 'RB note', $2, 'manual', 'content', 'rss-storage-rb-' || gen_random_uuid()::text) RETURNING id::text`, [WS, mine])).rows[0]!.id;
      await rollsBack(() => markSeen([priv], owner.id, true));
      await rollsBack(() => markSeen([shared], owner.id, true));
      await rollsBack(() => linkSavedNote(priv, WS, node));
      await rollsBack(() => replaceStagingBody(priv, WS, "other body"));
    });
    it("performRssFetch and sweepRssStaging", async () => {
      const id = await source();
      __setFeedFetchForTests(async () => ({ title: "t", etag: null, lastModified: null, notModified: false, items: [{ guid: `rb-${randomUUID()}`, title: "RB", url: null, publishedAt: null, contentHtml: "<p>x</p>" }] }));
      await rollsBack(() => performRssFetch({ workspaceId: WS, subscriptionId: id }));
      const aged = (await seedQ<{ id: string }>(
        `INSERT INTO rss_staging (workspace_id, subscription_id, guid, title, fetched_at) VALUES ($1, $2, $3, 'old', now() - interval '90 days') RETURNING id::text`, [WS, id, `rb-old-${randomUUID()}`])).rows[0]!.id;
      await rollsBack(() => sweepRssStaging());
      await seedQ(`DELETE FROM rss_staging WHERE id = $1`, [aged]);
    });
    it("addCalendar, changeCalendar, removeCalendar, saveFetchResult", async () => {
      await rollsBack(() => addCalendar(WS, owner, { id: randomUUID(), name: "RB", color: "#222222", href: "https://calendar.example.com/rb2.ics", host: "calendar.example.com" }));
      const id = await calendarWithEvent();
      await rollsBack(() => changeCalendar(WS, owner, id, { name: "Changed", enabled: false }));
      await rollsBack(() => saveFetchResult(WS, id, { ok: false, reason: "blocked" }));
      await rollsBack(() => saveFetchResult(WS, id, { ok: true, instances: [] }));
      await rollsBack(() => removeCalendar(WS, owner, id));
    });
  });
});
