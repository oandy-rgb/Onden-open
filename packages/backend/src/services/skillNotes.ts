// Whether a note is a skill: the one answer, asked both by the skills of the AI (services/harness/noteSkills.ts) and by what rewrites note bodies
// (services/tagNameFollow.ts). It stands outside harness/ because harness reads the history, and the history writes notes.
//
//   await skillNotesAmong(actor, workspaceId, ids)   // Set of those `actor` reads that are skills
//
// A note is a skill when it carries a skill tag (the `skills` module's inside tag, or one extending it), or a block of it says `{{skill}}`.
import { functionBlocks } from "@onden/markdown/function-blocks";
import { sql } from "kysely";
import { db, numberedSql } from "../dbKysely.js";
import type { ActorCtx } from "../types.js";
import { skillHolderTagIds } from "./functionRefs.js";
import { readableScopeSql } from "./readPolicy.js";
import { SHOWN_MARKDOWN_OF_N } from "./shownBodySql.js";

/** The rule itself, on a note as read: does it carry a skill tag, and the text it shows. */
export const isSkillNote = (tagged: boolean, markdown: string) => tagged || functionBlocks(markdown, "skill").length > 0;

/** Those of these notes `actor` reads that are skills, or will be when the module is on. Whose they are is not asked. */
export async function skillNotesAmong(actor: ActorCtx, workspaceId: string, noteIds: readonly string[]): Promise<Set<string>> {
  if (!noteIds.length) return new Set();
  const tags = await skillHolderTagIds(workspaceId);
  const params: unknown[] = [];
  const readable = readableScopeSql(actor, "n", params);
  const rows = await db.selectFrom("content_nodes as n")
    .select(["n.id", sql<string>`${sql.raw(SHOWN_MARKDOWN_OF_N)}`.as("markdown"),
      sql<boolean>`EXISTS (SELECT 1 FROM node_tags nt WHERE nt.node_id = n.id AND nt.tag_id = ANY(${tags}::uuid[]))`.as("tagged")])
    .where("n.workspace_id", "=", workspaceId).where("n.id", "in", [...noteIds]).where(numberedSql<boolean>(readable, params)).execute();
  return new Set(rows.filter((r) => isSkillNote(r.tagged, r.markdown)).map((r) => r.id));
}
