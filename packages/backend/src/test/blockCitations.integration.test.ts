// 「被引用 N 次」: who cites the paragraphs of a note (services/blockCitations.ts,
// route GET /nodes/:id/block-citations). The count is made from the part links
// bound to this note's paragraphs, cut by the caller's read scope inside the query:
// a note the reader cannot read is neither listed nor counted.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { createNote } from "../services/noteCreate.js";
import { updateNode } from "../services/nodeUpdate.js";
import { listBlockCitations } from "../services/blockCitations.js";
import { ensureBlockAnchor } from "../services/blockAnchors/index.js";
import { createBlockLink } from "../services/blockLinks.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { adminOnlySpace, joinDefaultSpace, putInSpace } from "./helpers/spaceFixtures.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let owner: ActorCtx = { id: "cite-admin", name: "Cite admin", role: "admin", type: "human" };
let outsider: ActorCtx = { id: "cite-viewer", name: "Cite outsider", role: "editor", type: "human" };
let reader: ActorCtx = owner;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", reader); await next(); });
app.route("/nodes", nodesRouter);

let defaultSpace = "";
let privateSpace = "";
const tag = () => randomUUID().slice(0, 6);
const note = async (title: string, markdown: string, spaceId?: string) => {
  // Created in its space: a link is matched within the citing note's space when it is saved.
  return String((await createNote({ actor: owner, workspaceId, title, markdown, spaceId: spaceId ?? defaultSpace, event: { uiContext: "test" } })).node.id);
};
/** The anchor of the block of `noteId` that contains `needle`: a paragraph is cited by its anchor's id (the text has no `^id`). */
const anchorOf = async (noteId: string, needle: string) => {
  const markdown = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [noteId])).rows[0]!.markdown;
  return (await ensureBlockAnchor(workspaceId, noteId, markdown, markdown.indexOf(needle), { actor: owner }))!;
};
const citations = async (id: string, as: ActorCtx = owner) => (await listBlockCitations(as, workspaceId, id))
  .map((r) => `${r.block_ref}:${r.source_title}:${r.uses}`).sort();

describe.skipIf(!isTestDb)("block citations (DB)", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Cite',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(workspaceId, owner);
    outsider = await persistActor(workspaceId, outsider);
    await joinDefaultSpace(workspaceId, owner.id, "admin");
    await joinDefaultSpace(workspaceId, outsider.id);
    defaultSpace = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [workspaceId])).rows[0]!.id;
    privateSpace = await adminOnlySpace(workspaceId, `private-${tag()}`, [owner.id]);
  });

  /** Writes a note that cites each `[needle, embed?]` paragraph of `target` by a part link. */
  const citing = async (title: string, target: string, cites: Array<[needle: string, embed?: boolean]>) => {
    const id = await note(title, "x\n");
    const links: string[] = [];
    for (const [needle, embed] of cites) links.push(`${embed ? "!" : ""}[[${(await partLink(id, target, needle)).link}]]`);
    await write(id, `${links.join(" 和 ")}\n`);
    return id;
  };

  it("counts links and embeds by paragraph, a note citing twice counts twice", async () => {
    const t = tag();
    const target = await note(`Target-${t}`, "第一段\n\n第二段\n");
    const p1 = await anchorOf(target, "第一段"), p2 = await anchorOf(target, "第二段");
    const one = `One-${t}`, two = `Two-${t}`;
    await citing(one, target, [["第一段"]]);
    await citing(two, target, [["第一段", true], ["第一段"], ["第二段"]]);
    expect(await citations(target)).toEqual([`${p1}:${one}:1`, `${p1}:${two}:2`, `${p2}:${two}:1`].sort());
  });

  it("a link to the whole note, a heading, the old `#^id` or another note is not a citation", async () => {
    const t = tag();
    const target = await note(`Target-${t}`, "段\n");
    const p1 = await anchorOf(target, "段");
    await note(`Plain-${t}`, `[[Target-${t}]] [[Target-${t}#標題]] [[Target-${t}#^${p1}]]\n`);
    expect(await citations(target)).toEqual([]);
  });

  it("follows edits and removal of the citing text", async () => {
    const t = tag();
    const target = await note(`Target-${t}`, "段\n");
    const p1 = await anchorOf(target, "段");
    const source = await citing(`Src-${t}`, target, [["段"]]);
    expect(await citations(target)).toEqual([`${p1}:Src-${t}:1`]);
    await updateNode(workspaceId, source, { markdown: "不再引用\n" }, { actor: owner });
    expect(await citations(target)).toEqual([]);
  });

  it("a citing note the reader cannot read is not listed or counted", async () => {
    // The read scope in the query cuts the note moved where the reader cannot see it.
    const t = tag();
    const target = await note(`Target-${t}`, "段\n");
    const p1 = await anchorOf(target, "段");
    await citing(`Open-${t}`, target, [["段"]]);
    await putInSpace(await citing(`Secret-${t}`, target, [["段"], ["段"]]), privateSpace);
    expect(await citations(target, owner)).toEqual([`${p1}:Open-${t}:1`, `${p1}:Secret-${t}:2`].sort());
    expect(await citations(target, outsider)).toEqual([`${p1}:Open-${t}:1`]);
  });

  it("an unreadable or missing note answers like one nobody cites", async () => {
    const t = tag();
    const hidden = await note(`Hidden-${t}`, "段\n", privateSpace);
    await putInSpace(await citing(`Src-${t}`, hidden, [["段"]]), privateSpace);
    expect(await citations(hidden, outsider)).toEqual([]);
    expect(await citations(randomUUID())).toEqual([]);
  });

  /** Binds a part link `[[target/開頭]]` from `source` to the paragraph of `target` that contains `needle`. */
  const partLink = async (source: string, target: string, needle: string) => {
    const markdown = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [target])).rows[0]!.markdown;
    return createBlockLink({ workspaceId, actor: owner, targetNoteId: target, sourceNoteId: source, at: markdown.indexOf(needle), seenText: needle });
  };
  const write = (id: string, markdown: string) => updateNode(workspaceId, id, { markdown }, { actor: owner });

  it("counts part links by the paragraph their binding names, each link once", async () => {
    const t = tag();
    const target = await note(`Target-${t}`, "蘋果段落\n\n香蕉段落\n");
    const source = await note(`Src-${t}`, "x\n");
    expect(await citations(target)).toEqual([]);
    const a = await partLink(source, target, "蘋果段落");
    expect(await citations(target)).toEqual([]); // bound, not yet written into the text
    const b = await partLink(source, target, "香蕉段落");
    await write(source, `[[${a.link}]] 和 ![[${a.link}]]\n\n[[${a.link}]] [[${b.link}]]\n`);
    expect(await citations(target)).toEqual([`${a.anchorId}:Src-${t}:3`, `${b.anchorId}:Src-${t}:1`].sort());
    expect((await listBlockCitations(owner, workspaceId, target)).find((r) => r.block_ref === a.anchorId)?.link).toBe(`[[${a.link}]]`);
    await write(source, "刪掉了\n");
    expect(await citations(target)).toEqual([]);
  });

  it("counts a part link written in the note itself, and hides one in a note the reader cannot read", async () => {
    const t = tag();
    const target = await note(`Target-${t}`, "蘋果段落\n");
    const own = await partLink(target, target, "蘋果段落");
    await write(target, `蘋果段落\n\n看 [[${own.link}]]\n`);
    const secret = await note(`Secret-${t}`, "x\n");
    const hidden = await partLink(secret, target, "蘋果段落");
    await write(secret, `[[${hidden.link}]]\n`);
    await putInSpace(secret, privateSpace);
    expect(await citations(target, owner)).toEqual([`${own.anchorId}:Secret-${t}:1`, `${own.anchorId}:Target-${t}:1`]);
    expect(await citations(target, outsider)).toEqual([`${own.anchorId}:Target-${t}:1`]);
  });

  it("the route answers { citations } and an empty list for a malformed id", async () => {
    const t = tag();
    const target = await note(`Target-${t}`, "段\n");
    const p1 = await anchorOf(target, "段");
    await citing(`Src-${t}`, target, [["段"]]);
    reader = owner;
    const res = await app.request(`/nodes/${target}/block-citations`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ citations: [{ block_ref: p1, source_id: expect.any(String), source_title: `Src-${t}`, uses: 1, link: expect.stringMatching(/^\[\[Target-.*\/段\]\]$/) }] });
    expect(await (await app.request(`/nodes/not-a-uuid/block-citations`)).json()).toEqual({ citations: [] });
  });
});
