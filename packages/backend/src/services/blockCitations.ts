// Who points at the paragraphs of a note: the one source of the 「被引用 N 次」 number
// beside a paragraph, of the list it opens and of the delete warning. A link is a part
// link `[[Note/words]]`: `block_link_bindings` says which anchor it means, and it counts
// only while the link is still written in that note's text (the note itself included).
// Never a scan of bodies. A citing note the reader cannot read is neither listed
// nor counted: the cut is in the query (readableScopeSql).

import { bindingKey, scanWikilinks, splitWikilink } from "@onden/markdown";
import { q } from "../db.js";
import { db } from "../dbKysely.js";
import { liveNodeSql } from "../spine/nodeSql.js";
import { listNoteAnchors } from "./blockAnchors/index.js";
import type { ActorCtx } from "../types.js";
import { readableScopeSql } from "./readPolicy.js";
import type { BlockCitationRow } from "@onden/contract";
import { SHOWN_MARKDOWN_OF_S } from "./shownBodySql.js"; // the text a note shows (services/shownBody.ts)

/** More linking notes than this are not all read: the count is then a lower bound. A binding whose link was
 *  since deleted still takes a place, so the bound is generous. */
const SOURCES_MAX = 2000;

/** The citations of note `noteId`'s paragraphs the reader can see. `[]` when the
 *  note is missing or unreadable (the same answer as when nothing cites it). */
export async function listBlockCitations(actor: ActorCtx, workspaceId: string, noteId: string): Promise<BlockCitationRow[]> {
  const params: unknown[] = [workspaceId, noteId];
  const targetScope = readableScopeSql(actor, "t", params);
  const target = (await q<{ id: string }>(
    `SELECT t.id::text FROM content_nodes t WHERE t.workspace_id = $1 AND t.id = $2 AND t.node_type = 'content' AND ${targetScope}`, params,
  )).rows[0];
  if (!target) return [];

  // The part links that name an anchor of this note, by the note they are written in (anchor id by link text).
  const anchorIds = (await listNoteAnchors(workspaceId, noteId)).map((a) => a.anchorId);
  const bound = new Map<string, Map<string, string>>();
  if (anchorIds.length > 0) {
    for (const b of await db.selectFrom("block_link_bindings").select(["note_id", "link_text", "anchor_id"])
      .where("workspace_id", "=", workspaceId).where("anchor_id", "in", anchorIds).execute()) {
      let keys = bound.get(b.note_id);
      if (!keys) bound.set(b.note_id, keys = new Map());
      keys.set(b.link_text, b.anchor_id);
    }
  }

  if (bound.size === 0) return [];

  const sourceParams: unknown[] = [workspaceId, [...bound.keys()]];
  const sourceScope = readableScopeSql(actor, "s", sourceParams);
  const sources = (await q<{ id: string; title: string; markdown: string }>(
    `SELECT s.id::text, s.title, ${SHOWN_MARKDOWN_OF_S} AS markdown
       FROM content_nodes s
      WHERE s.workspace_id = $1 AND s.node_type = 'content' AND ${liveNodeSql("s")} AND ${sourceScope}
        AND s.id = ANY($2::uuid[])
      ORDER BY s.id LIMIT ${SOURCES_MAX}`, sourceParams,
  )).rows;

  const rows: BlockCitationRow[] = [];
  for (const source of sources) {
    // The paragraph each link means, by where the link starts: one link is counted once however it is read.
    const written = scanWikilinks(source.markdown);
    const links = new Map<number, string>();
    const keys = bound.get(source.id)!;
    for (const m of written) {
      const anchorId = keys.get(bindingKey(splitWikilink(m.body).target));
      if (anchorId) links.set(m.start, anchorId);
    }
    const byBlock = new Map<string, BlockCitationRow>();
    for (const m of written) {
      const block_ref = links.get(m.start);
      if (!block_ref) continue;
      const row = byBlock.get(block_ref);
      if (row) row.uses++;
      else byBlock.set(block_ref, { block_ref, source_id: source.id, source_title: source.title, uses: 1, link: source.markdown.slice(m.start, m.end) });
    }
    rows.push(...byBlock.values());
  }
  return rows;
}
