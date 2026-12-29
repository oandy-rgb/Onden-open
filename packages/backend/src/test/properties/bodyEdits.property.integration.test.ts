// ② of the edit log's batch (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §4 batch 1): after any series of saves — an editor's with its
// ChangeSet, one with a ChangeSet for another text, one without, an offline save based on an older text that the server merges, a change of the title
// alone — every version but `created` has its edit, an `exact` edit is its parent's text with the ops, a `merged` one applies to its parent's text, and
// no version is counted as missed (services/bodyEdits.ts, migrations 307 and 316). A save may also name the version it started from: the right one (the
// version holding the text it says it started from: `editor`, on exactly that version, also among versions of one text) or one of another text (found by the
// text, `hash`, as when it names nothing). The versions include the text a writer sent when the server merged it into another (services/nodeUpdate.ts keeps
// it), so a save that started from that text is found by it; one that started from a text the server never received goes on the latest version (`latest`).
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
  // "unsent": the text the save started from never reached the server (the save before it was lost)
  based: fc.constantFrom("now", "now", "older", "unsent"),
  says: fc.constantFrom("typed", "typed", "nothing", "wrong", "title"),
  names: fc.constantFrom("nothing", "nothing", "right", "right", "another text"),
  pick: fc.nat(),
});

/** Every run ends with these two, so it never goes without a save that names the right version and one that names another text's
 *  (both add a line, so each makes a version; after the first there is a version of another text to name). */
const namedBoth = (["right", "another text"] as const).map((names): Save => ({ at: 0, text: "a", add: true, based: "now", says: "typed", names, pick: 0 }));

/** One run of the property: the saves, then every check on the note's edit log. `namedRight` / `namedAndChecked` count the saves that named a version. */
let namedAndChecked = 0, namedRight = 0, onLatest = 0;
type Save = typeof save extends fc.Arbitrary<infer T> ? T : never;
async function editLogHolds(start: string[], saves: Save[]): Promise<void> {
  const texts = [start.join("\n")];
  const id = (await world.call("POST", "/api/nodes", { title: "P", markdown: texts[0], space_id: world.spaceA })).id as string;
  let title = 0;
  // every version of the note's text so far (the text each holds, as the server answered), and what each save that named a version should have been recorded as
  const versions: Array<{ key: string; text: string }> = [{
    key: (await q<{ version_key: string }>(`SELECT version_key FROM note_versions WHERE note_id = $1 AND unit = 'body'`, [id])).rows[0]!.version_key, text: texts[0]!,
  }];
  const named: Array<{ made: string; parent: string | null; base: string; held: boolean; holds: string[] }> = [];
  const conflictEvents = async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM domain_events WHERE event_type = 'BODY_CONFLICT' AND target_id = $1`, [id])).rows[0]!.n;
  // the texts sent that the server merged into another: kept as versions no answer names
  const kept = new Set<string>();
  for (const s of saves) {
    const now = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
    if (s.says === "title") { await world.call("PATCH", `/api/nodes/${id}`, { title: `P${++title}` }); continue; }
    const base = s.based === "older" ? texts[s.at % texts.length]! : s.based === "unsent" ? `${now}\n${s.text}¤` : now;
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
    const conflictsBefore = await conflictEvents();
    const saved = await world.call("PATCH", `/api/nodes/${id}`, {
      markdown: next, ...(s.based !== "now" || changes || name !== undefined ? { base_markdown: base } : {}),
      ...(changes ? { body_change: { changes, device: "prop" } } : {}),
      ...(name !== undefined ? { based_on_version: name } : {}),
    }) as { markdown: string; body_version: string | null; noop?: boolean };
    const heldBefore = holding.length > 0 || kept.has(base);
    if (saved.markdown !== next) kept.add(next);
    if (!saved.noop && saved.body_version) {
      // a save the server merged cleanly also holds the version the note had before it (spine/bodyParents.ts)
      const holds = base !== now && (await conflictEvents()) === conflictsBefore ? [versions.at(-1)!.key] : [];
      versions.push({ key: saved.body_version, text: saved.markdown });
      if (name !== undefined) named.push({ made: saved.body_version, parent: s.names === "right" ? name : null, base, held: heldBefore, holds });
    }
    texts.push(next);
  }
  const rows = (await q<{ version_key: string; kind: string; has_edit: boolean; lands: string | null; ops: BodyEditOp[] | null; text: string; parent_text: string | null }>(
    `SELECT v.version_key, v.kind, e.version_key IS NOT NULL AS has_edit, e.lands, e.ops, b.content AS text,
            (SELECT pb.content FROM note_versions p JOIN blobs pb ON pb.hash = p.content_hash WHERE p.note_id = v.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]) AS parent_text
       FROM note_versions v JOIN blobs b ON b.hash = v.content_hash LEFT JOIN note_body_edits e ON e.note_id = v.note_id AND e.version_key = v.version_key
      WHERE v.note_id = $1 AND v.unit = 'body'`, [id])).rows;
  const stored = new Set(rows.map((r) => r.text));
  for (const text of kept) expect(stored.has(text), `the text sent is a version: ${JSON.stringify(text)}`).toBe(true);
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
    if (m.parent !== null) expect(edit, `named ${m.parent}`).toMatchObject({ parent_by: "editor", parent_keys: [m.parent, ...m.holds].map((k) => internal.get(k) ?? k) });
    else {
      // a name of another text is not taken: the version holding the text the save started from, or, when none holds it, the note's latest version
      expect(edit.parent_by).toBe(m.held ? "hash" : "latest");
      if (m.held) expect(edit.parent_text, "the parent found by hash holds the text the save started from").toBe(m.base);
      else onLatest++;
    }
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
      await checkAsync(fc.asyncProperty(fc.array(line, { minLength: 1, maxLength: 5 }), fc.array(save, { minLength: 1, maxLength: 12 }).map((saves) => [...saves, ...namedBoth]), editLogHolds), RUN_CAP);
    });
    // the property looked at saves that named a version, right and wrong (not vacuously)
    expect(namedRight, "saves that named the right version").toBeGreaterThan(0);
    expect(namedAndChecked, "saves that named a version").toBeGreaterThan(namedRight);
  }, 900_000);

  // Two sequences the random runs found (nightly 2026-12-20, PROPS_SEED=808500678; acc-wave-30, 2026-12-22): a save based on an older text is merged on
  // the server, and the next save starts from the text it sent and names a version of another one. That text is a version (kept beside the merged one), so
  // the parent is found by it, and holds the text the save started from.
  it.each<{ name: string; saves: Save[] }>([
    { name: "the note changed, then two saves on the older line", saves: [
      { at: 0, text: "字", add: false, based: "now", says: "typed", names: "nothing", pick: 0 },
      { at: 0, text: "a", add: true, based: "older", says: "typed", names: "nothing", pick: 0 },
      { at: 855776294, text: "a", add: true, based: "older", says: "typed", names: "another text", pick: 0 },
      { at: 0, text: "a", add: false, based: "now", says: "typed", names: "nothing", pick: 0 },
    ] },
    { name: "a line added, then two saves on the older line", saves: [
      { at: 0, text: "a", add: true, based: "now", says: "typed", names: "nothing", pick: 0 },
      { at: 0, text: "aa", add: false, based: "older", says: "typed", names: "nothing", pick: 0 },
      { at: 1242290672, text: "a", add: false, based: "older", says: "typed", names: "another text", pick: 0 },
    ] },
  ])("a save started from a text only ever sent goes on that version: $name", async ({ saves }) => {
    await onNode(n, () => editLogHolds(["a"], saves));
  }, 120_000);

  it("a save started from a text the server never received goes on the latest version", async () => {
    onLatest = 0;
    await onNode(n, () => editLogHolds(["a"], [
      { at: 0, text: "字", add: false, based: "now", says: "typed", names: "nothing", pick: 0 },
      { at: 0, text: "b", add: true, based: "unsent", says: "typed", names: "another text", pick: 0 },
    ]));
    expect(onLatest).toBe(1);
  }, 120_000);
});
