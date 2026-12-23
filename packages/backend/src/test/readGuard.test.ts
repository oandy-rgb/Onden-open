// Read guard — the by-construction backstop for read authorization.
//
// The companion to spineGate.test.ts. Where that gate forces every WRITE
// through mutate(), this one forces every file that READS content_nodes
// (FROM/JOIN) and serves it to make a conscious read-authorization choice. The
// Critical leak this guards against (audit #1/#2): a read that SELECTs from
// content_nodes and serves it without consulting the read-policy lets any
// authenticated actor — a low-role human, or a tag-scoped agent — read nodes
// they shouldn't.
//
// This vitest gate and the eslint rule onden/require-read-gate share ONE source
// of truth: the GATED/INTERNAL/DEFERRED maps live in the rule and are imported
// here, so they cannot drift. The 2026-06-27 flip widened coverage from
// routes/*.ts GET handlers to the WHOLE backend src tree — every reader must be
// in exactly one bucket or the build fails:
//
//   GATED    — serves node data; must reference a read-policy primitive
//              (asserted, so a file can't be listed then quietly drop it).
//   INTERNAL — write-path / lookup / policy-internal; not served. Has a reason.
//   DEFERRED — public/published surface; opt-in filtered, not actor-scoped.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { READ_GATE } from "../../eslint-rules/require-read-gate.js";
import { kyselyCalls, WATCHED_READ_TABLES } from "../../eslint-rules/kyselyCalls.js";
import { READERS_NOT_YET_CLASSIFIED, READ_SITES_NOT_YET_REVIEWED, REVIEWED_UNSCOPED_READS } from "./helpers/kyselySites.js";

const { GATED, INTERNAL, DEFERRED, readsNodes, EVENT_READS, readsEvents, usesGate, STORES, NOTE_DATA_COVERED, readsNoteData, noteDataClass } = READ_GATE;

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");

// Every non-test .ts under src/, as a path relative to src/ with POSIX
// separators (the maps key on e.g. "services/agentTools/getNode.ts").
function allSrcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "test") continue;
      out.push(...allSrcFiles(full));
    } else if (ent.name.endsWith(".ts") && !ent.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("read guard — files that read content_nodes are classified", () => {
  const readers = allSrcFiles(srcDir)
    .map((full) => ({ rel: relative(srcDir, full).split(sep).join("/"), src: readFileSync(full, "utf8") }))
    .filter(({ src }) => readsNodes(src));

  for (const { rel, src } of readers) {
    it(`${rel}: is classified (gated / internal / deferred)`, () => {
      const buckets = (GATED[rel] ? 1 : 0) + (INTERNAL[rel] ? 1 : 0) + (DEFERRED[rel] ? 1 : 0);
      // A file that reads only through the typed builder and nobody has reviewed yet: listed (helpers/kyselySites.ts), classified when its be-raw-sql batch comes.
      if (READERS_NOT_YET_CLASSIFIED.includes(rel)) {
        expect(buckets, `${rel} is classified now: drop it from READERS_NOT_YET_CLASSIFIED (helpers/kyselySites.ts)`).toBe(0);
        return;
      }
      expect(
        buckets,
        `${rel} reads content_nodes (FROM/JOIN) but is in no bucket — GATE it (canReadNode / ` +
          `readableScopeSql / readableNodeIdSet) or add an INTERNAL/DEFERRED reason in ` +
          `eslint-rules/require-read-gate.js`,
      ).toBe(1);
      // A GATED file must actually reference its claimed primitive.
      if (GATED[rel]) {
        expect(usesGate(src, GATED[rel]), `${rel} is GATED but doesn't use ${GATED[rel]} (an import or a comment is not enough)`).toBe(true);
      }
    });
  }

  it("classifies a non-trivial number of readers (catches a broken walk/glob)", () => {
    expect(readers.length).toBeGreaterThan(20);
  });

  it("every GATED/INTERNAL/DEFERRED entry still corresponds to a real reader file", () => {
    // A bucket entry is for a reader of content_nodes, or of the note data tables alone (the next describe).
    const live = new Set(allSrcFiles(srcDir).filter((full) => { const src = readFileSync(full, "utf8"); return readsNodes(src) || readsNoteData(src); }).map((full) => relative(srcDir, full).split(sep).join("/")));
    for (const f of [...Object.keys(GATED), ...Object.keys(INTERNAL), ...Object.keys(DEFERRED)]) {
      expect(live.has(f), `${f} is listed but no longer reads content_nodes or the note data tables (FROM/JOIN) — drop it`).toBe(true);
    }
  });
});

// ── The note data tables: node_attributes, blobs, note_versions, node_edges ──────────────────────────────────────────────────────────────────
// What a note says also lives in these four. They are read by the id of a note, so there is no scope in a statement to look for; the file is classified
// instead (eslint-rules/require-read-gate.js): in STORES (reads by ids a caller has scoped: its callers are named and checked here), in
// NOTE_DATA_COVERED (it also reads content_nodes, and its bucket for those is true of these tables too), or, when it reads no content_nodes, in
// GATED / INTERNAL / DEFERRED. A new typed read of one of these tables inside an already classified file is NOT caught: only a new file is.
describe("read guard — files that read the note data tables are classified", () => {
  const files = allSrcFiles(srcDir).map((full) => ({ full, rel: relative(srcDir, full).split(sep).join("/"), src: readFileSync(full, "utf8") }));
  const readers = files.filter(({ src }) => readsNoteData(src));

  for (const { rel, src } of readers) {
    it(`${rel}: is classified for the note data tables`, () => {
      const kind = noteDataClass(rel, src);
      expect(kind, `${rel} reads node_attributes / blobs / note_versions / node_edges but is unclassified for them (STORES, NOTE_DATA_COVERED, or a bucket when it reads no content_nodes: eslint-rules/require-read-gate.js)`).not.toBeNull();
      // A claimed read gate must be used by the file, whichever tables it was claimed for.
      if (GATED[rel]) expect(usesGate(src, GATED[rel]), `${rel} is GATED but doesn't use ${GATED[rel]}`).toBe(true);
    });
  }

  it("classifies a non-trivial number of readers (catches a broken walk)", () => {
    expect(readers.length).toBeGreaterThan(50);
  });

  it("a store is not also a covered file, and each carries a reason", () => {
    expect(Object.keys(STORES).filter((rel) => rel in NOTE_DATA_COVERED)).toEqual([]);
    for (const [rel, { why, callers }] of Object.entries(STORES)) {
      expect(why.length, rel).toBeGreaterThan(40);
      expect(callers.length, `${rel} names no caller`).toBeGreaterThan(0);
    }
    for (const [rel, why] of Object.entries(NOTE_DATA_COVERED)) expect(why.length, rel).toBeGreaterThan(20);
  });

  it("a covered file has the bucket it is covered by, and reads content_nodes too", () => {
    for (const rel of Object.keys(NOTE_DATA_COVERED)) {
      const file = files.find((f) => f.rel === rel);
      expect(file, `${rel} is covered but does not exist`).toBeDefined();
      expect(GATED[rel] || INTERNAL[rel] || DEFERRED[rel], `${rel} is covered but is in no bucket for content_nodes`).toBeTruthy();
      expect(readsNodes(file!.src), `${rel} no longer reads content_nodes: it is a bucket entry on its own now, drop it from NOTE_DATA_COVERED`).toBe(true);
    }
  });

  it("every STORES and NOTE_DATA_COVERED entry still reads the note data tables (drop a stale line)", () => {
    const live = new Set(readers.map((r) => r.rel));
    for (const rel of [...Object.keys(STORES), ...Object.keys(NOTE_DATA_COVERED)]) expect(live.has(rel), `${rel} no longer reads the note data tables`).toBe(true);
  });

  it("every caller a store names exists and imports the store", () => {
    const importsOf = (src: string, from: string): string[] =>
      [...src.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)].map((m) => join(dirname(from), m[1]!.replace(/\.js$/, ".ts")));
    for (const [store, { callers }] of Object.entries(STORES)) {
      for (const caller of callers) {
        const file = files.find((f) => f.rel === caller);
        expect(file, `${store}: caller ${caller} does not exist`).toBeDefined();
        expect(importsOf(file!.src, file!.full), `${store}: ${caller} does not import it`).toContain(join(srcDir, store));
      }
    }
  });

  it("a read is found whether it is SQL text or the typed builder; a write or another table is not a read of them", () => {
    expect(readsNoteData("q(`SELECT key FROM node_attributes WHERE node_id = $1`)")).toBe(true);
    expect(readsNoteData("q(`SELECT 1 FROM content_nodes n JOIN public.note_versions v ON v.note_id = n.id`)")).toBe(true);
    expect(readsNoteData(`export async function f() { return db.selectFrom("blobs").select("content").execute(); }`)).toBe(true);
    expect(readsNoteData(`export async function f() { return db.selectFrom("content_nodes as n").leftJoin("node_edges as e", "e.source_node_id", "n.id").execute(); }`)).toBe(true);
    expect(readsNoteData(`export async function f() { return db.insertInto("blobs").values({}).execute(); }`)).toBe(false);
    expect(readsNoteData(`export async function f() { return db.selectFrom("node_attributes_archive").select("id").execute(); }`)).toBe(false);
  });

  it("an unclassified file, and a covered one whose bucket is gone, come out null", () => {
    expect(noteDataClass("services/notAFile.ts", "q(`SELECT key FROM node_attributes`)")).toBeNull();
    expect(noteDataClass("services/boardStore.ts", "")).toBe("STORES");
  });
});

// ── Typed reads are judged one statement at a time ─────────────────────────────────────────────────────────────────────────────
// A file's bucket says what the file as a whole does. It cannot say that the statement someone adds tomorrow is scoped, so each typed read of a
// watched table (kyselyCalls.js: `db.selectFrom("content_nodes")`, a join, `from`) must either carry a read scope in its own statement (it calls
// readableScopeSql / readableSpaceScopeSql / spaceScopeSql … , or passes numberedSql(…) text while its function builds one) or be listed with a
// reason and an exact count (helpers/kyselySites.ts). One more unscoped read in a listed function fails here too.
const unscopedReadsByFunction = (rel: string, source: string): Record<string, number> => {
  const found: Record<string, number> = {};
  for (const c of kyselyCalls(source, rel)) {
    if (c.kind === "read" && WATCHED_READ_TABLES.has(c.table) && !c.scoped) found[`${rel}#${c.fn}`] = (found[`${rel}#${c.fn}`] ?? 0) + 1;
  }
  return found;
};
/** The functions of `rel` whose count of unscoped typed reads is not what was reviewed (or baselined). */
const unreviewedReads = (rel: string, source: string): string[] => {
  const reviewed = (key: string) => REVIEWED_UNSCOPED_READS[key]?.count ?? READ_SITES_NOT_YET_REVIEWED[key] ?? 0;
  const found = unscopedReadsByFunction(rel, source);
  const keys = new Set([...Object.keys(found), ...[...Object.keys(REVIEWED_UNSCOPED_READS), ...Object.keys(READ_SITES_NOT_YET_REVIEWED)].filter((k) => k.startsWith(`${rel}#`))]);
  return [...keys].filter((key) => (found[key] ?? 0) !== reviewed(key)).sort();
};

describe("read guard — typed reads of content_nodes / rss_staging / rss_subscriptions are scoped or reviewed", () => {
  const files = allSrcFiles(srcDir)
    .map((full) => ({ rel: relative(srcDir, full).split(sep).join("/"), src: readFileSync(full, "utf8") }))
    .filter(({ rel }) => !rel.startsWith("test/"));

  it("every typed read of a watched table is scoped in its statement, or listed with its exact count", () => {
    const wrong = files.flatMap(({ rel, src }) => unreviewedReads(rel, src));
    expect(wrong, "scope the read (readableScopeSql / readableSpaceScopeSql …) or add the function with a reason to REVIEWED_UNSCOPED_READS (helpers/kyselySites.ts); a baselined function that now reads less: lower its count").toEqual([]);
  });

  it("a function is reviewed or baselined, not both, and the reviewed ones carry a reason", () => {
    const both = Object.keys(REVIEWED_UNSCOPED_READS).filter((key) => key in READ_SITES_NOT_YET_REVIEWED);
    expect(both).toEqual([]);
    for (const [key, { why }] of Object.entries(REVIEWED_UNSCOPED_READS)) expect(why.length, key).toBeGreaterThan(20);
  });

  it("an unscoped typed read added to modules/rss/save.ts turns the check red; the file as it is does not", () => {
    const save = files.find((f) => f.rel === "modules/rss/save.ts")!;
    expect(unreviewedReads(save.rel, save.src)).toEqual([]);
    const leak = `${save.src}\nexport async function leakEveryNote() { return db.selectFrom("content_nodes").selectAll().execute(); }\n`;
    expect(unreviewedReads(save.rel, leak)).toEqual(["modules/rss/save.ts#leakEveryNote"]);
    // The same read inside a function that is already reviewed raises its count.
    const inside = save.src.replace("const nodeId = requestedNodeId ?? derived ?? randomUUID();", 'const nodeId = requestedNodeId ?? derived ?? randomUUID();\n  await db.selectFrom("rss_staging").selectAll().execute();');
    expect(inside).not.toBe(save.src);
    expect(unreviewedReads(save.rel, inside)).toEqual(["modules/rss/save.ts#saveItem"]);
    // A statement that carries a scope is not flagged.
    const scoped = `${save.src}\nexport async function mine(actor: ActorCtx | null) { const params: unknown[] = []; const scope = readableScopeSql(actor, "n", params); return db.selectFrom("content_nodes as n").selectAll().where(numberedSql(scope, params)).execute(); }\n`;
    expect(unreviewedReads(save.rel, scoped)).toEqual([]);
  });

  it("the typed-builder reader of the other watched tables is seen too: a join and an UPDATE … FROM count as reads", () => {
    const sample = `
      export async function a() { return db.selectFrom("rss_subscriptions as r").innerJoin("content_nodes as n", "n.id", "r.id").selectAll().execute(); }
      export async function b() { return db.updateTable("x").from("rss_staging as s").set({}).execute(); }
      export async function c() { return db.selectFrom("spaces").selectAll().execute(); }`;
    expect(unscopedReadsByFunction("x.ts", sample)).toEqual({ "x.ts#a": 2, "x.ts#b": 1 });
  });
});

describe("read guard — files that read domain_events are classified", () => {
  const readers = allSrcFiles(srcDir)
    .map((full) => ({ rel: relative(srcDir, full).split(sep).join("/"), src: readFileSync(full, "utf8") }))
    .filter(({ src }) => readsEvents(src));

  for (const { rel, src } of readers) {
    it(`${rel}: event read is classified`, () => {
      const rule: RegExp | string | undefined = EVENT_READS[rel];
      expect(rule, `${rel} reads domain_events but is not in EVENT_READS (eslint-rules/require-read-gate.js)`).toBeDefined();
      if (rule instanceof RegExp) expect(usesGate(src, rule), `${rel} is listed but doesn't use ${rule} (an import or a comment is not enough)`).toBe(true);
    });
  }

  it("a read of domain_events is found whether it is SQL text or the typed builder; a write or another table is not a read of it", () => {
    expect(readsEvents("q(`SELECT id FROM domain_events WHERE workspace_id = $1`)")).toBe(true);
    expect(readsEvents(`export async function f() { return db.selectFrom("domain_events").select("id").execute(); }`)).toBe(true);
    expect(readsEvents(`export async function f() { return db.selectFrom("content_nodes as n").innerJoin("domain_events as e", "e.id", "n.deleted_by_event_id").execute(); }`)).toBe(true);
    expect(readsEvents(`export async function f() { return db.insertInto("domain_events").values({}).execute(); }`)).toBe(false);
    expect(readsEvents(`export async function f() { return db.selectFrom("domain_events_archive").select("id").execute(); }`)).toBe(false);
  });

  it("every EVENT_READS entry still reads domain_events", () => {
    const live = new Set(readers.map((r) => r.rel));
    for (const f of Object.keys(EVENT_READS)) {
      expect(live.has(f), `${f} is listed but no longer reads domain_events — drop it`).toBe(true);
    }
  });

  it("the files not classified yet still read these tables and are in no bucket (drop a stale line)", () => {
    const live = new Set(allSrcFiles(srcDir).filter((full) => readsNodes(readFileSync(full, "utf8"))).map((full) => relative(srcDir, full).split(sep).join("/")));
    for (const rel of READERS_NOT_YET_CLASSIFIED) {
      expect(live.has(rel), `${rel} no longer reads these tables: drop it from READERS_NOT_YET_CLASSIFIED`).toBe(true);
    }
  });
});

// ── A temporary session takes the same read path as everyone ──────────────────────────────────────────────────────────────────────────────────
// docs/architecture/proposals/sessions-core-2026-11-17.md: a session is a member of exactly the spaces it was opened on, so every read entry above judges it
// by the one rule (spine/spaceAccess.ts) with no code of its own. What could still give it a path round that rule is a file that asks "is this a session?"
// and answers differently. Only the files below may say what a session is, and each narrows or refuses; a new file that branches on it is a decision, so it fails here.
// ratchet:list session-actor-branches
const SESSION_AWARE: Readonly<Record<string, string>> = {
  "types.ts": "the actor type and its scope (SessionScope); eventActorType: a session's events are a person's, not an agent's",
  "spine/currentActor.ts": "the ONE place an ActorCtx for a session is made: from its row, refused when ended or past its time",
  "spine/spaceAccess.ts": "temporarySql: a session reaches a space only while the person who opened it does (narrows)",
  "spine/spaceScope.ts": "tagScopeSql / hiddenTagIds: a session is not told a tag used only in spaces it does not reach, nor the events about one (narrows)",
  "spine/authority.ts": "isPerson / requirePerson refuse a session; writesAsPerson; `own_personal` refuses its personal writes (refuses)",
  "services/participantSessions.ts": "the service that opens, lists, ends and resolves sessions",
  "app.ts": "a session never reaches the AI tool surface (refuses)",
};
const SESSION_BRANCH = /\.type\s*(?:===|!==)\s*"session"|\btype:\s*"session"|\bsessionScope\b/;

describe("read guard — a temporary session takes the same read path as everyone", () => {
  const knowing = allSrcFiles(srcDir)
    .map((full) => ({ rel: relative(srcDir, full).split(sep).join("/"), src: readFileSync(full, "utf8") }))
    .filter(({ src }) => SESSION_BRANCH.test(src))
    .map(({ rel }) => rel)
    .sort();

  it("only the listed files branch on what a session is (a new one needs a reason here, and review)", () => {
    expect(knowing, "a file that asks whether the actor is a session gives it a path of its own: say why in SESSION_AWARE").toEqual(Object.keys(SESSION_AWARE).sort());
  });

  it("the listed ones all still do (drop a stale line)", () => {
    for (const file of Object.keys(SESSION_AWARE)) expect(knowing, file).toContain(file);
  });

  it("an actor of a session is built from its row in one place, never by hand", () => {
    const builders = allSrcFiles(srcDir)
      .map((full) => ({ rel: relative(srcDir, full).split(sep).join("/"), src: readFileSync(full, "utf8") }))
      .filter(({ src }) => /\bsessionScope\s*:\s*\{/.test(src)).map(({ rel }) => rel);
    expect(builders).toEqual(["spine/currentActor.ts"]);
  });
});
