// T10 (user decision 2026-10-16): a `#word` written in a note's text is not
// a tag. The published payload's `tags` (attachPublishedTags) lists the
// note's stored label tags only — a body `#foo` adds nothing, even when a tag
// named foo exists.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { getWorkspaceId } from "../db.js";
import { apiOnError } from "../httpError.js";
import { withIdempotencyKey } from "../spine/idempotency.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { attachPublishedTags, keepShownTags, scrubStoredSnapshot } from "../modules/website/publishing/redaction.js";
import nodes from "../routes/nodes.js";
import tags from "../routes/tags.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";

const admin: ActorCtx = { id: "published-tags-admin", name: "Test", type: "human", role: "admin" };
const ids: string[] = [];

const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => {
  c.set("actor", admin);
  await withIdempotencyKey(randomUUID(), next);
});
app.route("/api/nodes", nodes);
app.route("/api/tags", tags);

const send = (method: string, path: string, body: unknown) => app.request(path, {
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

async function created(response: Response): Promise<string> {
  expect(response.status).toBeLessThan(300);
  const { id } = await response.json() as { id: string };
  ids.push(id);
  return id;
}

describe.skipIf(!/_test\b/.test(process.env.DATABASE_URL ?? ""))("published tags are stored tags only (T10)", () => {
  beforeAll(async () => {
    const ws = await getWorkspaceId();
    Object.assign(admin, await persistActor(ws, admin));
  });
  afterEach(async () => { await awaitAllDispatchers(); });
  afterAll(async () => {
    await awaitAllDispatchers();
    await seedQ("DELETE FROM content_nodes WHERE id = ANY($1::uuid[])", [ids]);
  });

  it("a body #name is not listed; a tag applied to the note is", async () => {
    const name = `t10-${randomUUID().slice(0, 8)}`;
    const tagId = await created(await send("POST", "/api/tags", { name }));
    const textOnly = await created(await send("POST", "/api/nodes", { title: "Text only", markdown: `Body says #${name} and #nosuchtag` }));
    const tagged = await created(await send("POST", "/api/nodes", { title: "Tagged", markdown: "No hashtags here" }));
    expect((await send("PUT", `/api/nodes/${tagged}/tags/${tagId}`, {})).status).toBeLessThan(300);

    const payload: Array<{ id: string; tags?: string[] }> = [{ id: textOnly }, { id: tagged }];
    await attachPublishedTags(payload);
    expect(payload[0]!.tags).toEqual([]);
    expect(payload[1]!.tags).toEqual([name]);
  });

  it("a tag with fields is listed too, so its date rule and chip reach the site", async () => {
    const name = `t10-fields-${randomUUID().slice(0, 8)}`;
    const tagId = await created(await send("POST", "/api/tags", { name }));
    await seedQ(`UPDATE content_nodes SET tag_schema = '{"fields":[{"key":"source","type":"text"}]}'::jsonb WHERE id = $1`, [tagId]);
    const tagged = await created(await send("POST", "/api/nodes", { title: "Article", markdown: "Body" }));
    expect((await send("PUT", `/api/nodes/${tagged}/tags/${tagId}`, {})).status).toBeLessThan(300);

    const payload: Array<{ id: string; tags?: string[] }> = [{ id: tagged }];
    await attachPublishedTags(payload);
    expect(payload[0]!.tags).toEqual([name]);
  });

  it("two tags of one name are listed once, and a served page keeps only the tags it still shows", async () => {
    const name = `t10-served-${randomUUID().slice(0, 8)}`;
    const top = await created(await send("POST", "/api/tags", { name }));
    const parent = await created(await send("POST", "/api/tags", { name: `${name}-parent` }));
    const nested = await created(await send("POST", "/api/tags", { name: `${name}-child` }));
    await seedQ(`UPDATE content_nodes SET parent_id = $1, title = $2 WHERE id = $3`, [parent, name, nested]);
    const other = await created(await send("POST", "/api/tags", { name: `${name}-other` }));
    const note = await created(await send("POST", "/api/nodes", { title: "Tagged twice", markdown: "Body" }));
    for (const tag of [top, nested, other]) expect((await send("PUT", `/api/nodes/${note}/tags/${tag}`, {})).status).toBeLessThan(300);

    const payload: Array<{ id: string; tags?: string[] }> = [{ id: note }];
    await attachPublishedTags(payload);
    expect(payload[0]!.tags).toEqual([name, `${name}-other`]);

    await seedQ(`UPDATE content_nodes SET hidden = true WHERE id = $1`, [other]);
    // The frozen payload also names a tag applied after nothing: a snapshot only ever loses tags here.
    const frozen = [{ id: note, tags: [name, `${name}-other`, "removed long ago"] }, { id: randomUUID(), tags: [name] }];
    await keepShownTags(frozen);
    expect(frozen.map((n) => n.tags)).toEqual([[name], []]);
  });

  it("a stored snapshot scrubbed after a permanent delete names the gone note nowhere and keeps the rest of its design", async () => {
    const [kept, gone, tag] = [randomUUID(), randomUUID(), randomUUID()];
    const row = (id: string) => ({ id, title: id === kept ? "Kept" : "Gone", excerpt: "was [[Gone]]", fields: { note: "after [[Gone]]", count: 3 } });
    const payload = {
      nodes: [{ id: kept, title: "Kept", slug: "kept", markdown: "# Kept\n\nbody [[Gone]]" }],
      presentation: { design: { resolved: { block: [row(kept), row(gone)] }, tag_pages: { [tag]: { title: "Tag", rows: [row(kept)] } }, tag_names: { [tag]: "Tag" } } },
    };
    await scrubStoredSnapshot({ payload });
    const left = { id: kept, title: "Kept", excerpt: "body (private)", fields: { note: "after (private)", count: 3 } };
    expect(payload.presentation.design).toMatchObject({
      resolved: { block: [left] }, tag_pages: { [tag]: { title: "Tag", rows: [left] } }, tag_names: { [tag]: "Tag" },
    });
    expect(payload.presentation.design.resolved.block).toHaveLength(1);
    expect(payload.nodes[0]!.markdown).toBe("# Kept\n\nbody (private)");
  });

  // A snapshot stored before sites had a design (or publishes of a site without one) is still cleaned after a permanent delete.
  it("a stored snapshot without a design, or without any presentation, is scrubbed too", async () => {
    for (const presentation of [undefined, {}, { design: null }]) {
      const payload = { nodes: [{ id: randomUUID(), title: "Kept", slug: "kept", markdown: "body [[Gone]]" }], ...(presentation ? { presentation } : {}) };
      await scrubStoredSnapshot({ payload });
      expect(payload.nodes[0]!.markdown).toBe("body (private)");
      expect(payload).toEqual({ ...payload, ...(presentation ? { presentation } : {}) });
    }
  });

  // The aliases are read from the database, not carried in the payload: without them the cleanup would cut a good link.
  it("a stored snapshot keeps a link that names a page by its alias", async () => {
    const note = await created(await send("POST", "/api/nodes", { title: `User guide ${randomUUID().slice(0, 8)}`, markdown: "Body" }));
    const alias = `Guide ${randomUUID().slice(0, 8)}`;
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value) VALUES ($1, $2, 'aliases', $3)`,
      [await getWorkspaceId(), note, JSON.stringify([alias])]);
    const payload = { nodes: [{ id: note, title: "User guide", slug: "user-guide", markdown: `read [[${alias}]] not [[Gone]]` }] };
    await scrubStoredSnapshot({ payload });
    expect(payload.nodes[0]!.markdown).toBe(`read [[${alias}]] not (private)`);
  });
});
