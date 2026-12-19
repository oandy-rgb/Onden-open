// ② of the edit log's batch (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §4 batch 1): after any series of saves — an editor's with its
// ChangeSet, one with a ChangeSet for another text, one without, an offline save based on an older text that the server merges, a change of the title
// alone — every version but `created` has its edit, an `exact` edit is its parent's text with the ops, a `merged` one applies to its parent's text, and
// no version is counted as missed (services/bodyEdits.ts, migration 307).
// Run count: PROPS_RUNS (default 8: a run is a dozen saves), seed PROPS_SEED. Both engines: a node database of its own.
import { ChangeSet } from "@codemirror/state";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { q } from "../../db.js";
import { applyBodyEditOps, deriveBodyEditOps, type BodyEditOp } from "../../services/bodyEditOps.js";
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
});

let n: RealNode;
let world: SourceWorld;
beforeAll(async () => { n = await openNode("edits-property"); world = await buildSourceWorld(n); }, 120_000);
afterAll(async () => { await n?.close().catch(() => undefined); });

describe.skipIf(!isTestDatabase())("the edit log after any series of saves", () => {
  it("every version but `created` has its edit; an exact one is its parent's text with the ops; none is missed", async () => {
    await onNode(n, async () => {
      await checkAsync(fc.asyncProperty(fc.array(line, { minLength: 1, maxLength: 5 }), fc.array(save, { minLength: 1, maxLength: 12 }), async (start, saves) => {
        const texts = [start.join("\n")];
        const id = (await world.call("POST", "/api/nodes", { title: "P", markdown: texts[0], space_id: world.spaceA })).id as string;
        let title = 0;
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
          await world.call("PATCH", `/api/nodes/${id}`, {
            markdown: next, ...(s.based === "older" || changes ? { base_markdown: base } : {}),
            ...(changes ? { body_change: { changes, device: "prop" } } : {}),
          });
          texts.push(next);
        }
        const rows = (await q<{ kind: string; has_edit: boolean; lands: string | null; ops: BodyEditOp[] | null; text: string; parent_text: string | null }>(
          `SELECT v.kind, e.version_key IS NOT NULL AS has_edit, e.lands, e.ops, b.content AS text,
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
        expect(await countBodyEditMisses()).toBe(0);
        expect(await countVersionMisses()).toBe(0);
      }), RUN_CAP);
    });
  }, 900_000);
});
