// ② of the edit log's batch (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §4 batch 1): after any series of saves — an editor's with its
// ChangeSet, one with a ChangeSet for another text, one without, an offline save based on an older text that the server merges, a change of the title
// alone — every version but `created` has its edit, an `exact` edit is its parent's text with the ops, a `merged` one applies to its parent's text, and
// no version is counted as missed (services/bodyEdits.ts, migrations 307 and 316). A save may also name the version it started from: the right one (the
// version holding the text it says it started from: `editor`, on exactly that version, also among versions of one text) or one of another text (found by the
// text, `hash`, as when it names nothing).
// Run count: PROPS_RUNS (default 8: a run is a dozen saves), seed PROPS_SEED. Both engines: a node database of its own.
import { ChangeSet } from "@codemirror/state";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "../../utils.js";
import { q } from "../../db.js";
import { deriveBodyEditOps } from "../../services/bodyEditOps.js";
import { applyBodyEditOps, type BodyEditOp } from "../../spine/bodyEditOps.js";
import { countBodyEditMisses } from "../../services/bodyEdits.js";
import { countVersionMisses } from "../../spine/noteVersions.js";
import { RealNode, onNode } from "../helpers/distSim/realNode.js";
import { checkAsync } from "../helpers/propsConfig.js";
import { buildSourceWorld, openNode, type SourceWorld } from "../helpers/stampedWorld.js";
import { isTestDatabase } from "../helpers/testDatabase.js";

const RUN_CAP = process.env.PROPS_RUNS ? Infinity : 8;
const line = fc.string({ unit: fc.constantFrom("a", "b", " ", "😀", "é", "字"), minLength: 1, maxLength: 8 });
/** One save: replace line `at` (of the text it is based on) with `text`, or add it; based on the text now or on an older one; how it says it. */
const save = fc.record({
  at: fc.nat(), text: line, add: fc.boolean(),
  based: fc.constantFrom("now", "now", "older"),
  says: fc.constantFrom("typed", "typed", "nothing", "wrong", "title"),
  names: fc.constantFrom("nothing", "nothing", "right", "right", "another text"),
  pick: fc.nat(),
});

/** One run of the property: the saves, then every check on the note's edit log. `namedRight` / `namedAndChecked` count the saves that named a version. */
let namedAndChecked = 0, namedRight = 0;
type Save = typeof save extends fc.Arbitrary<infer T> ? T : never;
async function editLogHolds(start: string[], saves: Save[]): Promise<void> {
  const texts = [start.join("\n")];
  const id = (await world.call("POST", "/api/nodes", { title: "P", markdown: texts[0], space_id: world.spaceA })).id as string;
  let title = 0;
  // every version of the note's text so far (the text each holds, as the server answered), and what each save that named a version should have been recorded as
  const versions: Array<{ key: string; text: string }> = [{
    key: (await q<{ version_key: string }>(`SELECT version_key FROM note_versions WHERE note_id = $1 AND unit = 'body'`, [id])).rows[0]!.version_key, text: texts[0]!,
  }];
  const named: Array<{ made: string; parent: string | null; base: string }> = [];
  for (const s of saves) {
    const now = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
    if (s.says === "title") { await world.call("PATCH", `/api/nodes/${id}`, { title: `P${++title}` }); continue; }
    const base = s.based === "older" ? texts[s.at % texts.length]! : now;
    const lines = base.split("\n");
    const at = s.at % (lines.length + (s.add ? 1 : 0));
    const next = (s.add ? [...lines.slice(0, at), s.text, ...lines.slice(at)] : lines.map((l, i) => (i === at ? s.text : l))).join("\n");
    if (next === base) continue;
    const ops = deriveBodyEditOps(base, next);
    const changes = s.says === "typed" ? ChangeSet.of(ops.map(([from, del, insert]) => ({ from, to: from + del, insert })), base.length).toJSON()
      : s.says === "wrong" ? ChangeSet.of([{ from: 0, insert: "?" }], base.length + 1).toJSON() : null;
    const holding = versions.filter((v) => v.text === base);
    const other = versions.filter((v) => v.text !== base);
    const name = s.names === "right" && holding.length > 0 ? holding[s.pick % holding.length]!.key : s.names === "another text" && other.length > 0 ? other[s.pick % other.length]!.key : undefined;
    const saved = await world.call("PATCH", `/api/nodes/${id}`, {
      markdown: next, ...(s.based === "older" || changes || name !== undefined ? { base_markdown: base } : {}),
      ...(changes ? { body_change: { changes, device: "prop" } } : {}),
      ...(name !== undefined ? { based_on_version: name } : {}),
    }) as { markdown: string; body_version: string | null; noop?: boolean };
    if (!saved.noop && saved.body_version) {
      versions.push({ key: saved.body_version, text: saved.markdown });
      if (name !== undefined) named.push({ made: saved.body_version, parent: s.names === "right" ? name : null, base });
    }
    texts.push(next);
  }
  const rows = (await q<{ version_key: string; kind: string; has_edit: boolean; lands: string | null; ops: BodyEditOp[] | null; text: string; parent_text: string | null }>(
    `SELECT v.version_key, v.kind, e.version_key IS NOT NULL AS has_edit, e.lands, e.ops, b.content AS text,
            (SELECT pb.content FROM note_versions p JOIN blobs pb ON pb.hash = p.content_hash WHERE p.note_id = v.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]) AS parent_text
       FROM note_versions v JOIN blobs b ON b.hash = v.content_hash LEFT JOIN note_body_edits e ON e.note_id = v.note_id AND e.version_key = v.version_key
      WHERE v.note_id = $1 AND v.unit = 'body'`, [id])).rows;
  for (const r of rows) {
    expect(r.has_edit, r.kind).toBe(r.kind !== "created");
    if (!r.has_edit) continue;
    expect(r.parent_text).not.toBeNull();
    const applied = applyBodyEditOps(r.parent_text!, r.ops!);
    if (r.lands === "exact") expect(applied).toBe(r.text);
    else expect(applied).not.toBeNull();
  }
  const internal = new Map(rows.map((r) => [`v:${sha256Hex(`${id}:${r.version_key}`)}`, r.version_key]));
  for (const m of named) {
    expect(internal.has(m.made)).toBe(true);
    const edit = (await q<{ parent_by: string; parent_keys: string[]; parent_text: string }>(
      `SELECT e.parent_by, e.parent_keys, b.content AS parent_text FROM note_body_edits e
         JOIN note_versions p ON p.note_id = e.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1] JOIN blobs b ON b.hash = p.content_hash
        WHERE e.note_id = $1 AND e.version_key = $2`, [id, internal.get(m.made)])).rows[0];
    if (!edit) continue; // a version this save made when it was a noop elsewhere is not listed; the counts below say none is missing
    namedAndChecked++; if (m.parent !== null) namedRight++;
    if (m.parent !== null) expect(edit, `named ${m.parent}`).toMatchObject({ parent_by: "editor", parent_keys: [internal.get(m.parent) ?? m.parent] });
    else { expect(edit.parent_by, "a name of another text is not taken").toBe("hash"); expect(edit.parent_text, "the parent found by hash holds the text the save started from").toBe(m.base); }
  }
  expect(await countBodyEditMisses()).toBe(0);
  expect(await countVersionMisses()).toBe(0);
}

let n: RealNode;
let world: SourceWorld;
beforeAll(async () => { n = await openNode("edits-property"); world = await buildSourceWorld(n); }, 120_000);
afterAll(async () => { await n?.close().catch(() => undefined); });

describe.skipIf(!isTestDatabase())("the edit log after any series of saves", () => {
  it("every version but `created` has its edit; an exact one is its parent's text with the ops; none is missed", async () => {
    namedAndChecked = 0; namedRight = 0;
    await onNode(n, async () => {
      await checkAsync(fc.asyncProperty(fc.array(line, { minLength: 1, maxLength: 5 }), fc.array(save, { minLength: 1, maxLength: 12 }), editLogHolds), RUN_CAP);
    });
    // the property looked at saves that named a version, right and wrong (not vacuously)
    expect(namedRight, "saves that named the right version").toBeGreaterThan(0);
    expect(namedAndChecked, "saves that named a version").toBeGreaterThan(namedRight);
  }, 900_000);

  // Nightly 2026-12-20, PROPS_SEED=808500678 PROPS_RUNS=2000 (found at run 14; PGlite, `npm run test:pglite` setup). Invariant: a save that names a
  // version of another text is not taken at its word; its edit's parent is found by hash and holds the text the save started from. Shortest sequence: a
  // note "a" becomes "字"; a save based on the older "a" adds a line "a" and is merged (the note now holds "字\na", no version holds "a\na"); another save
  // based on the older "a\na" adds a line and names a version of another text. Its edit is recorded `parent_by: "hash"`, but that parent holds "字\na",
  // not "a\na". The check of every `exact` edit holds on this sequence.
  // Likely cause: services/bodyEdits.ts falls back to a parent that does not hold the save's base text (the merged text) while still recording it as found by hash.
  // Pinned to this defect's own message: any other error (a 4xx/5xx answer, another invariant, a timeout) fails the case instead of passing it. When the
  // defect is fixed the rejection stops and this case fails: then call `editLogHolds` plainly.
  it("nightly 2026-12-20 (seed 808500678): the parent found by hash for a save naming another text holds the text it started from (known failure)", async () => {
    await onNode(n, async () => {
      await expect(editLogHolds(["a"], [
        { at: 0, text: "字", add: false, based: "now", says: "typed", names: "nothing", pick: 0 },
        { at: 0, text: "a", add: true, based: "older", says: "typed", names: "nothing", pick: 0 },
        { at: 855776294, text: "a", add: true, based: "older", says: "typed", names: "another text", pick: 0 },
        { at: 0, text: "a", add: false, based: "now", says: "typed", names: "nothing", pick: 0 },
      ])).rejects.toThrow(/^the parent found by hash holds the text the save started from: expected '字\\na' to be 'a\\na'/);
    });
  }, 120_000);
});
