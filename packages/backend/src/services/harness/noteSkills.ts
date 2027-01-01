// Skill notes as skills (docs/architecture/skills-and-presentation.md): a note
// that carries the `skills` module's inside tag (the person's 「當成技能」 switch;
// a tag extending it also counts), or a block of it says `{{skill}}` — this is the
// one answer to 「是不是技能」. Title = name, body = instructions (without the word),
// frontmatter `description` / `output` / `applies_to` / `ai` say what it is for,
// where its result goes, which tags' notes offer it and whether the AI may pick
// it by itself.
//
// A skill's body becomes the model's instructions, so the catalogue admits
// only notes that
//   • the actor wrote themselves (a skill is never someone else's words
//     steering your model — shared notes stay data); for an agent token
//     (MCP) "themselves" is the person who issued it — a token with no
//     recorded issuer has no note skills. "Wrote" is twofold: they created the
//     note AND made its last body change (the latest save: history bodyEventSql). A
//     collaborator who rewrites the body takes the skill out of the
//     catalogue until its author saves it again; it is listed as ignored,
//   • the actor can read (read policy, readableScopeSql),
//   • sit in a space whose external AI switch is on (its text is sent out).
// Every lookup applies all three; knowing an id is never enough.

import { sql } from "kysely";
import { q } from "../../db.js";
import { db, numberedSql } from "../../dbKysely.js";
// read when the query runs, not at load: tests that stand in for stamps.ts load this module
import { BODY_HELD_WITH_A_TAG_REWRITE_OF_N_SQL } from "../../spine/stamps.js";
import { readableScopeSql } from "../readPolicy.js";
import { bodyEventSql } from "../history/index.js";
import { filterToAiReachable } from "../../spine/spaceScope.js";
import { skillHolderTagIds } from "../functionRefs.js";
import { workspaceHasModule } from "../workspaceModules.js";
import { fieldList, fieldValue, readFrontmatter, isUuid, type SkillAiMode } from "@onden/markdown";
import { functionBlocks, withoutBlockFunction } from "@onden/markdown/function-blocks";
import { functionOpeningPattern } from "../functionMarkSql.js";
import { canSeeTag } from "../readPolicy.js";
import type { ActorCtx } from "../../types.js";
import { liveNodeSql, liveTagNodeSql } from "../../spine/nodeSql.js";
import { SHOWN_MARKDOWN_OF_N } from "../shownBodySql.js"; // the text a note shows (services/shownBody.ts)

/** Where a skill's result is meant to go (the frontend offers it first). */
export type SkillOutput = "note" | "insert" | "slide";

export type NoteSkill = {
  id: string;
  name: string;
  description: string;
  output: SkillOutput;
  /** The note body without its frontmatter. */
  instructions: string;
  /** Tags this skill is for (frontmatter `applies_to`): their notes offer it
   *  directly. Names the actor can't see, or that name no tag, are dropped. */
  appliesTo: string[];
  /** Frontmatter `ai`: `auto` (also when the key is missing) lets the AI pick
   *  the skill itself; `manual` only when the person names it. */
  ai: SkillAiMode;
};

/** Whether note `n` carries one of the skill tags ($2). */
const TAGGED_SQL = `EXISTS (SELECT 1 FROM node_tags nt WHERE nt.node_id = n.id AND nt.tag_id = ANY($2::uuid[]))`;

/** 「是不是技能」: the note carries a skill tag, or a block of it says `{{skill}}`. */
const isSkillNote = (tagged: boolean, markdown: string) => tagged || functionBlocks(markdown, "skill").length > 0;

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

export const isNoteSkillRef = (ref: string) => isUuid(ref);

export type SkillRow = { id: string; title: string; markdown: string; description: string | null; output: string | null };

/** Whose own notes count: the person, or for a token its issuer. */
export function skillOwnerId(actor: ActorCtx): string | null {
  return actor.tokenScope ? actor.tokenScope.issuedBy ?? null : actor.id;
}

type LoadedSkills = { skills: NoteSkill[]; ignored: IgnoredNoteSkill[] };

/** A skill note the actor created whose body someone else changed last. */
export type IgnoredNoteSkill = { id: string; name: string };

/** Whether the body save `e` only rewrote a tag's name, or undid such a rewrite: nobody wrote or confirmed the words by
 *  it. Said by the event: the rewrite's own `ui_context` (services/tagNameFollow.ts), or `tx_meta.tag_rewrite` (its undo,
 *  services/eventRestore/restore.ts; either as received from another node). An undo forced over later edits puts words
 *  back, so it counts as any save. */
const TAG_REWRITE_SAVE_SQL = `(NOT COALESCE((e.tx_meta->>'overwrote_later_edits')::boolean, false)
    AND (COALESCE(e.tx_meta->>'ui_context', '') = 'tag.follow' OR COALESCE(e.tx_meta, '{}'::jsonb) ? 'tag_rewrite'))`;

/** The body saves of note `n`, as `words` reads them. */
const SAVE_OF_N_SQL = `SELECT e.id, e.actor_id, e.base_hash, COALESCE(e.body_hash, e.payload->>'body_hash') AS hash, ${TAG_REWRITE_SAVE_SQL} AS rewrite
    FROM domain_events e WHERE e.workspace_id = n.workspace_id AND e.target_id = n.id::text AND ${bodyEventSql("e")}`;

/** Whether the author ($3) saved the words note `n` holds (NULL: no save says, the note was never saved here). From the last
 *  save, a tag rewrite is followed back to the save of the text it was made from; when this node does not hold that one
 *  (the note came in a snapshot or for the first time, or the base is a merge of two writes) nobody is known to have saved
 *  them, and the answer is no. So is it while two writes of the body stand side by side and one is a rewrite: the text
 *  shown holds both. */
const SAVED_BY_AUTHOR_SQL = `(WITH RECURSIVE words(id, actor_id, base_hash, rewrite) AS (
        (SELECT last.id, last.actor_id, last.base_hash, last.rewrite FROM (${SAVE_OF_N_SQL}) last ORDER BY last.id DESC LIMIT 1)
        UNION ALL
        SELECT made.id, made.actor_id, made.base_hash, made.rewrite FROM words w CROSS JOIN LATERAL (
          SELECT before.* FROM (${SAVE_OF_N_SQL}) before WHERE before.id < w.id AND before.hash = w.base_hash ORDER BY before.id DESC LIMIT 1
        ) made WHERE w.rewrite
      )
      SELECT COALESCE(bool_or(actor_id = $3) FILTER (WHERE NOT rewrite), false) FROM words HAVING count(*) > 0)`;

async function loadSkills(actor: ActorCtx | null, workspaceId: string, onlyId?: string): Promise<LoadedSkills> {
  const author = actor && skillOwnerId(actor);
  if (!actor || !author) return { skills: [], ignored: [] };
  // None while the module is not imported, by tag or by word.
  if (!(await workspaceHasModule(workspaceId, "skills"))) return { skills: [], ignored: [] };
  const tags = await skillHolderTagIds(workspaceId);
  const params: unknown[] = [workspaceId, tags, author, functionOpeningPattern("skill")];
  const readable = readableScopeSql(actor, "n", params);
  let only = "";
  if (onlyId) { params.push(onlyId); only = ` AND n.id = $${params.length}::uuid`; }
  const rows = (await q<SkillRow & { body_by_author: boolean; tagged: boolean }>(
    `SELECT n.id::text, n.title, ${SHOWN_MARKDOWN_OF_N} AS markdown,
            COALESCE((CASE WHEN ${BODY_HELD_WITH_A_TAG_REWRITE_OF_N_SQL} THEN false ELSE ${SAVED_BY_AUTHOR_SQL} END), true) AS body_by_author,
            (SELECT a.value FROM node_attributes a WHERE a.node_id = n.id AND a.key = 'description') AS description,
            (SELECT a.value FROM node_attributes a WHERE a.node_id = n.id AND a.key = 'output') AS output,
            ${TAGGED_SQL} AS tagged
       FROM content_nodes n
      WHERE n.workspace_id = $1 AND ${liveNodeSql("n")} AND n.node_type = 'content'
        AND (${TAGGED_SQL} OR ${SHOWN_MARKDOWN_OF_N} ~* $4)
        AND EXISTS (SELECT 1 FROM domain_events e WHERE e.workspace_id = n.workspace_id
                      AND e.event_type = 'NODE_CREATED' AND e.target_id = n.id::text AND e.actor_id = $3)
        AND ${readable}${only}
      ORDER BY n.title, n.id
      LIMIT 100`,
    params,
  )).rows;
  const allowed = await filterToAiReachable(actor, workspaceId, new Set(rows.map((r) => r.id)));
  const shown = rows.filter((r) => allowed.has(r.id) && isSkillNote(r.tagged, r.markdown))
    .map((r) => ({ ...r, markdown: withoutBlockFunction(r.markdown, "skill") }));
  const ignored = shown.filter((r) => !r.body_by_author).map((r) => ({ id: r.id, name: r.title }));
  const skills = shown.filter((r) => r.body_by_author).map(toSkill);
  const tagIds = await tagIdsByName(actor, workspaceId, skills.flatMap((s) => s.appliesToNames));
  return {
    ignored,
    skills: skills.map(({ appliesToNames, ...skill }) => ({
      ...skill,
      appliesTo: [...new Set(appliesToNames.flatMap((name) => tagIds.get(name.toLowerCase()) ?? []))],
    })),
  };
}

/** Visible tags by lower-cased title (a name may match several tags in
 *  different places; each counts). */
async function tagIdsByName(actor: ActorCtx, workspaceId: string, names: string[]): Promise<Map<string, string[]>> {
  const wanted = [...new Set(names.map((n) => n.toLowerCase()))];
  const out = new Map<string, string[]>();
  if (!wanted.length) return out;
  const rows = (await q<{ id: string; title: string }>(
    `SELECT id::text, title FROM content_nodes
      WHERE workspace_id = $1 AND ${liveTagNodeSql()} AND lower(title) = ANY($2::text[])`,
    [workspaceId, wanted],
  )).rows;
  for (const row of rows) {
    if (!(await canSeeTag(actor, row.id))) continue;
    const key = row.title.toLowerCase();
    out.set(key, [...(out.get(key) ?? []), row.id]);
  }
  return out;
}

/** A skill from its note row: frontmatter first, then the property of the same name. */
export function toSkill(row: SkillRow): Omit<NoteSkill, "appliesTo"> & { appliesToNames: string[] } {
  const front = readFrontmatter(row.markdown);
  const description = (front && fieldValue(front.entries, "description")) || row.description || "";
  const rawOutput = (front && fieldValue(front.entries, "output")) || row.output || "note";
  const output: SkillOutput = rawOutput === "insert" || rawOutput === "slide" ? rawOutput : "note";
  // `applies_to: 論文` or a list; a leading # is allowed.
  const appliesToNames = (front ? fieldList(front.entries, "applies_to") : [])
    .map((name) => name.trim().replace(/^#/, "")).filter(Boolean);
  const ai: SkillAiMode = front && fieldValue(front.entries, "ai") === "manual" ? "manual" : "auto";
  return { id: row.id, name: row.title, description, output, ai, instructions: (front ? front.body : row.markdown).trim(), appliesToNames };
}

/** The actor's skills, by title. */
export async function listNoteSkills(actor: ActorCtx | null, workspaceId: string): Promise<NoteSkill[]> {
  return (await loadSkills(actor, workspaceId)).skills;
}

/** The actor's skill notes that are not offered because someone else changed
 *  the body last (the catalogue says so in a plain sentence). */
export async function listIgnoredNoteSkills(actor: ActorCtx | null, workspaceId: string): Promise<IgnoredNoteSkill[]> {
  return (await loadSkills(actor, workspaceId)).ignored;
}

/** One skill by note id, or null when it isn't one of the actor's skills. */
export async function loadNoteSkill(actor: ActorCtx | null, workspaceId: string, id: string): Promise<NoteSkill | null> {
  if (!isNoteSkillRef(id)) return null;
  return (await loadSkills(actor, workspaceId, id)).skills[0] ?? null;
}
