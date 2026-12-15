// A dry run of a device joining a centre, on a laptop, from a copy of the centre's database (scripts/join-dry-run.sh runs both halves):
//
//   DATABASE_URL=<a restored copy, local, *_drill> tsx scripts/joinDryRun.ts export <dir>   migrate the copy (as the centre's boot does), read its snapshot as its
//                                                                                          owner, write the pages, the summary and the digest's entries to <dir>;
//                                                                                          then the history part of the same cut (the earlier versions and the
//                                                                                          texts they and the live heads name: spine/historyLayer.ts), its digest
//                                                                                          and each version's own digest
//   ONDEN_DB_DRIVER=pglite ONDEN_PGLITE_DIR=memory://  tsx scripts/joinDryRun.ts import <dir>   a fresh node (PGlite, as the desktop app), every page applied, then
//                                                                                          EVERY problem reported at once: the pages refused, each table whose rows
//                                                                                          or stamps differ with the keys and columns that differ, and what the
//                                                                                          join's finish says (it is run last, on what the pages left); then the
//                                                                                          history part the same way: the pages refused, the versions that differ,
//                                                                                          and what its finish (finishHistory, the digest) says
//
// The copy given to `export` is written to (migrations, the genesis stamps an export adds): never point it at a database in use. Nothing leaves the
// machine; <dir> holds the workspace's content (the pages), so it is a scratch directory to delete afterwards. Exit 0 when the join would succeed.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { dbDriver, getWorkspaceId, migrate, withTransaction } from "../src/db.js";
import { ensureOwnNodeId } from "../src/browser/nodeIdentity.js";
import { snapshotDigestEntries, compareDigests, computeSnapshotDigest, snapshotRows, type StampedPage, type TableDigest } from "../src/spine/snapshotSql.js";
import { SNAPSHOT_SPECS, wholeWorkspace } from "../src/spine/snapshotTables.js";
import { withActorReadSnapshot } from "../src/services/actorReadSnapshot.js";
import { snapshotScopeFor } from "../src/services/readPolicy.js";
import { readHistoryPages, readStampedPages } from "../src/services/stampedSnapshot.js";
import { receivedHistoryEntries, wireVersionDigests, type HistoryPage } from "../src/spine/historyLayer.js";
import { localNodeId } from "../src/spine/stamps.js";
import { STAMP_NUMBER_CLASH_SQL } from "../src/spine/stamps.js";
import { abandonJoin, applyJoinPage, finishHistory, finishJoin, startJoin } from "../src/services/stampedJoin.js";
import type { ActorCtx } from "../src/types.js";
import { assertDrillDatabase } from "./drillInvariants.js";

type Summary = Awaited<ReturnType<typeof readStampedPages>>;
type HistorySummary = Awaited<ReturnType<typeof readHistoryPages>>;
/** The history part as the export half read it: its pages, its summary (the digest finishHistory compares), and each version's own digest by its address. */
type History = { pages: HistoryPage[]; summary: HistorySummary; versions: Record<string, string> };
type Entries = { table: string; rows: Record<string, string>; stamps: Record<string, string> }[];
const [mode, dir] = process.argv.slice(2);
if (!dir || (mode !== "export" && mode !== "import")) { console.error("usage: joinDryRun.ts export|import <dir>"); process.exit(2); }

const entriesAsJson = (e: Awaited<ReturnType<typeof snapshotDigestEntries>>): Entries =>
  e.map((t) => ({ table: t.table, rows: Object.fromEntries(t.rows), stamps: Object.fromEntries(t.stamps) }));

async function exportHalf(): Promise<void> {
  assertDrillDatabase(process.env.DATABASE_URL); // a local copy whose name ends in _drill: this half writes to it
  if (dbDriver !== "postgres") { console.error("refused: the export half reads a restored Postgres copy (ONDEN_DB_DRIVER unset)"); process.exit(2); }
  await migrate({ seedNativeActor: false });
  const ws = (await snapshotRows<{ id: string; owner: string | null }>(`SELECT id::text, owner_actor_id::text AS owner FROM workspaces ORDER BY created_at`)).rows;
  if (ws.length !== 1 || !ws[0]!.owner) throw new Error(`the copy holds ${ws.length} workspaces (one with an owner expected)`);
  const owner = (await snapshotRows<ActorCtx>(`SELECT id::text, name, type FROM actors WHERE id = $1`, [ws[0]!.owner])).rows[0]!;
  const workspaceId = ws[0]!.id;
  // every write number that names two contents (the snapshot's source refuses them, snapshot_stamp_conflict; the join's last check too), all of them
  // listed here: the rule's one text, with a limit no workspace reaches
  const clashes = (await snapshotRows<{ origin: string; seq: string }>(STAMP_NUMBER_CLASH_SQL, [workspaceId, 1_000_000])).rows;
  for (const c of clashes) console.log(`export: write ${c.origin}:${c.seq} has two contents: a snapshot is refused while it is there (snapshot_stamp_conflict)`);
  // a note pointer whose id is not the one its insert trigger derives (migration 194 left such rows): the device's INSERT rewrites the id, so the copy differs
  const pointers = Number((await snapshotRows<{ n: string }>(
    `SELECT count(*)::text AS n FROM note_pointers WHERE workspace_id = $1 AND id <> derive_row_id('note_pointer', COALESCE(parent_id::text, ''), target_id::text)`, [ws[0]!.id])).rows[0]!.n);
  if (pointers > 0) console.log(`export: ${pointers} note pointers hold an id other than the one a device derives for them: the copy will differ in note_pointers`);
  const pages: StampedPage[] = [];
  const summary = await readStampedPages(owner, workspaceId, { since: null, layer: "rows" }, async (page) => { pages.push(page); }).catch((e: unknown) => {
    // the writes listed above stop the read before its first page: what else the pages would show is known only once they are fixed
    if ((e as { code?: unknown }).code !== "snapshot_stamp_conflict") throw e;
    console.log(`export: no snapshot (snapshot_stamp_conflict, the ${clashes.length} write(s) above); the import half needs one, so the other problems a join `
      + "would meet are listed only after these are fixed");
    return null;
  });
  if (!summary) { process.exitCode = 1; return; }
  const entries = await withActorReadSnapshot(owner, workspaceId, async (actor) => entriesAsJson(await snapshotDigestEntries(workspaceId, await snapshotScopeFor(actor))));
  // the history part of the same cut, as the file has it after `rows-done` (services/stampedSnapshotStream.ts): the earlier versions and the texts they and the
  // live heads name, and each version's own digest (the SQL function both sides use), so the import half can name a version that differs
  const historyPages: HistoryPage[] = [];
  const historySummary = await readHistoryPages(owner, workspaceId, { cut: summary.cut, bases: summary.bases }, async (page) => { historyPages.push(page); });
  const sent = historyPages.flatMap((p) => p.items.flatMap((i) => (i.kind === "version" ? [i.version] : [])));
  const versions = await withTransaction(async () => Object.fromEntries((await wireVersionDigests(sent)).map((r) => [r.k, r.h])));
  const history: History = { pages: historyPages, summary: historySummary, versions };
  mkdirSync(dir!, { recursive: true });
  writeFileSync(join(dir!, "export.json"), JSON.stringify({ workspaceId, owner, summary, pages, entries, history }));
  process.exitCode = clashes.length > 0 || pointers > 0 ? 1 : 0;
  console.log(`export: ${pages.length} pages, ${summary.digest.reduce((n, d) => n + d.rows, 0)} rows, ${summary.digest.reduce((n, d) => n + d.stamps, 0)} stamps`);
  console.log(`export: ${historyPages.length} pages of earlier versions, ${historySummary.digests.all.versions} versions, ${historySummary.digests.all.contents} contents, ${summary.bases.length} bases`);
}

/** The columns of two rows' carried values (JSON objects) that differ. */
function columnsThatDiffer(a: string, b: string): string[] {
  try {
    const x = JSON.parse(a) as Record<string, unknown>;
    const y = JSON.parse(b) as Record<string, unknown>;
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((c) => JSON.stringify(x[c]) !== JSON.stringify(y[c]));
  } catch { return ["(not an object)"]; }
}
/** The parts of two stamps' hashed texts that differ, by position (digest order: table, row, field, origin, seq, wall, counter, author, device, deleted, saw, meta,
 *  parts, gen, gen_other, heads). */
const STAMP_PARTS = ["table", "row", "field", "origin", "seq", "wall", "counter", "author", "device", "deleted", "saw", "meta", "parts", "gen", "gen_other", "heads"];
function stampPartsThatDiffer(a: string, b: string): string[] {
  const x = a.split("\u001f");
  const y = b.split("\u001f");
  return STAMP_PARTS.filter((_p, i) => x[i] !== y[i]);
}

/** The labels a key may name as they are (table names and stamp labels: words of the code, never of a person). */
const LABELS = new Set(SNAPSHOT_SPECS.flatMap((spec) => [spec.table, ...(spec.stamps ?? []).map((d) => d.label)]));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Salted (ONDEN_DRILL_HASH_SALT: the same for both halves of one run; else this process's own): a short hash of a guessable text (a title, a
// URL) must not be checkable against a guess outside the run.
const HASH_SALT = process.env.ONDEN_DRILL_HASH_SALT || randomBytes(16).toString("hex");
const hashed = (text: string) => `#${createHash("sha256").update(HASH_SALT).update("\u0000").update(text).digest("hex").slice(0, 10)}`;
/** A part of a key: its leading ids as they are, whatever follows them (an attribute's or a preference's name, a feed item's guid, a link's text) as one short hash. */
function shownPart(part: string): string {
  const pieces = part.split("/");
  const ids = pieces.findIndex((p) => !UUID.test(p));
  if (ids === -1) return part;
  return [...pieces.slice(0, ids), hashed(pieces.slice(ids).join("/"))].join("/");
}
/** A key of the digest as it may be printed, with no content: a row's key parts by shownPart; a stamp's label as it is (a word of the code), its row key by
 *  shownPart, its field as it is when it is a column name (lower snake case) or `*`, else hashed (a tag schema key, a JSON key). */
function shownKey(key: string, stamp: boolean): string {
  const parts = key.split("\u001f");
  if (!stamp) return parts.map(shownPart).join(" / ");
  const [label = "", row = "", field = ""] = parts;
  return [LABELS.has(label) ? label : hashed(label), shownPart(row), field === "*" || /^[a-z][a-z0-9_]*$/.test(field) ? field : hashed(field)].join(" / ");
}

/** Why a page, the finish or a half was refused, without the error's message: a PostgreSQL message can quote a value (invalid input syntax for
 *  "…", a key's value in detail). The join's own refusals say what they are by their code (join_stamp_conflict…). */
function refusal(e: unknown): string {
  const err = (e ?? {}) as { code?: unknown; table?: unknown; constraint?: unknown };
  const name = (v: unknown) => (typeof v === "string" && /^[a-z_][a-z0-9_]*$/.test(v) ? v : undefined);
  const code = typeof err.code === "string" && /^[A-Za-z0-9_]+$/.test(err.code) ? err.code : "no code";
  return [code, name(err.table) && `table ${name(err.table)}`, name(err.constraint) && `constraint ${name(err.constraint)}`].filter(Boolean).join(", ");
}

/** The history part of the export on the joined device: every page, then each version that differs (by its address and its own digest: never its text),
 *  then its finish (finishHistory compares the digest: versions, their content and the bases). Problems go to `problems`. */
async function importHistory(workspaceId: string, history: History, problems: string[]): Promise<void> {
  const before = problems.length;
  for (const page of history.pages) {
    await applyJoinPage(page).catch((e: unknown) => { problems.push(`history page ${page.page} refused: ${refusal(e)}`); });
  }
  const here = Object.fromEntries((await withTransaction(async () => receivedHistoryEntries(workspaceId, await localNodeId()))).map((r) => [r.k, r.h]));
  const keys = [...new Set([...Object.keys(history.versions), ...Object.keys(here)])].sort();
  const lines: string[] = [];
  for (const k of keys) {
    const a = history.versions[k];
    const b = here[k];
    if (a === b) continue;
    const shown = shownPart(k);
    lines.push(a === undefined ? `    only on the device: ${shown}` : b === undefined ? `    only on the centre: ${shown}` : `    differs: ${shown}`);
  }
  if (lines.length > 0) {
    const shown = problems.some((p) => p.startsWith("history page ")) ? 5 : 40;
    problems.push(`earlier versions: centre ${Object.keys(history.versions).length}, device ${Object.keys(here).length}, ${lines.length} entries differ\n${lines.slice(0, shown).join("\n")}${lines.length > shown ? `\n    … and ${lines.length - shown} more` : ""}`);
  }
  await finishHistory({ workspaceId, pages: history.pages.length, digests: history.summary.digests, textOnly: history.summary.textOnly })
    .then(() => { if (problems.length > before) problems.push("the earlier versions' finish accepted them although the checks above did not"); })
    .catch((e: unknown) => { problems.push(`the earlier versions' finish refused: ${refusal(e)}`); });
}

/** The import half runs only on a fresh in-memory PGlite: it migrates and fills whatever database it is given, so a server's database (DATABASE_URL, or
 *  the default local one) or a PGlite folder on disk (a desktop app's data) is refused before anything is opened. */
function refuseAnyOtherDatabase(): void {
  const dir = process.env.ONDEN_PGLITE_DIR || "memory://";
  if (dbDriver !== "pglite" || dir !== "memory://") {
    console.error("refused: the import half runs only on a fresh in-memory PGlite (ONDEN_DB_DRIVER=pglite, ONDEN_PGLITE_DIR unset or memory://)");
    process.exit(2);
  }
}

async function importHalf(): Promise<void> {
  refuseAnyOtherDatabase();
  await migrate();
  await ensureOwnNodeId();
  await getWorkspaceId(); // the empty workspace a fresh node makes for itself, as the desktop app's first start
  const source = JSON.parse(readFileSync(join(dir!, "export.json"), "utf8")) as { workspaceId: string; owner: ActorCtx; summary: Summary; pages: StampedPage[]; entries: Entries; history: History };
  const { workspaceId, summary } = source;
  const problems: string[] = [];
  const started = Date.now();
  await startJoin({ workspaceId, sourceNode: summary.source, cutSeq: summary.cut, personActorId: source.owner.id, former: summary.former, brought: summary.brought });
  for (const page of source.pages) {
    await applyJoinPage(page).catch((e: unknown) => { problems.push(`page ${page.page} refused: ${refusal(e)}`); });
  }
  console.log(`import: ${source.pages.length} pages applied in ${Date.now() - started} ms`);
  const here = await withTransaction(async () => ({
    digest: await computeSnapshotDigest(workspaceId, wholeWorkspace),
    entries: entriesAsJson(await snapshotDigestEntries(workspaceId, wholeWorkspace)),
  }));
  for (const d of compareDigests(summary.digest, here.digest)) {
    const theirs = source.entries.find((e) => e.table === d.table)?.[d.what] ?? {};
    const ours = here.entries.find((e) => e.table === d.table)?.[d.what] ?? {};
    const keys = [...new Set([...Object.keys(theirs), ...Object.keys(ours)])].sort();
    const lines: string[] = [];
    for (const k of keys) {
      const a = theirs[k];
      const b = ours[k];
      if (a === b) continue;
      const shown = shownKey(k, d.what === "stamps");
      if (a === undefined) lines.push(`    only on the device: ${shown}`);
      else if (b === undefined) lines.push(`    only on the centre: ${shown}`);
      else lines.push(`    differs: ${shown}: ${(d.what === "rows" ? columnsThatDiffer(a, b) : stampPartsThatDiffer(a, b)).join(", ")}`);
    }
    // after a refused page most differences are only what that page (and the pages it held back) did not write: a few lines each are enough then
    const shown = problems.some((p) => p.startsWith("page ")) ? 5 : 40;
    problems.push(`${d.table} ${d.what}: centre ${d.sourceCount}, device ${d.receiverCount}, ${lines.length} entries differ\n${lines.slice(0, shown).join("\n")}${lines.length > shown ? `\n    … and ${lines.length - shown} more` : ""}`);
  }
  const joined = await finishJoin({ workspaceId, pages: source.pages.length, digest: summary.digest as TableDigest[], localLogin: null })
    .then(() => { if (problems.length > 0) problems.push("the finish accepted the copy although the checks above did not"); return true; })
    .catch(async (e: unknown) => { problems.push(`the finish refused: ${refusal(e)}`); await abandonJoin(workspaceId).catch(() => undefined); return false; });
  // the history part, on the joined device (it comes after the notes: a join that did not finish takes none of it)
  if (joined) await importHistory(workspaceId, source.history, problems);
  console.log(problems.length === 0 ? "import: the join would succeed" : `import: ${problems.length} problems\n${problems.map((p) => `- ${p}`).join("\n")}`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}

try {
  await (mode === "export" ? exportHalf() : importHalf());
} catch (e) {
  // an error object (a PostgreSQL one carries detail, where, the query) can quote a row: only its code, table and constraint
  console.error(`joinDryRun ${mode} failed: ${refusal(e)}`);
  process.exit(2);
}
process.exit(process.exitCode ?? 0);
