// What one save of a very large note costs (issue #2392): a note the shape of a long bookmark list
// (about 600,000 characters, 13,000 lines, 6,000 links), one character typed in the middle, saved the way the
// editor saves it (lib/data/draftActions.ts → noteWriter.patch → writeQueue → patchedBody: `markdown_patch`).
// Measured on that save: the bytes on the wire, the server's time and where it goes (a CPU profile of the
// request, grouped by function), what each table grows by, and what another device's sync delta carries.
//
// It only measures: nothing here holds the save to a budget yet. The numbers it prints are the ones the
// measurement write-up quotes; the budgets come with the change that acts on them.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { Session } from "node:inspector/promises";
import { describe, it, expect, beforeAll, vi } from "vitest";
import { q, getWorkspaceId } from "../db.js";
import { makePatch } from "@onden/markdown";
import { awaitNodeDispatcher } from "../services/dispatcherQueue.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));

const { app } = await import("../app.js");

function req(path: string, json?: unknown, method = json === undefined ? "GET" : "POST"): Promise<Response> {
  return Promise.resolve(app.request(path, {
    method,
    headers: { origin: "http://localhost", ...(json === undefined ? {} : { "content-type": "application/json" }) },
    body: json === undefined ? undefined : JSON.stringify(json),
  }));
}

/** A bookmark list of about `targetChars` characters and twice as many lines as links (the owner's note: 591,781
 *  characters, 13,205 lines, 6,335 links): sections of link lines, a note line under each. Deterministic. */
function largeBookmarkList(links: number, targetChars: number): string {
  const out: string[] = [];
  let chars = 0;
  for (let i = 0; i < links; i++) {
    if (i % 50 === 0) out.push("", `## 第 ${i / 50 + 1} 組書籤`, "");
    const link = `- [書籤 ${i}:資料結構與系統設計](https://example.com/a/${i}/slug-${i})`;
    const note = `  重點:第 ${i} 筆,記下為什麼收藏、讀到哪裡。`;
    out.push(link, note);
    chars += link.length + note.length + 2;
  }
  for (let i = 0; chars < targetChars; i++) {
    const more = `  補充 ${i}:${"這是一段補足長度的說明文字。".repeat(4)}`;
    out.push(more);
    chars += more.length + 1;
  }
  return out.join("\n");
}

type Frame = { functionName: string; url: string; lineNumber: number };
type ProfileNode = { id: number; callFrame: Frame; hitCount?: number; children?: number[] };

/** Self time per function (ms), from a V8 CPU profile, our source only (node_modules grouped by package). */
function selfTimes(profile: { nodes: ProfileNode[]; samples?: number[]; timeDeltas?: number[] }): { where: string; ms: number }[] {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const totals = new Map<string, number>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  for (let i = 0; i < samples.length; i++) {
    const node = byId.get(samples[i]!);
    if (!node) continue;
    const { functionName, url, lineNumber } = node.callFrame;
    const mod = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(url)?.[1];
    const local = /packages\/(.+)$/.exec(url)?.[1];
    const where = mod ? `[${mod}]` : local ? `${functionName || "(anonymous)"} ${local}:${lineNumber + 1}` : `(${functionName || url || "native"})`;
    totals.set(where, (totals.get(where) ?? 0) + (deltas[i] ?? 0) / 1000);
  }
  return [...totals].map(([where, ms]) => ({ where, ms })).sort((a, b) => b.ms - a.ms);
}

/** Time inside each of our server functions, callees included (ms): where the request's time goes, by step. */
function inclusiveTimes(profile: { nodes: ProfileNode[]; samples?: number[]; timeDeltas?: number[] }): { where: string; ms: number }[] {
  const parent = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const totals = new Map<string, number>();
  const samples = profile.samples ?? [];
  for (let i = 0; i < samples.length; i++) {
    const seen = new Set<string>();
    for (let id: number | undefined = samples[i]; id !== undefined; id = parent.get(id)) {
      const { functionName, url, lineNumber } = byId.get(id)!.callFrame;
      const local = /packages\/(backend\/src\/(?:services|spine|routes)\/.+)$/.exec(url)?.[1];
      if (!local || !functionName) continue;
      const where = `${functionName} ${local}:${lineNumber + 1}`;
      if (seen.has(where)) continue;
      seen.add(where);
      totals.set(where, (totals.get(where) ?? 0) + (profile.timeDeltas?.[i] ?? 0) / 1000);
    }
  }
  return [...totals].map(([where, ms]) => ({ where, ms })).sort((a, b) => b.ms - a.ms);
}

async function tableSizes(): Promise<Map<string, number>> {
  const { rows } = await q<{ name: string; bytes: string }>(
    `SELECT c.relname AS name, pg_total_relation_size(c.oid)::text AS bytes
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND n.nspname = 'public'`);
  return new Map(rows.map((r) => [r.name, Number(r.bytes)]));
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const kb = (bytes: number) => Math.round(bytes / 102.4) / 10;
const utf8 = (s: string) => Buffer.byteLength(s, "utf8");

describe.skipIf(!isTestDb)("one save of a very large note", () => {
  let nodeId = "";
  let text = "";

  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    const wsId = await getWorkspaceId();
    const spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [wsId])).rows[0]!.id;
    text = largeBookmarkList(6_000, 600_000);
    const started = performance.now();
    const res = await req("/api/nodes", { space_id: spaceId, title: `書籤清單 ${Date.now()}`, markdown: text });
    expect(res.status).toBe(201);
    nodeId = ((await res.json()) as { id: string }).id;
    console.log(`[large-note] created: ${text.length} chars, ${text.split("\n").length} lines, ${(text.match(/\]\(https?:/g) ?? []).length} links, ${kb(utf8(text))} KB UTF-8, ${Math.round(performance.now() - started)} ms`);
  }, 300_000);

  it("measures the wire, the server, the history and the sync of a one-character save", async () => {
    const report: Record<string, unknown> = {};
    const middle = Math.floor(text.length / 2);
    const typeAt = (body: string, n: number) => body.slice(0, middle) + "字".repeat(n) + body.slice(middle);

    // 1. The wire. What the editor hands the writer (whole body + base) and what the queue sends (the patch).
    const next = typeAt(text, 1);
    const whole = JSON.stringify({ markdown: next, base_markdown: text });
    const patchStarted = performance.now();
    const patch = makePatch(text, next);
    const patchMs = performance.now() - patchStarted;
    const sent = JSON.stringify({ markdown_patch: patch });
    report.wire = { wholeRequestKB: kb(utf8(whole)), patchRequestBytes: utf8(sent), makePatchMs: Math.round(patchMs * 10) / 10 };

    // 2. The server. Warm up once, then N saves of one more character each, timed; the last one profiled.
    let body = next;
    expect((await req(`/api/nodes/${nodeId}`, { markdown_patch: patch }, "PATCH")).status).toBe(200);
    await awaitNodeDispatcher(nodeId);
    const { rows: [cursorRow] } = await q<{ id: string }>(`SELECT COALESCE(max(id), 0)::text AS id FROM domain_events`);
    const statements = (await q(`SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'`)).rows.length > 0
      && await q(`SELECT pg_stat_statements_reset()`).then(() => true, () => false);
    const before = await tableSizes();
    const times: number[] = [];
    const afterCommit: number[] = [];
    const RUNS = 5;
    for (let i = 0; i < RUNS; i++) {
      const after = body.slice(0, middle) + "字" + body.slice(middle);
      const started = performance.now();
      const res = await req(`/api/nodes/${nodeId}`, { markdown_patch: makePatch(body, after) }, "PATCH");
      times.push(performance.now() - started);
      expect(res.status).toBe(200);
      // The cascade after commit (bodySideEffects.applyBodyChange → syncAuthorizedNodeAttributes): off the request, still per save.
      const answered = performance.now();
      await awaitNodeDispatcher(nodeId);
      afterCommit.push(performance.now() - answered);
      body = after;
    }
    const grown = await tableSizes();
    report.server = { saveMsMedian: Math.round(median(times)), saveMsEach: times.map(Math.round), afterCommitMsMedian: Math.round(median(afterCommit)) };
    report.growthPerSaveKB = Object.fromEntries([...grown]
      .map(([name, bytes]) => [name, kb((bytes - (before.get(name) ?? 0)) / RUNS)] as const)
      .filter(([, k]) => k >= 1).sort((a, b) => b[1] - a[1]));

    // The database's share, per statement (pg_stat_statements, when the server preloads it; CI's image does).
    if (statements) {
      const { rows } = await q<{ query: string; calls: string; ms: string }>(
        `SELECT left(regexp_replace(query, '\\s+', ' ', 'g'), 110) AS query, calls::text, round(total_exec_time::numeric / ${RUNS}, 2)::text AS ms
           FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
          ORDER BY total_exec_time DESC LIMIT 15`);
      const all = await q<{ ms: string; calls: string }>(`SELECT round(sum(total_exec_time)::numeric / ${RUNS}, 1)::text AS ms, (sum(calls) / ${RUNS})::text AS calls
           FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      report.databasePerSave = { ms: Number(all.rows[0]!.ms), statements: Number(all.rows[0]!.calls), top: rows.map((r) => `${r.ms} ms ×${Number(r.calls) / RUNS}  ${r.query}`) };
    }

    const session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 200 });
    await session.post("Profiler.start");
    const after = body.slice(0, middle) + "字" + body.slice(middle);
    const profiledStarted = performance.now();
    const profiledRes = await req(`/api/nodes/${nodeId}`, { markdown_patch: makePatch(body, after) }, "PATCH");
    expect(profiledRes.status).toBe(200);
    const profiledMs = performance.now() - profiledStarted;
    const { profile } = await session.post("Profiler.stop");
    session.disconnect();
    // The answer to the save: the note as the server now holds it, body included.
    (report.wire as Record<string, unknown>).responseKB = kb(utf8(await profiledRes.text()));
    body = after;
    report.profile = { requestMs: Math.round(profiledMs), top: selfTimes(profile as never).filter((r) => !/^\((post|\(idle\)|\(program\)|\(garbage collector\))\)$/.test(r.where)).slice(0, 15).map((r) => `${r.ms.toFixed(1)} ms  ${r.where}`),
      steps: inclusiveTimes(profile as never).slice(0, 30).map((r) => `${r.ms.toFixed(1)} ms  ${r.where}`) };

    // 2b. A save that needs the three-way merge: another device saved a line near the top since this device's base.
    const theirs = "另一台裝置改的這一行" + body;
    expect((await req(`/api/nodes/${nodeId}`, { markdown_patch: makePatch(body, theirs) }, "PATCH")).status).toBe(200);
    await awaitNodeDispatcher(nodeId);
    const mine = body + "\n這台裝置加在最後的一行";
    const mergeStarted = performance.now();
    const merged = await req(`/api/nodes/${nodeId}`, { markdown_patch: makePatch(body, mine) }, "PATCH");
    (report.server as Record<string, unknown>).mergeSaveMs = Math.round(performance.now() - mergeStarted);
    expect(merged.status).toBe(200);
    await awaitNodeDispatcher(nodeId);
    body = "另一台裝置改的這一行" + mine;
    expect(((await merged.json()) as { markdown: string }).markdown).toBe(body);

    // 3. History. What one save keeps: a version row and the body by hash (blobs).
    const versions = await q<{ n: string; distinct_hashes: string }>(
      `SELECT count(*)::text AS n, count(DISTINCT content_hash)::text AS distinct_hashes FROM note_versions WHERE note_id = $1`, [nodeId]);
    const blobs = await q<{ n: string; bytes: string }>(
      `SELECT count(*)::text AS n, COALESCE(sum(size_bytes), 0)::text AS bytes FROM blobs WHERE hash IN (SELECT content_hash FROM note_versions WHERE note_id = $1)`, [nodeId]);
    const stored = await q<{ raw: string; stored: string }>(
      `SELECT sum(octet_length(content))::text AS raw, sum(pg_column_size(content))::text AS stored FROM blobs WHERE hash IN (SELECT content_hash FROM note_versions WHERE note_id = $1)`, [nodeId]);
    report.history = {
      versions: Number(versions.rows[0]!.n), distinctBodies: Number(versions.rows[0]!.distinct_hashes),
      blobs: Number(blobs.rows[0]!.n), blobKBEach: kb(Number(blobs.rows[0]!.bytes) / Math.max(1, Number(blobs.rows[0]!.n))),
      blobStoredKBEach: kb(Number(stored.rows[0]!.stored) / Math.max(1, Number(blobs.rows[0]!.n))),
    };

    // 4. Sync. What another device's delta since before those saves carries for this note.
    const syncStarted = performance.now();
    const delta = await (await req(`/api/sync?since=${cursorRow!.id}`)).text();
    const syncMs = performance.now() - syncStarted;
    const parsed = JSON.parse(delta) as { nodes: { upsert: { id: string; markdown?: string }[] } };
    const row = parsed.nodes.upsert.find((n) => n.id === nodeId);
    report.sync = { deltaKB: kb(utf8(delta)), deltaMs: Math.round(syncMs), carriesWholeBody: row?.markdown === body };

    // 5. Search. What the index on the body (pg_trgm here; pgroonga in production) grew by is in growthPerSaveKB.
    const outbox = await q<{ kind: string; n: string; bytes: string }>(
      `SELECT effect_kind AS kind, count(*)::text AS n, sum(pg_column_size(o.*))::text AS bytes FROM outbox o
        WHERE created_at > now() - interval '10 minutes' GROUP BY 1 ORDER BY 1`).catch(() => ({ rows: [] }));
    report.outbox = outbox.rows.map((r) => `${r.kind}: ${r.n} rows, ${kb(Number(r.bytes))} KB`);

    console.log(`[large-note] ${JSON.stringify(report, null, 2)}`);
    expect((await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [nodeId])).rows[0]!.markdown).toBe(body);
  }, 600_000);
});
