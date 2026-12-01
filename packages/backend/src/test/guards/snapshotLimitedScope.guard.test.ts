// Guard: the stamped snapshot is made for the workspace OWNER only (services/stampedSnapshotStream.ts), and this fails the day another
// caller reads it for a limited reader. readStampedPages itself accepts any person (its scope is that person's readable set, and a
// test shows a limited reader's snapshot digests the same on a receiver), but two things are not ready for one:
//   1. tombstones (spine/snapshotSql.ts readTombstoneChunk) are the workspace's, not cut by the reader's scope: they name the ids of
//      rows the reader cannot read;
//   2. a row whose foreign key names a row the reader cannot read (a note in a readable space whose parent is not, a tag application
//      on a hidden tag, ...) cannot be applied on the receiver, so the whole join rolls back instead of leaving the row out.
// Before a caller for anyone but the owner is added, fix both, make this test name the new caller, and add a test with a limited reader
// whose notes point at notes they cannot read.
//
// What "requires the owner first" means, checked in the text: in the one caller, every function that calls readStampedPages calls the file's owner
// check before it, unconditionally, at its own top level; that check is spine/authority.ts requireOwnerPerson, which refuses (throws) whoever
// isWorkspaceOwner does not answer true for. A non-owner therefore never reaches the read. (The refusal itself is a test of the routes:
// stampedSnapshot.integration.test.ts, "owner only".)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { code, productionFiles, rel, SRC } from "./nodeStoreOwnershipScan.js";
import { join } from "node:path";

/** The text of the top-level function `name` of `source` (comments out), from its signature to the next top-level declaration. */
function functionText(source: string, name: string): string {
  const text = code(source);
  const start = text.search(new RegExp(`\\n(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`));
  if (start < 0) return "";
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n(?:export\s+|async\s+|function\s+|const\s+|type\s+|class\s+)/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** The functions of `source` that call readStampedPages, each with whether it awaits `check(` at its top level (two spaces in, not under a block)
 *  before that call. */
function readersOf(source: string, check: string): Array<{ name: string; checkedFirst: boolean }> {
  const names = [...code(source).matchAll(/\n(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/g)].map((m) => m[1]!);
  return names.flatMap((name) => {
    const body = functionText(source, name);
    const read = body.search(/\breadStampedPages\s*\(/);
    if (read < 0) return [];
    const checked = body.search(new RegExp(`\\n {2}await ${check}\\(`));
    return [{ name, checkedFirst: checked >= 0 && checked < read }];
  });
}

/** Does `owner` (the source of spine/authority.ts) define requireOwnerPerson as a refusal of whoever isWorkspaceOwner does not answer true for? */
const ownerCheckRefusesNonOwners = (owner: string): boolean =>
  /if\s*\(\s*!\s*\(\s*await\s+isWorkspaceOwner\(\s*actor\s*\)\s*\)\s*\)\s*throw\b/.test(functionText(owner, "requireOwnerPerson"));

describe("the snapshot is read for the owner only until limited readers are handled", () => {
  it("one production file calls readStampedPages, and it requires the owner first", () => {
    const callers = productionFiles().map(rel).filter((f) => /\breadStampedPages\s*\(/.test(code(readFileSync(join(SRC, f), "utf8"))) && f !== "services/stampedSnapshot.ts").sort();
    expect(callers, "a new reader of the snapshot: see the header of this test about limited readers").toEqual(["services/stampedSnapshotStream.ts"]);
    const stream = readFileSync(join(SRC, "services/stampedSnapshotStream.ts"), "utf8");
    expect(code(stream), "the stream's owner check is requireOwnerPerson").toMatch(/const requireSnapshotOwner = \([^)]*\)[^=]*=>\s*requireOwnerPerson\(/);
    const readers = readersOf(stream, "requireSnapshotOwner");
    expect(readers.length).toBeGreaterThan(0);
    expect(readers.filter((r) => !r.checkedFirst).map((r) => r.name), "reads the snapshot before (or without) the owner check").toEqual([]);
    expect(ownerCheckRefusesNonOwners(readFileSync(join(SRC, "spine/authority.ts"), "utf8")), "requireOwnerPerson refuses whoever is not the owner").toBe(true);
  });

  it("the check fires on a reader that reads before the owner check, or only under a condition, and on an owner check that does not refuse", () => {
    const good = `\nexport async function exportIt(actor) {\n  await requireSnapshotOwner(actor);\n  const run = readStampedPages(actor, ws);\n}\n`;
    expect(readersOf(good, "requireSnapshotOwner")).toEqual([{ name: "exportIt", checkedFirst: true }]);
    const late = `\nexport async function exportIt(actor) {\n  const run = readStampedPages(actor, ws);\n  await requireSnapshotOwner(actor);\n}\n`;
    expect(readersOf(late, "requireSnapshotOwner")).toEqual([{ name: "exportIt", checkedFirst: false }]);
    const conditional = `\nexport async function exportIt(actor) {\n  if (x) {\n    await requireSnapshotOwner(actor);\n  }\n  readStampedPages(actor, ws);\n}\n`;
    expect(readersOf(conditional, "requireSnapshotOwner")).toEqual([{ name: "exportIt", checkedFirst: false }]);
    const none = `\nexport async function exportIt(actor) {\n  readStampedPages(actor, ws);\n}\n`;
    expect(readersOf(none, "requireSnapshotOwner")).toEqual([{ name: "exportIt", checkedFirst: false }]);
    const refuses = `\nexport async function requireOwnerPerson(actor, capability, message) {\n  requirePerson(actor, capability);\n  if (!(await isWorkspaceOwner(actor))) throw new AuthorityError(capability, message);\n}\n`;
    expect(ownerCheckRefusesNonOwners(refuses)).toBe(true);
    const asks = `\nexport async function requireOwnerPerson(actor, capability, message) {\n  requirePerson(actor, capability);\n  await isWorkspaceOwner(actor);\n}\n`;
    expect(ownerCheckRefusesNonOwners(asks)).toBe(false);
  });

  it("the code that would need the fix says so where it is", () => {
    for (const file of ["services/stampedSnapshot.ts", "spine/snapshotSql.ts"]) {
      expect(readFileSync(join(SRC, file), "utf8"), file).toContain("before an export for a limited reader");
    }
  });
});
