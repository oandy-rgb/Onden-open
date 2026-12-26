// Property test of 「一步一發布」: random publish / take-down / move / embed / permission / delete steps, each followed by a
// publish on top of the earlier ones, checked two ways:
//   1. what that chain of publishes serves equals what ONE publish from an empty history serves for the same
//      workspace (the old editions are set aside, published once, then put back so the chain goes on);
//   2. every marked word an anonymous visitor gets (GET /api/site) comes from a note that is on the site now, judged
//      by the independent model (helpers/publishSetModel), and after the publish it is that note's current version.
//      The earlier editions the pages offer (GET /api/site?edition=) are asked too: old versions, but no other notes.
// The second is also asked between the step and its publish: a take-down does not wait for the next publish.
//
// Every note's title and every version of its text carry a word of their own (`zk<run>n<note>t<version>z`,
// `…b<version>z`, and `…s0z` in the slug it starts with), so a word names the note and the version it came from. `publishAnonymousView.property` covers
// pictures, addresses and the candidate between publishes.
//
// Not generated: excerpt embeds (they put one paragraph of a private note on the site on purpose,
// publishExcerptEmbeds), drawings, handwriting, pictures, and changes of members or roles.
//
// Replay: PROPS_SEED=<seed> PROPS_RUNS=<n> (helpers/propsConfig); the failure prints the shrunk list of steps. Nothing
// the steps pick from is ordered by a random id, so a seed draws the same run again.
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { pool, q } from "../../db.js";
import { apiOnError } from "../../httpError.js";
import nodesRouter from "../../routes/nodes.js";
import spacesRouter from "../../routes/spaces.js";
import publishRouter from "../../modules/website/routes.js";
import type { ActorCtx } from "../../types.js";
import { persistActor } from "../helpers/persistActor.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";
import { makeSpace, putInSpace } from "../helpers/spaceFixtures.js";
import { seedQ } from "../helpers/seedQ.js";
import { checkAsync } from "../helpers/propsConfig.js";
import { postVia, publishWithPreview } from "../helpers/publishWithPreview.js";
import { modelPublished, type ModelNode } from "../helpers/publishSetModel.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const DEFAULT_RUNS = 2;
/** A run is about twenty publishes twice over, so a long pass (PROPS_RUNS=5000) is capped to stay inside the time limit. */
const MOST_RUNS = 20;
const NOTES = 5;

let workspaceId = "";
let currentActor: ActorCtx | null = null;
vi.mock("../../db.js", async (original) => ({ ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", currentActor); await next(); });
app.route("/api/nodes", nodesRouter);
app.route("/api/spaces", spacesRouter);
app.route("/api", publishRouter);
registerShippedModules();

const KINDS = ["mark", "unmark", "spaceSwitch", "trash", "undelete", "purge", "move", "reparent", "rename", "edit", "blank", "tag", "tagHide"] as const;
type Kind = typeof KINDS[number];
/** `a` picks the note (among those the step can change), `b` and `c` what it links, embeds or goes under. */
type Op = { kind: Kind; a: number; b: number; c: number };

const opOf = (kind: fc.Arbitrary<Kind>): fc.Arbitrary<Op> =>
  fc.record({ kind, a: fc.nat(1000), b: fc.nat(1000), c: fc.nat(1000) });
/** Every kind once, in a random order, then a few more: a run cannot leave a kind out. `undelete` and `purge` need a
 *  note in the trash, so each of them gets a `trash` somewhere before it. */
const opsArb: fc.Arbitrary<Op[]> = fc.tuple(
  fc.shuffledSubarray([...KINDS], { minLength: KINDS.length }).chain((kinds) => {
    const order: Kind[] = kinds.filter((k) => k !== "trash");
    for (const needs of ["undelete", "purge"] as const) order.splice(order.indexOf(needs), 0, "trash");
    return fc.tuple(...order.map((k) => opOf(fc.constant(k))));
  }),
  fc.array(opOf(fc.constantFrom(...KINDS)), { maxLength: 3 }),
).map(([each, more]) => [...each, ...more]);

type World = {
  run: number; spaces: string[]; tag: string; ids: string[];
  titleVersion: number[]; bodyVersion: number[];
};

let serial = 0;
const word = (w: World, i: number, part: "t" | "b" | "s", version: number) => `zk${w.run}n${i}${part}${version}z`;
const tagWord = (w: World) => `zk${w.run}tagz`;
const titleOf = (w: World, i: number) => `T ${word(w, i, "t", w.titleVersion[i]!)}`;
/** The next version of note `i`'s text: its own word, a link, a note embed, a heading embed and a query list. */
function nextBody(w: World, i: number, link: number, embed: number): string {
  w.bodyVersion[i]!++;
  return [
    `${word(w, i, "b", w.bodyVersion[i]!)} see [[${titleOf(w, link)}]]`,
    `![[${titleOf(w, embed)}]]`,
    `![[${titleOf(w, link)}#part]]`,
    "## part",
    "```onden-query", `tags: ${tagWord(w)}`, "sort: title", "```",
  ].join("\n\n");
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const res = await app.request(path, {
    method, ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
  expect(res.status, `${method} ${path}: ${res.status >= 500 ? await res.clone().text() : ""}`).toBeLessThan(500);
  return res;
}

async function buildWorld(): Promise<World> {
  const run = ++serial;
  workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Publish chain', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
  const admin = await persistActor(workspaceId, { id: "x", name: "Owner", role: "admin", type: "human" });
  currentActor = admin;
  const spaces: string[] = [];
  for (const publish of [true, false]) {
    spaces.push(await makeSpace(workspaceId, `s-${randomUUID()}`, [{ id: admin.id, role: "manager" }], { publish, external_ai: false, backup: true }));
  }
  const w: World = { run, spaces, tag: "", ids: [], titleVersion: Array(NOTES).fill(0), bodyVersion: Array(NOTES).fill(0) };
  w.tag = (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
     VALUES ($1,'manual','class_tag',$2,$2,'') RETURNING id::text`, [workspaceId, tagWord(w)])).rows[0]!.id;
  for (let i = 0; i < NOTES; i++) {
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','content',$2,$3,'') RETURNING id::text`, [workspaceId, titleOf(w, i), `note-${word(w, i, "s", 0)}`])).rows[0]!.id;
    w.ids.push(id);
    await putInSpace(id, w.spaces[i % 3 === 2 ? 1 : 0]!);
    if (i % 2 === 0) await seedQ(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1,$2)`, [id, w.tag]);
  }
  for (let i = 0; i < NOTES; i++) await call("PATCH", `/api/nodes/${w.ids[i]}`, { markdown: nextBody(w, i, (i + 1) % NOTES, (i + 2) % NOTES) });
  return w;
}

type Row = { id: string; markdown: string; parent_id: string | null; space_id: string; hidden: boolean; trashed: boolean; source_type: ModelNode["sourceType"]; flag: "true" | "false" | null; kept: boolean; tagged: boolean };

/** The workspace as stored: what the model judges, and what tells whether a step changed anything. */
async function stored(w: World) {
  const rows = (await q<Row & { title: string }>(
    `SELECT n.id::text, n.title, COALESCE(n.markdown, '') AS markdown, n.parent_id::text, n.space_id::text, n.hidden, n.deleted_at IS NOT NULL AS trashed,
            n.source_type, f.value AS flag,
            EXISTS (SELECT 1 FROM node_attributes k WHERE k.node_id = n.id AND k.key NOT LIKE '\\_%') AS kept,
            EXISTS (SELECT 1 FROM node_tags nt WHERE nt.node_id = n.id AND nt.tag_id = $3) AS tagged
       FROM content_nodes n LEFT JOIN node_attributes f ON f.node_id = n.id AND f.key = '_published'
      WHERE n.workspace_id = $1 AND n.id = ANY($2::uuid[]) ORDER BY array_position($2::uuid[], n.id)`, [workspaceId, w.ids, w.tag])).rows;
  const spaces = (await q<{ id: string; publish: boolean }>(
    `SELECT id::text, COALESCE(capabilities->>'publish' = 'true', false) AS publish FROM spaces WHERE id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], id)`, [w.spaces])).rows;
  const tagHidden = (await q<{ hidden: boolean }>(`SELECT hidden FROM content_nodes WHERE id = $1`, [w.tag])).rows[0]!.hidden;
  return { rows, spaces, tagHidden };
}
type Stored = Awaited<ReturnType<typeof stored>>;

/** The ids on the site now, as the independent model says. */
function onSite(state: Stored): Set<string> {
  const nodes: ModelNode[] = state.rows.map((r) => ({
    space: state.spaces.findIndex((s) => s.id === r.space_id), parent: r.parent_id === null ? null : state.rows.findIndex((p) => p.id === r.parent_id),
    markdown: r.markdown, hidden: r.hidden, flag: r.flag, sourceType: r.source_type, hasKeptAttr: r.kept, deleted: r.trashed,
  }));
  return new Set([...modelPublished(state.spaces, nodes)].map((i) => state.rows[i]!.id));
}

async function apply(w: World, op: Op, state: Stored): Promise<void> {
  const live = state.rows.filter((r) => !r.trashed);
  const pick = <T>(list: T[], n: number): T | undefined => list[n % (list.length || 1)];
  const index = (id: string) => w.ids.indexOf(id);
  const exists = state.rows.map((r) => index(r.id));
  const note = pick(live, op.a);
  const trashRoots = state.rows.filter((n) => n.trashed && !state.rows.some((p) => p.id === n.parent_id && p.trashed));
  switch (op.kind) {
    case "mark": {
      const r = pick(live.filter((n) => n.flag !== "true"), op.a);
      if (r) await call("PUT", `/api/nodes/${r.id}/attributes/_published`, { value: "true", value_type: "bool" });
      break;
    }
    case "unmark": {
      // Mostly a page that is on the site, so there is something to take down.
      const shown = onSite(state);
      const r = pick(live.filter((n) => shown.has(n.id)), op.a) ?? note;
      if (r) await call("PUT", `/api/nodes/${r.id}/attributes/_published`, { value: "false", value_type: "bool" });
      break;
    }
    case "spaceSwitch": {
      const s = state.spaces[op.a % state.spaces.length]!;
      await call("PATCH", `/api/spaces/${s.id}`, { capabilities: { publish: !s.publish } });
      break;
    }
    case "trash": {
      // Mostly a page that is on the site, so that it leaves it (and an undelete brings it back).
      const shown = onSite(state);
      const r = pick(live.filter((n) => shown.has(n.id)), op.a) ?? note;
      if (r) await call("DELETE", `/api/nodes/${r.id}`);
      break;
    }
    case "undelete": {
      const r = pick(trashRoots, op.a);
      if (r) await call("POST", `/api/nodes/${r.id}/undelete`, {});
      break;
    }
    case "purge": {
      const r = pick(trashRoots, op.a);
      if (!r) break;
      const preview = await call("GET", `/api/nodes/${r.id}/purge-preview`);
      if (!preview.ok) break;
      await call("POST", `/api/nodes/${r.id}/purge`, { expected_ids: ((await preview.json()) as { ids: string[] }).ids });
      break;
    }
    case "move": {
      const r = pick(live.filter((n) => n.parent_id === null), op.a) ?? note;
      if (!r) break;
      const to = w.spaces.find((s) => s !== r.space_id)!;
      const epoch = (await q<{ e: string }>(`SELECT membership_epoch::text AS e FROM workspaces WHERE id = $1`, [workspaceId])).rows[0]!.e;
      await call("POST", "/api/spaces/move", { node_id: r.id, to_space_id: to, membership_epoch: epoch });
      break;
    }
    case "reparent": {
      // A note that can go somewhere: under another note of its space, or (with none) back to the top.
      // Never a note below itself: that is refused as a cycle, and a run could then end with nothing reparented.
      const isBelow = (p: Row, n: Row): boolean => {
        for (let up = p.parent_id; up !== null; up = live.find((x) => x.id === up)?.parent_id ?? null) if (up === n.id) return true;
        return false;
      };
      const under = (n: Row) => live.filter((p) => p.id !== n.id && p.space_id === n.space_id && p.id !== n.parent_id && !isBelow(p, n));
      const r = pick(live.filter((n) => under(n).length > 0 || n.parent_id !== null), op.a);
      if (r) await call("PATCH", `/api/nodes/${r.id}`, { parent_id: pick(under(r), op.b)?.id ?? null });
      break;
    }
    case "rename": {
      if (!note) break;
      const i = index(note.id);
      w.titleVersion[i]!++;
      await call("PATCH", `/api/nodes/${note.id}`, { title: titleOf(w, i) });
      break;
    }
    case "edit":
      if (note) await call("PATCH", `/api/nodes/${note.id}`, { markdown: nextBody(w, index(note.id), pick(exists, op.b)!, pick(exists, op.c)!) });
      break;
    case "blank": {
      const r = pick(live.filter((n) => n.markdown !== ""), op.a);
      if (r) await call("PATCH", `/api/nodes/${r.id}`, { markdown: "" });
      break;
    }
    case "tag": if (note) await call(note.tagged ? "DELETE" : "PUT", `/api/nodes/${note.id}/tags/${w.tag}`); break;
    case "tagHide": await call("PATCH", `/api/nodes/${w.tag}`, { hidden: !state.tagHidden }); break;
  }
}

type Node = { id: string; title: string; markdown: string; releases?: Array<{ at: string; id?: string }>; tags?: string[]; query_blocks?: Array<{ rows?: unknown[] }> };
type Payload = { nodes?: Node[]; site_redirects?: unknown; presentation?: { design?: { tag_pages?: Record<string, unknown>; tag_names?: Record<string, unknown> } } };

/** GET /api/site (or one earlier edition of it) with nobody signed in. */
async function visit(edition?: string): Promise<Payload> {
  const signedIn = currentActor;
  currentActor = null;
  try {
    const res = await call("GET", edition ? `/api/site?edition=${edition}` : "/api/site");
    expect(res.status).toBe(200);
    return ((await res.json()) as { payload: Payload }).payload;
  } finally { currentActor = signedIn; }
}

/** Every marked word in `payload` belongs to a note on the site; `current`: and is its current version. Old addresses
 *  (`site_redirects`) keep the slug of an earlier name, so their versions are not asked about. */
function assertWords(w: World, payload: Payload, shown: Set<string>, state: Stored, current: boolean, why: string): void {
  const { site_redirects: redirects, ...content } = payload;
  const blob = JSON.stringify(content);
  for (const [text, strict] of [[blob, current], [JSON.stringify(redirects ?? []), false]] as const) {
    for (const [found, , n, part, version] of text.matchAll(new RegExp(`zk${w.run}n((\\d)(?:([tbs])(\\d+)z)?)`, "g"))) {
      const i = Number(n);
      expect(shown.has(w.ids[i]!), `${why}: the site shows ${found} of note ${i}, which is not on it`).toBe(true);
      if (strict && part && part !== "s") {
        const now = part === "t" ? w.titleVersion[i] : w.bodyVersion[i];
        expect(Number(version), `${why}: the site shows ${found}, an earlier version of note ${i}`).toBe(now);
      }
    }
  }
  for (const id of w.ids) if (!shown.has(id)) expect(blob.includes(id), `${why}: the id of a note not on the site is served`).toBe(false);
  if (state.tagHidden) {
    for (const n of content.nodes ?? []) expect(n.tags ?? [], `${why}: a hidden tag is a chip on a page`).toEqual([]);
    const design = content.presentation?.design;
    for (const list of [design?.tag_pages, design?.tag_names]) expect(Object.keys(list ?? {}), `${why}: a hidden tag has a tag page`).not.toContain(w.tag);
  }
}

const MOST_EDITIONS = 6;

/** The site as it is and the earlier editions its pages offer (newest to oldest, at most `MOST_EDITIONS` spread over
 *  them, so that a run stays short), all judged by `assertWords`. */
async function assertVisit(w: World, state: Stored, shown: Set<string>, current: boolean, why: string): Promise<Payload> {
  const served = await visit();
  assertWords(w, served, shown, state, current, why);
  // Ordered by date: the ids are random.
  const offered = [...new Map((served.nodes ?? []).flatMap((n) => n.releases ?? []).flatMap((r) => r.id ? [[r.id, r.at] as const] : []))]
    .sort(([, a], [, b]) => b.localeCompare(a)).map(([id]) => id);
  const asked = offered.length <= MOST_EDITIONS ? offered
    : Array.from({ length: MOST_EDITIONS }, (_, k) => offered[Math.round(k * (offered.length - 1) / (MOST_EDITIONS - 1))]!);
  for (const edition of asked) {
    const old = await visit(edition);
    assertWords(w, old, shown, state, false, `${why}, in an earlier edition`);
    reached.editionPages += old.nodes?.length ?? 0;
  }
  return served;
}

/** What a publish with no earlier edition serves. The editions there are set aside and put back, so the chain goes on. */
async function publishedFromNothing(): Promise<Payload> {
  const kept = (await q<{ row: string }>(`SELECT to_jsonb(p)::text AS row FROM publish_snapshots p WHERE workspace_id = $1`, [workspaceId])).rows;
  // Deleting an edition takes its media rows with it (cascade), so they are kept and put back too.
  const media = (await q<{ row: string }>(
    `SELECT to_jsonb(m)::text AS row FROM snapshot_media m JOIN publish_snapshots p ON p.id = m.snapshot_id WHERE p.workspace_id = $1`, [workspaceId])).rows;
  await seedQ(`DELETE FROM publish_snapshots WHERE workspace_id = $1`, [workspaceId]);
  expect((await publishWithPreview(postVia(app))).status).toBe(201);
  const fresh = await visit();
  await seedQ(`DELETE FROM publish_snapshots WHERE workspace_id = $1`, [workspaceId]);
  for (const { row } of kept) await seedQ(`INSERT INTO publish_snapshots SELECT * FROM jsonb_populate_record(NULL::publish_snapshots, $1::jsonb)`, [row]);
  for (const { row } of media) await seedQ(`INSERT INTO snapshot_media SELECT * FROM jsonb_populate_record(NULL::snapshot_media, $1::jsonb)`, [row]);
  return fresh;
}

/** Without what is history by design: a page's list of editions and the old addresses that still lead to it. */
function withoutHistory(payload: Payload) {
  const { site_redirects: _old, ...rest } = payload;
  return { ...rest, nodes: (rest.nodes ?? []).map(({ releases: _editions, ...node }) => node) };
}

/** What the runs reached: each kind of step that changed the stored workspace, and the states worth checking. */
const changed = new Map<Kind, number>(KINDS.map((k) => [k, 0]));
const reached = { steps: 0, pages: 0, takenDown: 0, returned: 0, chips: 0, queryRows: 0, tagPages: 0, editionPages: 0, embedsKept: 0, embedsRedacted: 0 };

async function publishAndCheck(w: World, why: string): Promise<Set<string>> {
  expect((await publishWithPreview(postVia(app))).status).toBe(201);
  const state = await stored(w);
  const shown = onSite(state);
  const served = await assertVisit(w, state, shown, true, why);
  const nodes = served.nodes ?? [];
  expect(nodes.map((n) => n.id).sort(), `${why}: the pages after a publish`).toEqual([...shown].sort());
  for (const n of nodes) {
    const i = w.ids.indexOf(n.id);
    expect(n.title, `${why}: title of note ${i}`).toBe(titleOf(w, i));
    if (state.rows.find((r) => r.id === n.id)!.markdown !== "") expect(n.markdown, `${why}: text of note ${i}`).toContain(word(w, i, "b", w.bodyVersion[i]!));
  }
  expect(withoutHistory(served), `${why}: the chain of publishes differs from one publish from nothing`)
    .toEqual(withoutHistory(await publishedFromNothing()));
  reached.pages += nodes.length;
  reached.chips += nodes.filter((n) => n.tags?.length).length;
  reached.queryRows += nodes.filter((n) => n.query_blocks?.some((b) => b.rows?.length)).length;
  reached.tagPages += served.presentation?.design?.tag_pages?.[w.tag] ? 1 : 0;
  // An embed is a paragraph of its own: of a note on the site it is served as a link to it, of any other as the placeholder.
  reached.embedsKept += nodes.filter((n) => /^\[\[T zk[^\]#]*\]\]$/m.test(n.markdown)).length;
  reached.embedsRedacted += nodes.filter((n) => /^(（未公開）|\(private\))$/m.test(n.markdown)).length;
  return shown;
}

async function run(ops: Op[]): Promise<void> {
  const w = await buildWorld();
  let shown = await publishAndCheck(w, "at the start");
  const everGone = new Set<string>();
  const done: string[] = [];
  const step = async (name: string, change: (state: Stored) => Promise<void>) => {
    const before = await stored(w);
    await change(before);
    const after = await stored(w);
    done.push(name);
    const why = `after ${done.join(", ")}`;
    reached.steps++;
    // Before any new publish: what left the site is gone from the last one at once.
    await assertVisit(w, after, onSite(after), false, `${why} (not yet published)`);
    const next = await publishAndCheck(w, why);
    for (const id of shown) if (!next.has(id)) { everGone.add(id); reached.takenDown++; }
    for (const id of next) if (everGone.delete(id)) reached.returned++;
    shown = next;
    return JSON.stringify(after) !== JSON.stringify(before);
  };
  // Every run starts the same way, so that these never depend on the draw: a page under another page, the upper one
  // taken off (its page stays, without naming it) and put back (a page returning), and a page on the site renamed.
  const [upper, lower] = [...shown] as [string, string];
  const flag = (value: "true" | "false") => call("PUT", `/api/nodes/${upper}/attributes/_published`, { value, value_type: "bool" });
  await step("second note under the first", async () => { await call("PATCH", `/api/nodes/${lower}`, { parent_id: upper }); });
  await step("first note off", async () => { await flag("false"); });
  await step("first note back", async () => { await flag("true"); });
  await step("second note renamed", (state) => apply(w, { kind: "rename", a: state.rows.filter((r) => !r.trashed).findIndex((r) => r.id === lower), b: 0, c: 0 }, state));
  for (const op of ops) {
    if (await step(op.kind, (state) => apply(w, op, state))) changed.set(op.kind, changed.get(op.kind)! + 1);
  }
}

describe.skipIf(!isTestDb)("一步一發布 properties (published site)", () => {
  afterAll(async () => { await pool.end(); });

  it("each publish on top of the last equals one from nothing, and shows visitors only words of published notes", async () => {
    await checkAsync(fc.asyncProperty(opsArb, run), process.env.PROPS_RUNS ? MOST_RUNS : DEFAULT_RUNS);
    console.log(`[publishIncremental] steps that changed something: ${[...changed].map(([k, n]) => `${k} ${n}`).join(", ")}; ${JSON.stringify(reached)}`);
    for (const [kind, n] of changed) expect(n, `no ${kind} step changed anything`).toBeGreaterThan(0);
    for (const [name, n] of Object.entries(reached)) expect(n, `the runs never reached ${name}`).toBeGreaterThan(0);
  }, 600_000);
});
