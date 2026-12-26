// What a node holds of what people wrote, in the words a run gave it: two runs of one seed (seedReplay.integration.test.ts), or a run and the replay of its
// trace (stampedTraceReplay.integration.test.ts), are compared by it.
import { q } from "../../db.js";
import { onNode } from "./distSim/realNode.js";
import type { Peer } from "./stampedBundleWorld.js";

/** What a peer holds of what people wrote, each row named by titles, names and keys (the ids differ between two runs; the names do not). */
export async function namedState(p: Peer): Promise<Record<string, string[]>> {
  return onNode(p.node, async () => {
    const rows = async (sql: string) => (await q<{ r: string }>(sql, [p.ws])).rows.map((x) => x.r).sort();
    return {
      notes: await rows(`SELECT n.title || ' under ' || COALESCE(par.title, '-') || CASE WHEN n.deleted_at IS NULL THEN '' ELSE ' (trash)' END || ': ' || COALESCE(n.markdown, '') AS r
                           FROM content_nodes n LEFT JOIN content_nodes par ON par.id = n.parent_id WHERE n.workspace_id = $1 AND n.node_type = 'content' AND n.source_type = 'manual'`),
      tags: await rows(`SELECT n.title || ' # ' || t.title AS r FROM node_tags nt JOIN content_nodes n ON n.id = nt.node_id JOIN content_nodes t ON t.id = nt.tag_id WHERE n.workspace_id = $1`),
      attributes: await rows(`SELECT n.title || ' . ' || a.key || ' = ' || a.value::text AS r FROM node_attributes a JOIN content_nodes n ON n.id = a.node_id WHERE a.workspace_id = $1`),
      pointers: await rows(`SELECT COALESCE(p.display_prefix, '') || ': ' || t.title || ' under ' || COALESCE(par.title, '-') AS r
                              FROM note_pointers p JOIN content_nodes t ON t.id = p.target_id LEFT JOIN content_nodes par ON par.id = p.parent_id WHERE p.workspace_id = $1`),
      feeds: await rows(`SELECT title AS r FROM rss_subscriptions WHERE workspace_id = $1`),
      mutes: await rows(`SELECT keyword AS r FROM rss_mutes WHERE workspace_id = $1`),
      calendars: await rows(`SELECT name || ' ' || enabled::text AS r FROM external_calendars WHERE workspace_id = $1`),
      // the tables batch 5 carries (migrations 236, 237), each named by what the run gave it
      prefs: await rows(`SELECT p.key || ' = ' || p.value::text AS r FROM actor_prefs p WHERE p.workspace_id = $1`),
      reviews: await rows(`SELECT n.title || ': ' || r.state AS r FROM review_states r JOIN content_nodes n ON n.id = r.node_id WHERE r.workspace_id = $1`),
      focus: await rows(`SELECT COALESCE(f.note, '') || ' on ' || COALESCE(t.title, '-') || CASE WHEN f.ended_at IS NULL THEN ' (running)' ELSE '' END AS r
                           FROM focus_sessions f LEFT JOIN content_nodes t ON t.id = f.task_id WHERE f.workspace_id = $1`),
      suggestions: await rows(`SELECT s.proposal_hash || '/' || i.seq || ' on ' || n.title || ': ' || i.status AS r FROM ai_edit_suggestion_items i JOIN ai_edit_suggestions s ON s.id = i.suggestion_id
                                 JOIN content_nodes n ON n.id = s.node_id WHERE s.workspace_id = $1`),
      bindings: await rows(`SELECT n.title || ' "' || b.link_text || '" -> ' || b.anchor_id AS r FROM block_link_bindings b JOIN content_nodes n ON n.id = b.note_id WHERE b.workspace_id = $1`),
      operators: await rows(`SELECT a.name || ' ' || a.write_mode || ' as ' || COALESCE(string_agg(m.permission, ',' ORDER BY m.permission), '-') AS r FROM actors a
                               LEFT JOIN space_members m ON m.actor_id = a.id WHERE a.workspace_id = $1 AND a.type = 'agent' GROUP BY a.id, a.name, a.write_mode`),
    };
  });
}
