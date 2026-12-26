// Random saves, tag renames and new tags under old names, through the real routes: each tagged paragraph carries exactly the tags its words
// meant when they were written (services/blockNodes.ts carriedTags). SAFETY: only runs against a *_test database; skips otherwise.
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../../db.js";
import { apiOnError } from "../../httpError.js";
import nodesRouter from "../../routes/nodes.js";
import tagsRouter from "../../routes/tags.js";
import type { ActorCtx } from "../../types.js";
import { persistActor } from "../helpers/persistActor.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";
import { checkAsync } from "../helpers/propsConfig.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "block-tags-props", name: "Props", role: "admin", type: "human" };
vi.mock("../../db.js", async (original) => ({ ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/tags", tagsRouter);
registerShippedModules();
const call = async (path: string, method: string, body: unknown) => {
  const res = await app.request(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status, `${method} ${path}: ${await res.clone().text()}`).toBeLessThan(300);
  return await res.json() as { id: string };
};

type Op = { kind: "add" | "word" | "unword" | "rename" | "remake" | "other"; a: number; b: number };
const op: fc.Arbitrary<Op> = fc.record({ kind: fc.constantFrom("add", "add", "word", "unword", "rename", "rename", "remake", "remake", "other", "other"), a: fc.integer({ min: 0, max: 11 }), b: fc.integer({ min: 0, max: 11 }) });

async function run(ops: Op[]): Promise<void> {
  workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('props',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  actor = await persistActor(workspaceId, { ...actor, id: `props-${randomUUID()}` });
  const note = (await call("/nodes", "POST", { title: `props ${randomUUID()}`, markdown: "開頭" })).id;
  const names = ["甲", "乙", "丙"]; // every name ever a tag's
  const holder = async (name: string) => (await q<{ id: string }>(
    "SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND deleted_at IS NULL AND title = $2", [workspaceId, name])).rows[0]?.id;
  // The model: each paragraph's words, and the tag each word meant when it was written.
  const paragraphs: Map<string, string>[] = [];
  let others = 0;
  const save = async (words: string[][]) => {
    const body = ["開頭", ...words.map((w, i) => `段落${i}號 {${w.join(", ")}}`), ...Array.from({ length: others }, (_, i) => `別段${i}`)].join("\n\n");
    await call(`/nodes/${note}`, "PATCH", { markdown: body });
  };
  const written = () => paragraphs.map((p) => [...p.keys()]);
  const meant = async (p: Map<string, string>, name: string) => p.set(name, (await holder(name))!);
  for (const o of ops) {
    const name = names[o.a % names.length]!;
    const at = paragraphs.length ? o.b % paragraphs.length : -1;
    if (o.kind === "add") {
      const picked = [...new Set([name, names[names.length - 1 - (o.b % names.length)]!])]; // often an old name with a renamed one
      await save([...written(), picked]);
      const p = new Map<string, string>();
      for (const n of picked) await meant(p, n);
      paragraphs.push(p);
    } else if (o.kind === "word" && at >= 0 && !paragraphs[at]!.has(name)) {
      const words = written();
      words[at]!.push(name);
      await save(words);
      await meant(paragraphs[at]!, name);
    } else if (o.kind === "unword" && at >= 0 && paragraphs[at]!.size > 1) {
      // Only a name that still names one of the paragraph's tags, one no other word of it means (carriedTags says why).
      const p = paragraphs[at]!;
      const gone = [...p.keys()][o.a % p.size]!;
      const id = p.get(gone)!;
      if ((await holder(gone)) !== id || [...p.values()].filter((v) => v === id).length > 1) continue;
      // The one exception to "a word keeps what it meant": words that outnumber their tags (two names of one tag) cannot say which tag a taken-out
      // name meant, so the whole paragraph is read again by name (carriedTags), and an old name then gets a tag of its own.
      const shared = new Set(p.values()).size !== p.size;
      p.delete(gone);
      await save(written());
      if (shared) for (const n of p.keys()) await meant(p, n);
    } else if (o.kind === "rename") {
      const id = await holder(name);
      if (!id) continue;
      const to = `名${names.length}`;
      await call(`/tags/${id}`, "PATCH", { name: to });
      names.push(to);
    } else if (o.kind === "remake") {
      // A name a rename left free, so that old text and a new tag meet.
      const free: string[] = [];
      for (const n of names) if (!(await holder(n))) free.push(n);
      if (free.length) await call("/tags", "POST", { name: free[o.a % free.length] });
    } else if (o.kind === "other") {
      others += 1;
      await save(written());
    }
    for (const [i, p] of paragraphs.entries()) {
      const tags = (await q<{ id: string }>(
        `SELECT bt.tag_id::text AS id FROM block_nodes b JOIN block_node_tags bt ON bt.block_node_id = b.id
          WHERE b.note_id = $1 AND b.hidden_at IS NULL AND b.text_cache LIKE $2`, [note, `段落${i}號%`])).rows.map((r) => r.id);
      expect(tags.sort(), `paragraph ${i} {${[...p.keys()].join(", ")}} after ${o.kind}`).toEqual([...new Set(p.values())].sort());
    }
  }
}

describe.skipIf(!isTestDb)("paragraph tags follow their words through renames", () => {
  it("random saves, renames and remade names", async () => {
    await checkAsync(fc.asyncProperty(fc.array(op, { minLength: 6, maxLength: 16, size: "max" }), run), 40);
  }, 600_000);
});
