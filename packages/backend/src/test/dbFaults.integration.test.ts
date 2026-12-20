// A real backend process on a real Postgres while the database fails under it, in a seeded random order (owner 2026-12-14).
//
// WHAT RUNS. A centre: the backend's server.ts as its own process (helpers/peerCentreEntry.ts), on a database of its own on the Postgres of DATABASE_URL,
// with its background jobs (the outbox drain under its leader lock, the LISTEN connection of services/rowsChanged.ts). FAULT_DEVICES desktop devices
// (the desktop app's own backend entry, PGlite on disk), each paired and joined to the centre at a random step: the join is one of the operations.
// Helpers: helpers/dbFaults/ (world.ts the processes, postgresFaults.ts the faults, model.ts what each note is expected to be).
//
// EACH STEP. A few random operations (a note created, with or without the id chosen by the app; saved; put in the trash; taken out; deleted for good;
// a write sent again with its Idempotency-Key; on a device a note created or saved, an exchange with the centre; a device joining), and a random fault
// between them or while they are in flight:
//   * one session of the centre's database ended (pg_terminate_backend): any, one inside a transaction, the one holding the leader lock, the LISTEN one;
//   * the whole Postgres going away: the container restarted (FAULT_PG_CONTAINER=<name>, podman or docker), else every session ended and connections
//     refused for a moment;
//   * the centre's process killed (SIGKILL) while a transaction of it is open, and started again.
// A write whose answer was lost to the fault may or may not have happened; the test reads it back and takes what it finds (helpers/dbFaults/model.ts).
//
// AFTER EACH FAULT (once the centre answers again):
//   * the centre's process is still the one that was running (only the kill fault may end it);
//   * every acknowledged write is there, and a write whose answer was lost is wholly there or wholly absent: its Idempotency-Key is stored exactly when its
//     write is, and a create that did not happen left nothing behind (no event, attribute, version, outbox row) — the restore drill's structure checks
//     (scripts/drillInvariants.ts) find nothing, and a fault with no write in flight changes none of its counts or notes;
//   * a write sent again with its key is answered {deduped:true} when it had happened, and a note made with a key exists once;
//   * the background work comes back: the outbox leaves no due row unattempted and buries none, a device's bundle the fault cut is taken or given up (the
//     change-bundle inbox is empty: while it is not, every exchange is answered peer_busy), and the LISTEN connection is open again.
// AT THE END every device exchanges until nothing moves, and every node shows every note as its home node does.
//
// REPLAY. Each run prints its seed; a failure prints the command that replays it:
//   cd packages/backend && FAULT_SEED=<seed> FAULT_RUNS=1 FAULT_STEPS=<n> FAULT_DEVICES=<n> npm run test:db-faults
// What the seed fixes: each step draws from a generator of its own, made from (seed, step), so the fault of every step, the operations of its batch
// and their contents are the seed's whatever happened before; which of several sessions a fault picks draws from a third generator of that step, so
// how often the database was polled in the wait does not shift anything else. What it cannot fix: which session is in flight when the fault lands
// (timing), and so whether an answer is lost; an operation whose note the earlier steps left elsewhere then picks among other notes. A replay retries
// the same story, not the same microseconds. Defaults: the fixed seed DEFAULT_SEED, 1 run of 8 steps with 1 device (the smoke every full
// real-Postgres run carries: the same story on every commit); the nightly job passes a new FAULT_SEED and runs more (.github/workflows/ci.yml
// scheduled-db-faults).
//
// SAFETY: only against a local *_test database (helpers/testDatabase.ts); it makes and drops a database `dbfault_*_test` of its own on that server and
// never touches another database's sessions. FAULT_PG_CONTAINER restarts that container: never name one other work depends on.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { compare, snapshotOf, type Snapshot } from "../../scripts/drillInvariants.js";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";
import { needsPostgresServer } from "./helpers/pgliteSkips.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import type { Browser } from "./helpers/peerProcesses.js";
import { describeShape, known, sameShape, type Note, type Sent, type Shape } from "./helpers/dbFaults/model.js";
import { findSession, onDatabase, serverOutage, sessionsOf, terminateSession, type SessionKind } from "./helpers/dbFaults/postgresFaults.js";
import { Centre, Device, exitOf, idOf, runFolder, tail } from "./helpers/dbFaults/world.js";

const num = (name: string, fallback: number) => (process.env[name] ? Number(process.env[name]) : fallback);
/** The seed of a run that names none: fixed, so a red run on a commit is red again on that commit (docs/agents/testing.md). */
const DEFAULT_SEED = 20261214;
const SEED = num("FAULT_SEED", DEFAULT_SEED);
const RUNS = num("FAULT_RUNS", 1);
const STEPS = num("FAULT_STEPS", 8);
const DEVICES = num("FAULT_DEVICES", 1);
const CONTAINER = process.env.FAULT_PG_CONTAINER || undefined;
/** How long the centre may take to answer again, its background work to resume, its LISTEN connection to come back (it retries at 1 s doubling to 30 s). */
const RECOVERY_MS = 60_000;

const replay = (seed: number) => `cd packages/backend && FAULT_SEED=${seed} FAULT_RUNS=1 FAULT_STEPS=${STEPS} FAULT_DEVICES=${DEVICES}${CONTAINER ? ` FAULT_PG_CONTAINER=${CONTAINER}` : ""} npm run test:db-faults`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Answer = { kind: "ok"; status: number; json: any } | { kind: "refused"; status: number; text: string } | { kind: "lost"; why: string }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function send(to: Browser, method: string, path: string, body: unknown, key: string | null): Promise<Answer> {
  try {
    const res = await to.call(path, { method, body, headers: key ? { "idempotency-key": key } : {} });
    if (res.status >= 200 && res.status < 300) return { kind: "ok", status: res.status, json: res.json };
    if (res.status >= 500) return { kind: "lost", why: `${res.status} ${res.text.slice(0, 160)}` };
    return { kind: "refused", status: res.status, text: res.text.slice(0, 300) };
  } catch (error) {
    return { kind: "lost", why: error instanceof Error ? `${error.message} ${(error.cause as Error | undefined)?.message ?? ""}` : String(error) };
  }
}

type FaultKind = "none" | "session:any" | "session:inTransaction" | "session:leaderLock" | "session:listen" | "outage" | "kill";
const FAULTS: Array<[FaultKind, number]> = [["none", 3], ["session:any", 2], ["session:inTransaction", 2], ["session:leaderLock", 2], ["session:listen", 1], ["outage", 1], ["kill", 1]];
const weighted = <T,>(rng: Rng, xs: Array<[T, number]>): T => {
  let r = rng.next() * xs.reduce((s, [, w]) => s + w, 0);
  for (const [x, w] of xs) { r -= w; if (r < 0) return x; }
  return xs[xs.length - 1]![0];
};

class RunFailure extends Error {}

/** How often each session fault was chosen and how often it found a session to end, over every run of this file: a matcher that stops matching
 *  (helpers/dbFaults/postgresFaults.ts) must not turn the faults into no-ops and the test into a quiet pass. */
const hits: { chosen: Record<string, number>; hit: Record<string, number> } = { chosen: {}, hit: {} };
/** A kind chosen this often with no hit at all is a matcher that no longer matches (each kind hit most of the times it was chosen in local runs). */
const CHOSEN_WITHOUT_A_HIT = 3;

/** The generator of one step of a run (`lane` 1: its fault and operations; lane 2: which session the fault picks), from the run's seed alone. */
const stepRng = (seed: number, step: number, lane: number): Rng => makeRng((seed ^ Math.imul(step + 1, 0x9e3779b1) ^ Math.imul(lane, 0x85ebca6b)) >>> 0);

async function runOnce(seed: number): Promise<void> {
  // replaced at every step (stepRng): what a step draws does not depend on how many draws the steps before it made
  let rng = makeRng(seed);
  let sessionRng = stepRng(seed, -1, 2);
  const story: string[] = [];
  const say = (line: string) => { story.push(line); if (process.env.FAULT_VERBOSE) process.stderr.write(`[db-faults ${seed}] ${line}\n`); };
  const folder = runFolder();
  const centre = new Centre(folder.parent);
  const devices = Array.from({ length: DEVICES }, (_, i) => new Device(`device${i + 1}`, folder.parent));
  const notes: Note[] = [];
  const sent: Sent[] = [];
  /** Writes that had been applied and were sent again with their key in this step, with how many events their note had just before. */
  const resentApplied: Array<{ rec: Sent; events: number }> = [];
  const eventsOf = (id: string) => onDatabase(centre.database, async (c) => Number((await c.query<{ n: string }>(`SELECT count(*) AS n FROM domain_events WHERE target_id = $1`, [id])).rows[0]!.n));
  let made = 0;
  /** A device wrote something the centre may take by itself at any moment (the device's own schedule): the counts of the centre are not still. */
  let devicesMayPush = false;

  const fail = (what: string): never => {
    const logOf = centre.running ? `\n--- the centre's log (${exitOf(centre.running.proc)}) ---\n${tail(centre.running.log)}` : "";
    const deviceLogs = devices.filter((d) => d.running).map((d) => `\n--- ${d.name}'s log (${exitOf(d.running!.proc)}) ---\n${tail(d.running!.log, 2000)}`).join("");
    throw new RunFailure(`${what}\n--- seed ${seed}, what happened (last 30) ---\n${story.slice(-30).join("\n")}${logOf}${deviceLogs}\n--- replay ---\n${replay(seed)}`);
  };
  const browserOf = (home: string): Browser => (home === "centre" ? centre.browser : devices.find((d) => d.name === home)!.browser);
  const token = () => `${rng.int(1e9).toString(36)}-${rng.int(1e9).toString(36)}`;
  const bodyOf = (title: string) => `${title}\n\nline ${token()}\n\nmore ${token()}`;

  // ── operations ──────────────────────────────────────────────────────────────────────────────────────────────────
  /** Send a write and record what it may have done to its note. */
  const write = async (note: Note, req: Omit<Sent, "applied" | "before" | "note">, label: string): Promise<void> => {
    const before = note.possible.length === 1 ? note.possible[0]! : null;
    const rec: Sent = { ...req, note, applied: "unknown", before };
    sent.push(rec);
    const answer = await send(browserOf(note.home), req.method, req.path, req.body, req.key);
    if (answer.kind === "ok") {
      rec.applied = true;
      if (answer.json?.deduped === true) { say(`${label}: deduped`); return; }
      if (req.method === "POST" && req.path === "/api/nodes") note.id = idOf(answer.json);
      note.possible = [before ? req.effect(before) : req.effect({ status: "gone", title: note.title, markdown: "" })];
      if (answer.json && typeof answer.json.markdown === "string") note.possible = [{ ...note.possible[0]!, title: answer.json.title, markdown: answer.json.markdown }];
      say(`${label}: ok`);
    } else if (answer.kind === "refused") {
      rec.applied = false;
      say(`${label}: refused ${answer.status} ${answer.text.slice(0, 80)}`);
    } else {
      const from = before ?? note.possible[0]!;
      note.possible = [from, req.effect(from)];
      say(`${label}: answer lost (${answer.why.slice(0, 100)})`);
    }
  };

  const create = (home: string) => async () => {
    const title = `f${seed}-${++made}`;
    const markdown = bodyOf(title);
    const withId = rng.chance(0.5);
    const note: Note = { id: withId ? randomUUID() : null, home, title, possible: [{ status: "gone", title, markdown: "" }] };
    notes.push(note);
    await write(note, { key: randomUUID(), method: "POST", path: "/api/nodes", body: { ...(withId ? { id: note.id } : {}), title, markdown },
      effect: () => ({ status: "live", title, markdown }) }, `create ${title} on ${home}${withId ? " (its own id)" : ""}`);
  };
  const save = (note: Note) => async () => {
    const markdown = bodyOf(note.title);
    await write(note, { key: randomUUID(), method: "PATCH", path: `/api/nodes/${note.id}`, body: { markdown }, effect: (s) => ({ ...s, markdown }) }, `save ${note.title}`);
  };
  const trash = (note: Note) => async () =>
    write(note, { key: randomUUID(), method: "DELETE", path: `/api/nodes/${note.id}`, effect: (s) => ({ ...s, status: "trashed" }) }, `trash ${note.title}`);
  const untrash = (note: Note) => async () =>
    write(note, { key: randomUUID(), method: "POST", path: `/api/nodes/${note.id}/undelete`, effect: (s) => ({ ...s, status: "live" }) }, `take ${note.title} out of the trash`);
  const purge = (note: Note) => async () => {
    const plan = await send(centre.browser, "GET", `/api/nodes/${note.id}/purge-preview`, undefined, null);
    if (plan.kind !== "ok") { say(`purge ${note.title}: no plan (${plan.kind})`); return; }
    await write(note, { key: randomUUID(), method: "POST", path: `/api/nodes/${note.id}/purge`, body: { expected_ids: plan.json.ids },
      effect: (s) => ({ ...s, status: "gone" }) }, `delete ${note.title} for good`);
  };
  const retry = (rec: Sent) => async () => {
    const note = rec.note;
    const before = note.possible.length === 1 ? note.possible[0]! : null;
    const answer = await send(browserOf(note.home), rec.method, rec.path, rec.body, rec.key);
    const label = `send again ${rec.method} ${rec.path.replace(/[0-9a-f-]{36}/, note.title)} (applied: ${rec.applied})`;
    if (answer.kind === "ok" && answer.json?.deduped === true) {
      // a key is stored exactly when its write is: a write that did not happen (refused, or read back as not done) has no key to find
      if (rec.applied === false) fail(`${label}: answered {deduped:true}, but the first send did not happen (its key was stored without its write)`);
      say(`${label}: deduped`);
      return;
    }
    if (rec.applied === true) {
      // its answer lost to this step's fault: whether the key held is read back with the note's events (resentApplied)
      if (answer.kind === "lost") { say(`${label}: answer lost`); return; }
      fail(`${label}: the first send was applied, the same key ran again (${answer.status})`);
    }
    if (answer.kind === "ok") {
      rec.applied = true;
      if (rec.method === "POST" && rec.path === "/api/nodes") note.id = idOf(answer.json);
      note.possible = [rec.effect(before ?? note.possible[0]!)];
      say(`${label}: ok`);
    } else if (answer.kind === "lost") {
      const from = before ?? note.possible[0]!;
      note.possible = [from, rec.effect(from)];
      say(`${label}: answer lost`);
    } else say(`${label}: refused ${answer.status}`);
  };
  const exchange = (device: Device) => async () => {
    const r = await device.exchange().catch((e: Error) => ({ done: false, step: "fetch", code: e.message }));
    say(`exchange ${device.name}: ${r.done ? "done" : `${r.step}:${r.code}`}`);
  };
  const join = (device: Device) => async () => {
    try { await device.join(centre); say(`${device.name} joined`); } catch (error) { say(`${device.name} join stopped: ${(error as Error).message.slice(0, 120)}`); }
  };

  /** The operations that can run now, with their weights. An operation names the note it writes (or the device it joins): `taken` are those another
   *  operation of the same batch has, so two writes in flight never race on one note (their order would decide the outcome, not the fault). */
  /** `prepare` runs before the batch and before its fault (a read of the test's own). */
  type Op = { run: () => Promise<void>; prepare?: () => Promise<void>; note?: Note; device?: Device };
  const choices = (taken: Set<Note | Device>, joinsDue: Device[]): Array<[Op, number]> => {
    const settled = notes.filter((n) => n.id && !taken.has(n) && n.possible.length === 1);
    const on = (home: string, status: Shape["status"]) => settled.filter((n) => n.home === home && known(n).status === status);
    const out: Array<[Op, number]> = [[{ run: create("centre") }, 3]];
    const live = on("centre", "live"), trashed = on("centre", "trashed");
    const onNote = (f: (n: Note) => () => Promise<void>, n: Note): Op => ({ run: f(n), note: n });
    if (live.length) out.push([onNote(save, rng.pick(live)), 4], [onNote(trash, rng.pick(live)), 1.5]);
    if (trashed.length) out.push([onNote(untrash, rng.pick(trashed)), 0.7], [onNote(purge, rng.pick(trashed)), 0.7]);
    const again = sent.filter((s) => !taken.has(s.note) && s.note.home === "centre" && s.note.possible.length === 1);
    if (again.length) {
      const rec = rng.pick(again);
      // an applied write sent again must write nothing: its note's events are counted before and again once the centre is back (checkCentreNotes), whatever the answer
      const prepare = async () => { if (rec.applied === true && rec.note.id) resentApplied.push({ rec, events: await eventsOf(rec.note.id) }); };
      out.push([{ run: retry(rec), prepare, note: rec.note }, 1.5]);
    }
    for (const d of devices.filter((x) => x.joined && !taken.has(x))) {
      out.push([{ run: async () => { devicesMayPush = true; await create(d.name)(); } }, 0.7], [{ run: exchange(d), device: d }, 1]);
      const mine = on(d.name, "live");
      if (mine.length) { const n = rng.pick(mine); out.push([{ run: async () => { devicesMayPush = true; await save(n)(); }, note: n }, 0.7]); }
    }
    for (const d of joinsDue.filter((x) => !taken.has(x))) out.push([{ run: join(d), device: d }, 2]);
    return out;
  };

  // ── after a fault ───────────────────────────────────────────────────────────────────────────────────────────────
  const until = async (what: string, check: () => Promise<boolean>, withinMs = RECOVERY_MS) => {
    const end = Date.now() + withinMs;
    let last = "";
    for (;;) {
      try { if (await check()) return; } catch (error) { if (error instanceof RunFailure) throw error; last = (error as Error).message; }
      if (Date.now() > end) fail(`${what}: not within ${withinMs / 1000} s${last ? ` (${last})` : ""}`);
      await sleep(250);
    }
  };
  const centreRows = (ids: string[]) => onDatabase(centre.database, async (c) =>
    new Map((await c.query<{ id: string; title: string; markdown: string; trashed: boolean }>(
      `SELECT id::text, title, markdown, deleted_at IS NOT NULL AS trashed FROM content_nodes WHERE id = ANY($1::uuid[])`, [ids])).rows.map((r) => [r.id, r])));
  const shapeOn = (row: { title: string; markdown: string; trashed: boolean } | undefined, title: string): Shape =>
    row ? { status: row.trashed ? "trashed" : "live", title: row.title, markdown: row.markdown } : { status: "gone", title, markdown: "" };

  /** Every note of the centre as its database holds it, against what the test expects; a lost answer is settled by what is found. */
  const checkCentreNotes = async (stepLabel: string) => {
    const mine = notes.filter((n) => n.home === "centre");
    // a create whose answer was lost, without its own id: found by its title (unique in a run); two notes of one title is a create that ran twice
    for (const n of mine.filter((x) => !x.id)) {
      const rows = await onDatabase(centre.database, async (c) => (await c.query<{ id: string }>(`SELECT id::text FROM content_nodes WHERE title = $1 AND node_type = 'content'`, [n.title])).rows);
      if (rows.length > 1) fail(`${stepLabel}: "${n.title}" was made ${rows.length} times by one create (its Idempotency-Key did not hold)`);
      if (rows.length === 1) n.id = rows[0]!.id;
    }
    const rows = await centreRows(mine.filter((n) => n.id).map((n) => n.id!));
    for (const n of mine) {
      const found = shapeOn(n.id ? rows.get(n.id) : undefined, n.title);
      const match = n.possible.find((p) => sameShape(p, found));
      if (!match) fail(`${stepLabel}: "${n.title}" is ${describeShape(found)}; expected ${n.possible.map(describeShape).join(" or ")}`);
      n.possible = [found];
    }
    // whether each write happened is now known: its key is stored exactly when it did (the key and the write commit in one transaction)
    for (const rec of sent.filter((s) => s.note.home === "centre")) {
      if (rec.applied === "unknown") {
        const now = known(rec.note);
        rec.applied = rec.before ? !sameShape(rec.before, now) : now.status !== "gone";
        // a create lost twice over (sent, then sent again) could be either; the note is there, so one of them was
        if (rec.method === "POST" && rec.path === "/api/nodes") rec.applied = now.status !== "gone" || rec.applied;
      }
    }
    const keys = await onDatabase(centre.database, async (c) => new Set((await c.query<{ key: string }>(`SELECT key::text FROM idempotency_keys WHERE key = ANY($1::uuid[])`, [sent.map((s) => s.key)])).rows.map((r) => r.key)));
    for (const rec of sent.filter((s) => s.note.home === "centre" && s.applied !== "unknown")) {
      // a refused write (4xx) spends no key, an applied one always has its key (every write here changes something: none is an "already like that" answer,
      // whose key the app spends apart from any write, spine/idempotency.ts spendIdempotencyKey)
      if (rec.applied === true && !keys.has(rec.key)) fail(`${stepLabel}: ${rec.method} ${rec.path} for "${rec.note.title}" was applied but its Idempotency-Key is not stored`);
      if (rec.applied === false && keys.has(rec.key)) fail(`${stepLabel}: ${rec.method} ${rec.path} for "${rec.note.title}" did not happen but its Idempotency-Key is stored`);
    }
    for (const { rec, events } of resentApplied.splice(0)) {
      const now = await eventsOf(rec.note.id!);
      if (now !== events) fail(`${stepLabel}: ${rec.method} ${rec.path} for "${rec.note.title}" was applied, sent again with its key, and its note's events went ${events} → ${now}`);
    }
    // a create with its own id that did not happen left nothing behind
    const absent = mine.filter((n) => n.id && known(n).status === "gone" && !sent.some((s) => s.note === n && s.path.endsWith("/purge")));
    if (absent.length) {
      const left = await onDatabase(centre.database, async (c) => (await c.query<{ id: string; what: string }>(
        `SELECT target_id AS id, 'event' AS what FROM domain_events WHERE target_id = ANY($1::text[])
         UNION ALL SELECT node_id::text, 'attribute' FROM node_attributes WHERE node_id::text = ANY($1::text[])
         UNION ALL SELECT note_id::text, 'version' FROM note_versions WHERE note_id::text = ANY($1::text[])
         UNION ALL SELECT payload->>'node_id', 'outbox' FROM outbox WHERE payload->>'node_id' = ANY($1::text[])`, [absent.map((n) => n.id!)])).rows);
      if (left.length) fail(`${stepLabel}: a create that did not happen left rows behind: ${left.slice(0, 5).map((r) => `${notes.find((n) => n.id === r.id)?.title} ${r.what}`).join(", ")}`);
    }
    const live = mine.filter((n) => known(n).status === "live").length;
    const counted = await onDatabase(centre.database, async (c) => Number((await c.query<{ n: string }>(`SELECT count(*) AS n FROM content_nodes WHERE title LIKE $1 AND deleted_at IS NULL AND node_type = 'content'`, [`f${seed}-%`])).rows[0]!.n));
    const fromDevices = notes.filter((n) => n.home !== "centre" && n.id).length;
    if (counted < live || counted > live + fromDevices) fail(`${stepLabel}: the centre has ${counted} live notes of this run, the test made ${live} there (and ${fromDevices} on devices)`);
  };

  const structureOf = async () => onDatabase(centre.database, (c) => snapshotOf(c));
  const checkStructure = (stepLabel: string, snap: Snapshot) => {
    const broken = Object.entries(snap.structure).filter(([, ids]) => ids && ids.length);
    if (broken.length) fail(`${stepLabel}: the restore drill's structure checks fail: ${broken.map(([k, ids]) => `${k} (${ids!.length})`).join(", ")}`);
  };

  const backgroundResumes = async (stepLabel: string) => {
    await until(`${stepLabel}: the outbox drain (leader-locked) takes up every due row`, async () => onDatabase(centre.database, async (c) => {
      const r = (await c.query<{ overdue: string; dead: string }>(
        `SELECT count(*) FILTER (WHERE status = 'pending' AND next_attempt_at < now() - interval '10 seconds') AS overdue, count(*) FILTER (WHERE status = 'dead') AS dead FROM outbox`)).rows[0]!;
      if (Number(r.dead)) fail(`${stepLabel}: ${r.dead} outbox row(s) buried as dead`);
      return Number(r.overdue) === 0;
    }));
    // a bundle a device was pushing when the fault came is taken or given up, not left in the inbox (where every exchange is answered peer_busy)
    await until(`${stepLabel}: the centre's change-bundle inbox is empty again`, async () => onDatabase(centre.database, async (c) =>
      Number((await c.query<{ n: string }>(`SELECT count(*) AS n FROM sync_inbox WHERE kind <> 'outcome'`)).rows[0]!.n) === 0));
    await until(`${stepLabel}: the centre listens for row changes again`, async () => (await sessionsOf(centre.database)).some((s) => /^LISTEN /i.test(s.query)));
  };

  const recover = async (stepLabel: string, killed: boolean) => {
    if (killed) {
      say("the centre starts again");
      await centre.start().catch((e: Error) => fail(`${stepLabel}: the centre did not start again: ${e.message}`));
    } else if (!centre.alive()) {
      fail(`${stepLabel}: the centre's process ended (${exitOf(centre.running!.proc)}); only the kill fault may end it`);
    }
    await until(`${stepLabel}: the centre answers a read again`, async () => {
      if (!centre.alive()) fail(`${stepLabel}: the centre's process ended (${exitOf(centre.running!.proc)}); only the kill fault may end it`);
      return (await centre.browser.call("/api/spaces")).status === 200;
    });
    // the faults land after an op's answer too: a session ended while idle in the pool must not take the process down a moment later
    await sleep(300);
    if (!centre.alive()) fail(`${stepLabel}: the centre's process ended (${exitOf(centre.running!.proc)}) after it answered again`);
    for (const d of devices) if (!d.alive()) fail(`${stepLabel}: ${d.name}'s process ended (${exitOf(d.running!.proc)}):\n${tail(d.running!.log, 2000)}`);
  };

  // ── the faults ──────────────────────────────────────────────────────────────────────────────────────────────────
  const pick = (n: number) => sessionRng.int(n);
  const fault = async (kind: FaultKind): Promise<{ killed: boolean }> => {
    if (kind === "none") return { killed: false };
    if (kind.startsWith("session:")) {
      const which = kind.slice("session:".length) as SessionKind;
      const hit = await terminateSession(centre.database, which, pick, which === "leaderLock" ? 8000 : which === "any" || which === "listen" ? 2000 : 3000);
      hits.chosen[which] = (hits.chosen[which] ?? 0) + 1;
      if (hit) hits.hit[which] = (hits.hit[which] ?? 0) + 1;
      say(hit ? `fault: ended the ${which} session (${hit.state ?? "?"}: ${hit.query.slice(0, 60)})` : `fault: no ${which} session showed up to end`);
      return { killed: false };
    }
    if (kind === "outage") {
      say(`fault: Postgres went away (${await serverOutage(centre.database, 500 + rng.int(2500), CONTAINER)})`);
      return { killed: false };
    }
    const open = await findSession(centre.database, "inTransaction", pick, 3000);
    await centre.kill();
    say(`fault: killed the centre${open ? ` with a transaction open (${open.query.slice(0, 60)})` : " (no transaction showed up in time)"}`);
    return { killed: true };
  };

  // ── the run ─────────────────────────────────────────────────────────────────────────────────────────────────────
  try {
    await centre.create();
    await centre.browser.signUp("owner@centre.test");
    // all settled before anything throws: `finally` stops every device, and a sibling still starting would outlive it
    const started = await Promise.allSettled(devices.map((d) => d.create()));
    const notStarted = started.find((r) => r.status === "rejected");
    if (notStarted) throw (notStarted as PromiseRejectedResult).reason;
    const joinAt = new Map(devices.map((d, i) => [d, i === 0 ? rng.int(Math.max(1, Math.floor(STEPS / 2))) : rng.int(STEPS)]));
    say(`seed ${seed}: ${STEPS} steps, ${DEVICES} device(s) joining at steps ${[...joinAt.values()].join(", ")}`);

    for (let step = 0; step < STEPS; step++) {
      const stepLabel = `step ${step + 1}`;
      rng = stepRng(seed, step, 1);
      sessionRng = stepRng(seed, step, 2);
      const kind = weighted(rng, FAULTS);
      const during = kind !== "none" && kind !== "session:listen" && rng.chance(kind === "kill" || kind.endsWith("inTransaction") || kind.endsWith("leaderLock") ? 1 : 0.5);
      const taken = new Set<Note | Device>();
      const joinsDue = devices.filter((d) => !d.joined && joinAt.get(d)! <= step);
      const batch: Op[] = [];
      for (let i = 0, n = during ? 2 + rng.int(3) : 1 + rng.int(3); i < n; i++) {
        const op = weighted(rng, choices(taken, joinsDue));
        batch.push(op);
        if (op.note) taken.add(op.note);
        if (op.device) taken.add(op.device);
      }
      say(`${stepLabel}: ${kind}${during ? " during the operations" : " after them"}`);
      let killed = false;
      if (during) {
        for (const op of batch) await op.prepare?.();
        const running = Promise.allSettled(batch.map((op) => op.run()));
        ({ killed } = await fault(kind));
        const failed = (await running).find((r) => r.status === "rejected");
        if (failed) throw (failed as PromiseRejectedResult).reason;
        await recover(stepLabel, killed);
        await checkCentreNotes(stepLabel);
        checkStructure(stepLabel, await structureOf());
        await backgroundResumes(stepLabel);
        continue;
      }
      for (const op of batch) { await op.prepare?.(); await op.run(); }
      if (kind === "none") { await checkCentreNotes(stepLabel); continue; }
      // Nothing in flight: the fault meets the database as the answered operations left it, and must change none of it. A device's own schedule may push
      // its writes at any moment, so each joined device exchanges first; one that does not finish leaves the counts unchecked this step.
      if (devicesMayPush) {
        const results = await Promise.all(devices.filter((d) => d.joined).map((d) => d.exchange().catch(() => ({ done: false }))));
        devicesMayPush = !results.every((r) => r.done);
      }
      await backgroundResumes(stepLabel);
      const before = devicesMayPush ? null : await structureOf();
      ({ killed } = await fault(kind));
      await recover(stepLabel, killed);
      await backgroundResumes(stepLabel);
      const after = await structureOf();
      checkStructure(stepLabel, after);
      if (before) {
        const verdict = compare(before, after, {});
        if (verdict.failures) fail(`${stepLabel}: a fault with nothing in flight changed the database:\n${verdict.lines.filter((l) => l.startsWith("✗")).join("\n")}`);
      }
      await checkCentreNotes(stepLabel);
    }

    // ── the end: everyone joins, exchanges until nothing moves, and every node shows every note as its home does ──
    for (const d of devices.filter((x) => !x.joined)) {
      await until(`${d.name} joins at the end`, async () => { await join(d)(); return d.joined; });
    }
    const quietBy = Date.now() + 30_000;
    for (;;) {
      if (Date.now() > quietBy) fail("the exchanges did not go quiet within 30 s");
      let moved = false;
      for (const d of devices) {
        const r = await d.exchange();
        if (!r.done) { moved = true; say(`final exchange ${d.name}: ${r.step}:${r.code}`); await sleep(1000); continue; }
        if ((r.pulled?.stored ?? 0) + (r.pushed?.stored ?? 0) > 0) moved = true;
      }
      if (!moved) break;
    }
    await checkCentreNotes("at the end");
    checkStructure("at the end", await structureOf());
    const nodes: Array<[string, Browser]> = [["centre", centre.browser], ...devices.map((d) => [d.name, d.browser] as [string, Browser])];
    for (const note of notes) {
      // a note whose create a device never answered is not known by id: the device's own read decides it
      if (!note.id) continue;
      const home = note.home === "centre" ? known(note) : await readOn(browserOf(note.home), note);
      if (note.home !== "centre") {
        const match = note.possible.find((p) => sameShape(p, home) || (p.status !== "live" && home.status !== "live"));
        if (!match) fail(`at the end: "${note.title}" on its device is ${describeShape(home)}; expected ${note.possible.map(describeShape).join(" or ")}`);
      }
      for (const [name, browser] of nodes) {
        const there = await readOn(browser, note);
        const same = home.status === "live" ? sameShape(there, home) : there.status !== "live";
        if (!same) fail(`at the end: "${note.title}" (home ${note.home}) is ${describeShape(there)} on ${name}, ${describeShape(home)} at home`);
      }
    }
    say(`done: ${notes.length} notes, ${sent.length} writes`);
  } finally {
    for (const d of devices) d.stop();
    await centre.drop();
    folder.cleanUp();
  }
}

/** A note as `browser`'s node shows it: live with its title and text, or not live (in the trash or gone: a node's reads do not tell them apart). */
async function readOn(browser: Browser, note: Note): Promise<Shape> {
  const res = await browser.call(`/api/nodes/${note.id}`);
  if (res.status === 200) return { status: "live", title: res.json.title, markdown: res.json.markdown };
  if (res.status === 404 || res.status === 410) return { status: "gone", title: note.title, markdown: "" };
  throw new Error(`reading "${note.title}" answered ${res.status} ${res.text.slice(0, 200)}`);
}

describe.skipIf(!isTestDatabase())("a real backend on a real Postgres that fails under it (seeded, replayable)", () => {
  it.skipIf(needsPostgresServer)("needs a Postgres server (ends its sessions, refuses connections): after every fault the process lives, acknowledged writes stay whole, keys hold, background work resumes, and the nodes end equal", async () => {
    console.log(`[db-faults] FAULT_SEED=${SEED} FAULT_RUNS=${RUNS} FAULT_STEPS=${STEPS} FAULT_DEVICES=${DEVICES}${CONTAINER ? ` FAULT_PG_CONTAINER=${CONTAINER}` : ""}`);
    for (let r = 0; r < RUNS; r++) {
      const seed = (SEED + r) >>> 0;
      const started = Date.now();
      try {
        await runOnce(seed);
      } catch (error) {
        // fail() already carries the seed and the replay; anything else thrown on the way (a refused operation, a lost exchange) gets them here
        if (error instanceof RunFailure) throw error;
        throw new Error(`${error instanceof Error ? error.message : String(error)}\n--- seed ${seed}, replay ---\n${replay(seed)}`, { cause: error });
      }
      console.log(`[db-faults] run ${r + 1}/${RUNS} seed ${seed}: passed in ${Math.round((Date.now() - started) / 1000)} s`);
    }
    expect(RUNS).toBeGreaterThan(0);
    console.log(`[db-faults] sessions ended, by kind (hit/chosen): ${Object.keys(hits.chosen).sort().map((k) => `${k} ${hits.hit[k] ?? 0}/${hits.chosen[k]}`).join(", ")}`);
    const neverHit = Object.keys(hits.chosen).filter((k) => hits.chosen[k]! >= CHOSEN_WITHOUT_A_HIT && !hits.hit[k]);
    expect(neverHit, "session faults chosen several times that never found a session to end").toEqual([]);
  }, RUNS * (300_000 + STEPS * 120_000));
});
