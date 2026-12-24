// A page whose notes the backend on this device keeps (lib/hostCapabilities.ts "localNode") does not load sql.js
// (docs/architecture/proposals/phone-pglite-node-2026-11-30.md §6 step 6's guard; local-node-account-mode-2026-12-07.md §3.2).
// sql.js runs only in the local copy's worker (lib/localDbWorker.ts), and that worker is started in one place (lib/localDb.ts
// getWorker), which refuses on such a page. So: the files that use sql.js are loaded only by that worker; the worker is started
// only there; nothing the page runs on such a page starts it; and only the shell decides the page's kind.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { relative } from "node:path";
import { importsOf } from "./importGraph";
import { findUses, readSource, sourceFiles, SRC } from "./sources";

const SQL_SIDE_ENTRY = "lib/localDbWorker.ts";

describe("sql.js stays inside the local copy's worker", () => {
  const files = sourceFiles(".");
  const usesSqlJs = files.filter((file) => /from\s+["']sql\.js["']|import\(\s*["']sql\.js["']\s*\)|sql-wasm/.test(readSource(file))).map((file) => relative(SRC, file));

  it("only the worker's own files use it", () => {
    expect(usesSqlJs).toContain(SQL_SIDE_ENTRY);
    // every file that names sql.js is reached at load time from the worker, never from a page file
    const reached = new Set<string>([SQL_SIDE_ENTRY]);
    const queue = [SQL_SIDE_ENTRY];
    while (queue.length) {
      const next = queue.pop()!;
      for (const use of importsOf(`${SRC}/${next}`)) {
        const to = relative(SRC, use.to);
        if (!reached.has(to)) { reached.add(to); queue.push(to); }
      }
    }
    expect(usesSqlJs.filter((file) => !reached.has(file))).toEqual([]);
  });

  it("no page file loads a file that uses it (type-only imports and the worker's URL are not loads)", () => {
    const sqlSide = new Set(usesSqlJs);
    const loads = files.flatMap((file) => {
      const from = relative(SRC, file);
      if (sqlSide.has(from)) return [];
      return importsOf(file).filter((use) => sqlSide.has(relative(SRC, use.to))).map((use) => `${from}:${use.line} → ${relative(SRC, use.to)}`);
    });
    expect(loads).toEqual([]);
  });

  it("the worker is started in one place, lib/localDb.ts", () => {
    expect(findUses(files, /new Worker\([^)]*localDbWorker/)).toEqual(findUses([`${SRC}/lib/localDb.ts`], /new Worker\([^)]*localDbWorker/));
    expect(findUses(files, /new Worker\([^)]*localDbWorker/)).toHaveLength(1);
  });

  it("only the browser version's shell declares the page's kind", () => {
    expect(findUses(files, /\bdeclareHost\(/, ["lib/hostCapabilities.ts"])).toEqual(findUses([`${SRC}/browserApp/BrowserAppShell.tsx`], /\bdeclareHost\(/));
  });

  it("only the browser version's shell declares whether the browser promised to keep this page's storage", () => {
    expect(findUses(files, /\bdeclareStorageKept\(/, ["lib/hostCapabilities.ts"])).toEqual(findUses([`${SRC}/browserApp/BrowserAppShell.tsx`], /\bdeclareStorageKept\(/));
    expect(findUses([`${SRC}/browserApp/BrowserAppShell.tsx`], /\bdeclareStorageKept\(/)).toHaveLength(1);
  });
});

describe("a localNode page never starts the local copy's worker", () => {
  // an account is bound in both cases, so a refusal below is the page's kind, not a missing sign-in (lib/accountStorage.ts)
  beforeEach(async () => { (await import("../../lib/accountStorage")).bindAccountStorage("local-node-guard", ""); });
  afterEach(() => { vi.unstubAllGlobals(); });

  function watchWorkers(): string[] {
    const started: string[] = [];
    vi.stubGlobal("Worker", class { constructor(url: URL | string) { started.push(String(url)); } postMessage() {} terminate() {} });
    return started;
  }

  it("opening, queueing, reading and reopening the copy start nothing; the copy reads as kept by the node", async () => {
    const started = watchWorkers();
    const { declareHost } = await import("../../lib/hostCapabilities");
    const localDb = await import("../../lib/localDb");
    const { getLocalCopyState, runsWithoutLocalCopy, setLocalCopy } = await import("../../lib/localCopyState");
    declareHost("localNode", "https://onden.example.ts.net");

    await localDb.openLocalCopy();
    await expect(localDb.initLocalDb()).rejects.toThrow(/keeps no copy/);
    await expect(localDb.addPendingWrite("PATCH", "/api/nodes/1", "{}", "k1")).rejects.toThrow(/no local copy/);
    expect(await localDb.getPendingWrites()).toEqual([]);
    expect(await localDb.reopenStalledLocalCopy()).toBe(false);
    // keeping a copy that is not there in step is done, and lists only it holds are empty: a write the node took is not "not kept"
    await localDb.upsertNode({ id: "n1" } as never);
    await localDb.flushLocalDbSync();
    expect(await localDb.getRejectedWrites()).toEqual([]);
    // reading the notes from it is refused: the caller asks /api (this device)
    await expect(localDb.getStoredBody("n1")).rejects.toThrow(/no local copy/);
    // nothing moves it: a failure path that sets "none" or "restarting" is not this page's
    setLocalCopy("none");
    expect(started).toEqual([]);
    expect(getLocalCopyState()).toBe("keptByNode");
    expect(runsWithoutLocalCopy()).toBe(true);
  });

  it("a page with a server still opens it (the same call starts the worker)", async () => {
    const started = watchWorkers();
    const localDb = await import("../../lib/localDb");
    void localDb.addPendingWrite("PATCH", "/api/nodes/1", "{}", "k1").catch(() => {});
    expect(started.some((url) => url.includes("localDbWorker"))).toBe(true);
  });
});

describe("every op of the local copy's worker has an answer on a localNode page", () => {
  // What a call is FOR decides its answer on a page whose notes the backend on this device keeps (lib/localDbKeptByNode.ts KEPT_BY_NODE_ANSWERS):
  // keeping the copy in step, or a list only the copy holds, is done or empty there; everything else is refused at once and its caller asks
  // /api or runs as it does with no copy ("none"). A new op must be put in one of the two, so it is never refused by accident and reported
  // as "this device's local copy could not be updated" after a write the node took.
  /** Refused on such a page: they read the notes or the copy's own bookkeeping from the copy, fill it from a bootstrap, keep the write queue
   *  (a node page sends straight to its backend), or move the whole copy in or out. Their callers already handle "no copy" ("none"). */
  const REFUSED_ON_NODE = [
    // opening and the whole copy
    "initLocalDb", "exportDatabase", "importDatabase", "catchUpWithOtherTabs",
    // reading the notes or the copy's bookkeeping from it
    "loadBootstrap", "loadBootstrapList", "loadBootstrapRelations", "loadAttributePage", "missingBodyIds", "bodiesDownloaded", "markBodiesDownloaded", "getStoredBody", "getWatermark", "getNodeAttribute",
    "getNodeAttributeRecord", "getLastEventId", "getMembershipEpoch", "loadSpaces", "loadKeptList", "getLastFullRefresh", "fillNodeAttributes", "fillAttributeRows", "planDrawings",
    "getAllNodeIds", "getAllMembershipIds", "loadCanvases", "loadCanvas", "searchNodes",
    // filling or moving the copy as a whole (a bootstrap, a sync page, the cursor)
    "persistBootstrap", "persistRemoteNode", "applySync", "rewindCursor", "forgetCopyWatermark",
    // the write queue, which a node page does not keep
    "holdRejectedTask", "holdPlaceRead", "getPlaceReads", "donePlaceRead", "addPendingWrite", "replacePendingWrite", "getPendingWrites", "getOldestPendingWriteAt", "clearPendingWrite", "rejectPendingWrite", "storeRejectedWrite", "bumpPendingWriteAttempt",
  ];

  /** The names of an object literal's keys in `source`, from the line that starts it to its closing line (comments left out). */
  function keysOf(source: string, start: string, end: string): string[] {
    const from = source.indexOf(start);
    const block = source.slice(from + start.length, source.indexOf(end, from));
    const code = block.replace(/\/\/.*$/gm, "");
    // `name: value` anywhere, and a shorthand `name,` alone on its line
    return [...code.matchAll(/(\w+)\s*:/g), ...code.matchAll(/^\s*(\w+),?\s*$/gm)].map((m) => m[1]!);
  }
  const workerOps = keysOf(readSource(`${SRC}/lib/localDbWorker.ts`), "const ops = {", "} as Record<");
  const kept = keysOf(readSource(`${SRC}/lib/localDbKeptByNode.ts`), "const KEPT_BY_NODE_ANSWERS: Readonly<Record<string, unknown>> = {", "\n};");

  it("reads both lists (a change to either file's shape must not make this pass on nothing)", () => {
    expect(workerOps).toContain("upsertNode");
    expect(workerOps).toContain("initLocalDb");
    expect(kept).toContain("upsertNode");
    expect(kept).toContain("getRejectedWrites");
  });

  it("each op is either answered as done or empty, or refused on purpose; never both, never neither", () => {
    const keptSet = new Set(kept);
    const refused = new Set(REFUSED_ON_NODE);
    expect(workerOps.filter((op) => !keptSet.has(op) && !refused.has(op))).toEqual([]);
    expect(kept.filter((op) => refused.has(op))).toEqual([]);
  });

  it("neither list names an op the worker does not have", () => {
    const ops = new Set(workerOps);
    expect([...kept, ...REFUSED_ON_NODE].filter((op) => !ops.has(op))).toEqual([]);
  });
});
