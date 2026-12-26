// Random renames, tag changes, text edits and exchanges on two nodes: after a node saves a note, each tagged paragraph carries the tags its words
// name there (services/blockNodes.ts carriedTags). The one exception: an old name of a renamed tag, still written, means that tag.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { randomUUID } from "node:crypto";
import { q } from "../../db.js";
import { onNode } from "../helpers/distSim/realNode.js";
import { twoNodes, type TwoNodes } from "../helpers/twoRouteNodes.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { checkAsync } from "../helpers/propsConfig.js";

registerShippedModules();

type Op = { on: 0 | 1; kind: "word" | "unword" | "swap" | "edit" | "rename" | "exchange"; a: number; b: number };
const op: fc.Arbitrary<Op> = fc.record({
  on: fc.constantFrom(0 as const, 1 as const),
  kind: fc.constantFrom("word", "unword", "swap", "swap", "edit", "edit", "rename", "exchange", "exchange", "exchange"),
  a: fc.integer({ min: 0, max: 11 }), b: fc.integer({ min: 0, max: 2 }),
});

describe.skipIf(!isTestDatabase())("paragraph tags follow their words on two nodes", () => {
  let two: TwoNodes;
  beforeAll(async () => { two = await twoNodes(); }, 600_000);
  afterAll(async () => { await two?.close(); });

  async function run(ops: Op[]): Promise<void> {
    const run = randomUUID().slice(0, 4);
    const names = ["甲", "乙", "丙"].map((n) => `${n}${run}`); // every name ever a tag's
    const { peers, on, settle } = two;
    const words: string[][] = names.map((n) => [n]);
    const host = (await on[0]("POST", "/api/nodes", { id: randomUUID(), title: `props ${run}`, space_id: peers[0].space,
      markdown: words.map((w, i) => `段落${i}號 {${w.join(", ")}}`).join("\n\n") })).id as string;
    await settle();
    // every title each tag has been seen under, on either node
    const titles = new Map<string, Set<string>>();
    const see = async () => {
      for (const p of peers) {
        const rows = await onNode(p.node, async () => (await q<{ id: string; title: string }>("SELECT id::text, title FROM content_nodes WHERE node_type = 'class_tag'")).rows);
        for (const r of rows) titles.set(r.id, (titles.get(r.id) ?? new Set()).add(r.title));
      }
    };
    await see();
    for (const [step, o] of ops.entries()) {
      const p = peers[o.on];
      if (o.kind === "exchange") { await settle(); await see(); continue; }
      const name = names[o.a % names.length]!;
      if (o.kind === "rename") {
        const id = await onNode(p.node, async () => (await q<{ id: string }>("SELECT id::text FROM content_nodes WHERE title = $1 AND node_type = 'class_tag' AND deleted_at IS NULL", [name])).rows[0]?.id);
        if (!id) continue;
        const to = `名${step}${run}`;
        await on[o.on]("PATCH", `/api/tags/${id}`, { name: to });
        names.push(to);
        await see();
        continue;
      }
      let body = (await on[o.on]("GET", `/api/nodes/${host}`)).markdown as string;
      const line = new RegExp(`(段落${o.b}號[^{\\n]*)\\{([^}]*)\\}`);
      const found = line.exec(body);
      if (!found) continue;
      const has = found[2]!.split(", ");
      const next = o.kind === "word" ? [...new Set([...has, name])]
        : o.kind === "unword" && has.length > 1 ? has.filter((_, i) => i !== o.a % has.length)
          : o.kind === "swap" ? [...new Set([name, ...has.slice(1)])] : has;
      body = body.replace(line, `$1${o.kind === "edit" ? `改${step}` : ""}{${next.join(", ")}}`);
      await on[o.on]("PATCH", `/api/nodes/${host}`, { markdown: `${body}\n\n步${step}` });
      await see();
      const saved = (await on[o.on]("GET", `/api/nodes/${host}`)).markdown as string;
      for (let i = 0; i < words.length; i++) {
        const written = new RegExp(`段落${i}號[^{\\n]*\\{([^}]*)\\}`).exec(saved)![1]!.split(", ");
        const tags = await onNode(p.node, async () => (await q<{ id: string }>(
          `SELECT bt.tag_id::text AS id FROM block_nodes b JOIN block_node_tags bt ON bt.block_node_id = b.id
            WHERE b.note_id = $1 AND b.hidden_at IS NULL AND b.text_cache LIKE $2`, [host, `段落${i}號%`])).rows.map((r) => r.id));
        const what = `${p.name}: paragraph ${i} {${written.join(", ")}} after step ${step} ${o.kind}, tags ${tags.map((t) => [...titles.get(t)!].join("/")).join(" ")}`;
        for (const w of written) expect(tags.some((t) => titles.get(t)!.has(w)), `${what}: no tag for ${w}`).toBe(true);
        for (const t of tags) expect(written.some((w) => titles.get(t)!.has(w)), `${what}: a tag no word names`).toBe(true);
      }
    }
  }

  it("random renames, tag changes, edits and exchanges", async () => {
    await checkAsync(fc.asyncProperty(fc.array(op, { minLength: 6, maxLength: 14, size: "max" }), run), 15);
  }, 900_000);
});
