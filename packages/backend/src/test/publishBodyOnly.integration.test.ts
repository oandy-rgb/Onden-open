// What the site gets of a note is its body: of the property block at its top only the two keys the site itself
// reads (`description`, `cover`) travel (@onden/markdown readerMarkdown.ts). Holds for a new publish and for a
// snapshot stored before this rule, on every way out.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { sha256Hex } from "../utils.js";
import type { ActorCtx } from "../types.js";
import { buildCandidate } from "../modules/website/publishing/snapshot.js";
import { loadServedSite, singleNoteExport } from "../modules/website/publishing/servedSite.js";
import { buildPublishPreview } from "../modules/website/publishing/preview.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { publishDefaultSpace } from "./helpers/spaceFixtures.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

let WS = "";
let stamp = "";
let owner: ActorCtx;
type SiteNode = { id: string; markdown: string; part_anchors?: Array<{ id: string; from: number; to: number }> };
const nodesOf = (payload: Record<string, unknown>) => payload.nodes as SiteNode[];

const MARK = "zzfieldmarkerzz";
const BODY = "Intro paragraph.\n\nThe named paragraph.\n";
const RAW = `---\nowner-note: ${MARK}\ndescription: Shown summary\ncover: "![](https://example.com/c.png)"\nbanner: https://example.com/${MARK}.png\nlist:\n  - ${MARK}\n---\n\n${BODY}`;

async function note(title: string, markdown: string): Promise<string> {
  return (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
     VALUES ($1,'manual','content',$2,$3,$4) RETURNING id`,
    [WS, title, `${title.toLowerCase()}-${stamp}`, markdown],
  )).rows[0]!.id;
}

describe.skipIf(!isTestDatabase())("the published site carries the body only (DB)", () => {
  let home = "", second = "", third = "", fourth = "";

  async function store(payload: Record<string, unknown>, homeId: string | null) {
    return (await q<{ id: string }>(
      `INSERT INTO publish_snapshots (workspace_id, title, home_node_id, event_cursor, payload, artifact_ref)
       VALUES ($1,'Site',$2,0,$3,'/site/') RETURNING id`, [WS, homeId, payload])).rows[0]!.id;
  }
  /** A stored snapshot as it was made before the rule: the note's text whole, its anchors measured in it. */
  async function oldPayload() {
    const c = await buildCandidate(WS, { title: "Site", actor: owner });
    const from = RAW.indexOf("The named paragraph.");
    Object.assign(nodesOf(c.payload).find((n) => n.id === home)!, {
      markdown: RAW, part_anchors: [{ id: "p1", from, to: from + "The named paragraph.".length }],
    });
    return c;
  }

  beforeEach(async () => {
    stamp = randomUUID().slice(0, 8);
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Body only', $1) RETURNING id::text`, [`body-${stamp}`])).rows[0]!.id;
    await publishDefaultSpace(WS);
    owner = await persistActor(WS, { id: "", name: `Owner ${stamp}`, role: "admin", type: "human" });
    home = await note("Home", RAW);
    second = await note("Second", `---\nowner-note: ${MARK}\n---\n---\nkept: as text\n---\n\nAfter.\n`);
    third = await note("Third", `---\nstatus: draft\n<!--\ndescription: ${MARK}\n-->\ncover: https://example.com/${MARK}.png\n---\n\nThird body.\n`);
    fourth = await note("Fourth", `---\ndescription: Shown <!-- ${MARK}\nmore: ${MARK} -->\n---\n\nFourth body.\n`);
    const from = RAW.indexOf("The named paragraph.");
    await seedQ(
      `INSERT INTO block_anchors (workspace_id, anchor_id, note_id, from_utf16, to_utf16, at_body_hash, quote) VALUES ($1,'p1',$2,$3,$4,$5,$6)`,
      [WS, home, from, from + "The named paragraph.".length, sha256Hex(RAW), "The named paragraph."]);
    await seedQ(`UPDATE content_nodes SET markdown = markdown || $2 WHERE id = $1`, [second, `\n[[Home#^p1]]\n`]);
  });

  it("a new snapshot holds no other field, and keeps the two the site reads", async () => {
    const c = await buildCandidate(WS, { title: "Site", actor: owner });
    expect(JSON.stringify(c.payload)).not.toContain(MARK);
    const node = nodesOf(c.payload).find((n) => n.id === home)!;
    expect(node.markdown).toContain("description: Shown summary");
    expect(node.markdown).toContain("https://example.com/c.png");
    // A second fenced block under the first is page text: it stays, through a serve too.
    await store(c.payload, c.homeNodeId);
    const served = nodesOf((await loadServedSite(WS)).payload).find((n) => n.id === second)!;
    expect(served.markdown).toContain("kept: as text");
    expect(served.markdown).toContain("After.");
  });

  it("an older snapshot is served without them, its anchors still on their words, on the current and an earlier edition", async () => {
    const c = await oldPayload();
    const first = await store(c.payload, c.homeNodeId);
    for (const n of nodesOf(c.payload)) (n as { release_ids?: string[] }).release_ids = [first];
    await store(c.payload, c.homeNodeId);
    for (const site of [await loadServedSite(WS), await loadServedSite(WS, first)]) {
      expect(JSON.stringify(site)).not.toContain(MARK);
      const node = nodesOf(site.payload).find((n) => n.id === home)!;
      expect(node.markdown).toContain("description: Shown summary");
      const [anchor] = node.part_anchors!;
      expect(node.markdown.slice(anchor!.from, anchor!.to)).toBe("The named paragraph.");
    }
  });

  it("the single-note page holds none either", async () => {
    const html = await singleNoteExport(WS, { id: home, title: "Home", markdown: RAW }, owner);
    expect(html).toContain("The named paragraph.");
    expect(html).not.toContain(MARK);
  });

  it("other layouts of the block carry the body only, on publish, serve and the single-note page", async () => {
    const c = await buildCandidate(WS, { title: "Site", actor: owner });
    await store(c.payload, c.homeNodeId);
    const served = (await loadServedSite(WS)).payload;
    for (const [id, body] of [[third, "Third body."], [fourth, "Fourth body."]] as const) {
      for (const payload of [c.payload, served]) {
        const node = nodesOf(payload).find((n) => n.id === id)!;
        expect(node.markdown).toContain(body);
        expect(node.markdown).not.toContain(MARK);
      }
      const markdown = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
      const html = await singleNoteExport(WS, { id, title: "N", markdown }, owner);
      expect(html).toContain(body);
      expect(html).not.toContain(MARK);
    }
    expect(JSON.stringify(served)).not.toContain(MARK);
  });

  it("the preview does not call a note changed only because the old snapshot held the block", async () => {
    const c = await oldPayload();
    await store(c.payload, c.homeNodeId);
    const preview = await buildPublishPreview(WS, { title: "Site", actor: owner });
    expect(preview.diff.changed).toEqual([]);
  });
});
