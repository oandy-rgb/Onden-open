// Everything that can touch the database after a commit or on a timer must be stopped and waited for before the pool ends
// (dbClose.ts onBeforePoolEnd), or be listed here with the reason it cannot write. A new timer, post-commit hook or
// periodic job in product code that does neither fails this test: the way a job that outlives its test was found
// (public CI run 44083441388, "Cannot use a pool after calling end on the pool") was by luck, in a later test file.
//
// Scans product code (not tests) for setTimeout / setInterval / setImmediate / queueMicrotask / startTicker / afterCommit.
// startPeriodicJob is covered once, by backgroundJobs.ts registering "periodic-jobs" (checked below).
// Also for a statement `void name(` / `void a.b(`: work started and not waited for (a History read's statistics refresh, a route's outbox
// drain, both found by a test that failed in some later file). Such a file registers too, or is listed in VOID_CALLS with what it starts.
// An inventory, not proof: a file passes once it contains onBeforePoolEnd( (registering without truly waiting passes; the behaviour is the
// tests of each registrant), and the exemption is per file (a new, unrelated `void` call in a file that registers passes too).
// Not seen: a promise dropped without `void` (an expression statement), `void (async () => …)()`; the runtime backstop is the pool itself:
// a query after pool.end() throws on Postgres, naming the stack of the caller.

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SRC = join(import.meta.dirname, "..", "..");
const TIMER_OR_HOOK = /\b(setTimeout|setInterval|setImmediate|queueMicrotask|startTicker|afterCommit)\(/;
const VOID_CALL = /(^|[;{])\s*void\s+[\w$.]+\(/m;

// Files that use one of them and do not register. The reason says why it cannot write to the database after the pool ends.
// Only shrinks (scripts/ratchetLib.mjs); a file that stops matching must be removed from here (checked below).
// ratchet:list backgroundWriterExceptions
const EXCEPTIONS: Record<string, string> = {
  "db.ts": "afterCommit only notifies in-memory listeners (realtime ticks)",
  "dbPglite.ts": "the connect timeout of the pool itself",
  "routes/aiRuntime.ts": "a 500 ms pause inside a request; no database access of its own",
  "routes/mcpSessions.ts": "an in-connection wait for a message; no database access",
  "services/agentRuntime/api/liveRun.ts": "forgets an in-memory run record; no database access",
  "services/bodySideEffects.ts": "afterCommit only calls queueDispatcher, which registers",
  "services/media.ts": "afterCommit deletes a file from disk; no database access, errors are logged",
  "services/realtime.ts": "coalesces ticks and a heartbeat to in-memory listeners; no database access",
  "services/workspaceTime.ts": "afterCommit only swaps the in-memory clock; its periodic reload runs as a periodic job",
  "spine/txHooks.ts": "the afterCommit mechanism itself; each callback is reviewed where it is registered",
  "ticker.ts": "the one owner of setInterval; callers are listed or register",
  "browser/saveLoop.ts": "browser host: saves a copy to IndexedDB; the host never ends its pool (a reset clears stored copies only)",
  "browser/worker.ts": "browser host: a short wait inside the worker; it never ends its pool",
};

// Files with a `void call(` that do not register: what the call starts, and who waits for it if anyone. "Not waited for" entries are the
// known gaps (work closing does not wait for); the list only shrinks (scripts/ratchetLib.mjs), and an entry that stops matching must go.
// ratchet:list voidCallsNotRegistered
const VOID_CALLS: Record<string, string> = {
  "services/bodySideEffects.ts": "queueDispatcher: the dispatcher's own queue, which registers",
  "routes/inbox.ts": "drainOutbox: the outbox keeps every running drain and registers",
  "services/backupArchive.ts": "removes a scratch directory from disk; no database access",
  "modules/website/routes.ts": "archiver's finalize, awaited through its 'end' event in the same request; no database access",
  "services/exportZip.ts": "not waited for by closing: an export archive's producer, ended by the stream it fills",
  "services/backupRestoreJobs.ts": "not waited for by closing: a restore job (writes); an unfinished one is found at the next start",
  "services/agentTokens.ts": "not waited for by closing: a token's last_used_at UPDATE",
  "services/agentRuntime/api/run.ts": "not waited for by closing: an AI run of a user's API key (writes its session)",
  "server.ts": "not waited for by closing: the boot's note-link index backfill (writes)",
  "routes/aiRuntime.ts": "not waited for by closing: the stream's last message, which reads the session",
  "modules/website/publishing/siteBundle.ts": "not waited for by closing: the published site's bundle build (reads, writes files)",
  "browser/worker.ts": "browser host: it never ends its pool",
  "browser/saveLoop.ts": "browser host: it never ends its pool",
  "browser/queue.ts": "browser host: it never ends its pool",
};

// The registrations that mark their work as started by closing itself (dbClose.ts `startedByClosing`): drained, but left out of the
// "closed the database with background work still running" warning. A job marked so hides real leftover work from that warning, so each one
// is named here with why closing is what starts it. Only shrinks (scripts/ratchetLib.mjs); an entry no registration marks must go.
// ratchet:list startedByClosingJobs
const STARTED_BY_CLOSING: Record<string, string> = {
  "peer-exchange-before-closing": "services/peerSchedule.ts: the device's exchange before closing, which closing's drain itself starts",
};

/** The names of the onBeforePoolEnd registrations in `text` (comment-free code) that set `startedByClosing: true`; a flag set outside such a
 *  registration (in an object built elsewhere and passed in) is reported as "(not in a named registration)". */
function startedByClosingNames(text: string): string[] {
  const names: string[] = [];
  for (const flag of text.matchAll(/\bstartedByClosing\s*:\s*true\b/g)) {
    const before = text.slice(0, flag.index);
    const last = [...before.matchAll(/\bonBeforePoolEnd\(\s*(?:"([^"]+)"|'([^']+)')?/g)].at(-1);
    const name = last?.[1] ?? last?.[2];
    const inside = last !== undefined && !before.slice(last.index).includes("});");
    names.push(name !== undefined && inside ? name : "(not in a named registration)");
  }
  return names;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" || name === "node_modules" ? [] : sourceFiles(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

const code = (text: string) => text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");

const files = sourceFiles(SRC).map((path) => ({ rel: relative(SRC, path).split(sep).join("/"), text: code(readFileSync(path, "utf8")) }));
const using = files.filter((f) => TIMER_OR_HOOK.test(f.text));

describe("background writers register before the pool ends", () => {
  it("every file with a timer or post-commit hook registers with onBeforePoolEnd or is listed with a reason", () => {
    const loose = using.filter((f) => !/\bonBeforePoolEnd\(/.test(f.text) && !(f.rel in EXCEPTIONS)).map((f) => f.rel);
    expect(loose, `${loose.join(", ")}: register what it starts with onBeforePoolEnd (dbClose.ts), or add it to EXCEPTIONS with the reason it cannot write`).toEqual([]);
  });

  it("the exception list has no file that stopped using a timer or hook, or that registers after all", () => {
    const stale = Object.keys(EXCEPTIONS).filter((rel) => {
      const f = using.find((u) => u.rel === rel);
      return !f || /\bonBeforePoolEnd\(/.test(f.text);
    });
    expect(stale, `${stale.join(", ")}: remove from EXCEPTIONS`).toEqual([]);
  });

  it("every file that starts work with `void call(` registers with onBeforePoolEnd or is listed with what it starts", () => {
    const loose = files.filter((f) => VOID_CALL.test(f.text) && !/\bonBeforePoolEnd\(/.test(f.text) && !(f.rel in VOID_CALLS)).map((f) => f.rel);
    expect(loose, `${loose.join(", ")}: keep what the call starts and register a wait with onBeforePoolEnd (dbClose.ts), or add it to VOID_CALLS`).toEqual([]);
  });

  it("the void-call list has no file that stopped starting work that way, or that registers after all", () => {
    const stale = Object.keys(VOID_CALLS).filter((rel) => {
      const f = files.find((u) => u.rel === rel);
      return !f || !VOID_CALL.test(f.text) || /\bonBeforePoolEnd\(/.test(f.text);
    });
    expect(stale, `${stale.join(", ")}: remove from VOID_CALLS`).toEqual([]);
  });

  it("only the jobs listed in STARTED_BY_CLOSING mark their work as started by closing, and every listed one still does", () => {
    const marked = files.flatMap((f) => startedByClosingNames(f.text).map((name) => ({ rel: f.rel, name })));
    const unlisted = marked.filter((m) => !(m.name in STARTED_BY_CLOSING)).map((m) => `${m.rel}: ${m.name}`);
    expect(unlisted, `${unlisted.join(", ")}: startedByClosing hides the job from the warning about work left running; only work closing itself starts may set it (add it to STARTED_BY_CLOSING with why)`).toEqual([]);
    const stale = Object.keys(STARTED_BY_CLOSING).filter((name) => !marked.some((m) => m.name === name));
    expect(stale, `${stale.join(", ")}: remove from STARTED_BY_CLOSING`).toEqual([]);
  });

  it("negative control: a registration under another name that sets startedByClosing, or a flag outside a named registration, is caught", () => {
    const other = `onBeforePoolEnd("outbox-drain", {\n  startedByClosing: true,\n  pending: () => 0,\n  drain: async () => {},\n});`;
    expect(startedByClosingNames(other).filter((name) => !(name in STARTED_BY_CLOSING))).toEqual(["outbox-drain"]);
    const outside = `onBeforePoolEnd("peer-exchange-before-closing", { pending: () => 0, drain: async () => {} });\nconst spec = { startedByClosing: true };`;
    expect(startedByClosingNames(outside)).toEqual(["(not in a named registration)"]);
    const listed = `onBeforePoolEnd("peer-exchange-before-closing", {\n  startedByClosing: true,\n  pending: () => 0,\n});`;
    expect(startedByClosingNames(listed)).toEqual(["peer-exchange-before-closing"]);
  });

  it("periodic jobs are stopped and waited for in one place", () => {
    const jobs = files.find((f) => f.rel === "backgroundJobs.ts")!;
    expect(jobs.text).toMatch(/onBeforePoolEnd\("periodic-jobs"/);
  });
});
