// What a note's writer hides (HTML comments, `key:: value` lines: @onden/markdown
// readerMarkdown) leaves by no public way: the published payload (what the site's
// pages, feed, page description and search index are drawn from), a snapshot
// stored before this rule, the old edition pages and the single-note HTML export.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import type { ActorCtx } from "../types.js";
import { buildCandidate } from "../modules/website/publishing/snapshot.js";
import { loadServedSite, singleNoteExport } from "../modules/website/publishing/servedSite.js";
import { typedTextForReaders } from "../modules/website/publishing/redaction.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { publishDefaultSpace } from "./helpers/spaceFixtures.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);

const BODY = [
  "# Post",
  "owner:: SECRETKEY",
  "First <!-- SECRETINLINE --> words.",
  "<!--", "", "SECRETBLOCK", "", "-->",
  "```onden-query", "tags: nothing", "```",
  "<!-- ![[SECRETEMBED]] -->",
  "Last words. `<!-- shown code -->`",
].join("\n");

let WS = "";
let owner: ActorCtx;
let id = "";

describe.skipIf(!isTestDb)("hidden text on the published site (DB)", () => {
  beforeEach(async () => {
    const stamp = randomUUID().slice(0, 8);
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Hidden', $1) RETURNING id::text`, [`hidden-${stamp}`])).rows[0]!.id;
    await publishDefaultSpace(WS);
    owner = await persistActor(WS, { id: "", name: `Hidden owner ${stamp}`, role: "admin", type: "human" });
    id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','content','Post',$2,$3) RETURNING id`,
      [WS, `post-${stamp}`, BODY],
    )).rows[0]!.id;
  });

  async function store(payload: unknown, c: { title: string; homeNodeId: string | null; eventCursor: number }) {
    await q(
      `INSERT INTO publish_snapshots (workspace_id, title, home_node_id, event_cursor, payload, artifact_ref) VALUES ($1,$2,$3,$4,$5,'/site/')`,
      [WS, c.title, c.homeNodeId, c.eventCursor, payload],
    );
  }
  function expectClean(text: string) {
    expect(text).not.toContain("SECRET");
    expect(text).toContain("words.");
    expect(text).toContain("shown code");
  }

  it("a publish freezes none of it", async () => {
    const c = await buildCandidate(WS, { title: "Site", actor: owner });
    expectClean(JSON.stringify(c.payload));
  });

  it("a snapshot stored before this rule is served without it, its part anchors still on their words", async () => {
    const c = await buildCandidate(WS, { title: "Site", actor: owner });
    const node = (c.payload.nodes as Array<{ id: string; markdown: string; part_anchors?: unknown }>)[0]!;
    node.markdown = BODY;
    node.part_anchors = [{ id: "p1", from: BODY.indexOf("Last words."), to: BODY.indexOf("Last words.") + "Last words.".length }];
    await store(c.payload, c);
    const served = await loadServedSite(WS);
    expectClean(JSON.stringify(served.payload));
    const got = (served.payload.nodes as Array<{ markdown: string; part_anchors: Array<{ from: number; to: number }> }>)[0]!;
    expect(got.markdown.slice(got.part_anchors[0]!.from, got.part_anchors[0]!.to)).toBe("Last words.");
  });

  it("typed text beside the pages (a field value, a block label) loses its comments", () => {
    expect(typedTextForReaders("done <!-- SECRET -->", [], "(private)")).toBe("done ");
  });

  it("the single-note HTML export has none of it", async () => {
    const html = await singleNoteExport(WS, { id, title: "Post", markdown: BODY }, owner);
    expectClean(html);
    expect(html).not.toContain("&#x3C;!-- SECRET");
  });
});
