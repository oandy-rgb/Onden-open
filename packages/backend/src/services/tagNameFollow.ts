// What names a tag in words follows it when the words stop naming it (a merge; a rename): the `{…}` of paragraphs and the
// tag a calculated field counts. The text is the source of a paragraph's tags (blockNodes.ts),
// so a name left behind makes the old tag again on the note's next save.
//
// Each is written as the ordinary write it is (the note save, changeTagSchema), inside the caller's transaction, so it
// chains to the caller's event and a cascade restore of that event takes it back.
//
// Left as written: a note in the Trash, one the actor may not write, and a skill note (its body is an instruction to the
// model, and a save of it would stand for its author confirming the words: harness/noteSkills.ts).

import { fieldList, normalizeText, readFrontmatter, withSkillSettings } from "@onden/markdown";
import { renameBlockTags } from "@onden/markdown/block-tags";
import { sql } from "kysely";
import { db, numberedSql } from "../dbKysely.js";
import type { ActorCtx } from "../types.js";
import { markBodyStampAsTagRewrite } from "../spine/stamps.js";
import { spaceCanWrite, spaceScopeSql } from "../spine/spaceScope.js";
import { noteIdsTaggingBlocks, writtenTagMeanings } from "./blockNodes.js";
import { writtenTagName } from "./lineWordRules.js";
import { readableScopeSql } from "./readPolicy.js";
import { descendantsOf, fullTagPath } from "./tagHierarchy.js";
import { shownMarkdownSql } from "./shownBodySql.js";
import { saveRewrittenNote } from "./noteBodyHook.js";
import { changeTagSchema } from "./tagWrites.js";
import { TAG_NODE_TYPE } from "@onden/markdown/contract";
import { skillHolderTagIds } from "./functionRefs.js";

const FOLLOW_EVENT = { uiContext: "tag.follow", cascadeLabel: "tag.follow.cascade", backupPrefix: "NODE_UPDATED" } as const;

/** The text each of these notes shows, of those the actor may read. */
async function shownBodies(actor: ActorCtx, noteIds: readonly string[]): Promise<Map<string, string>> {
  const params: unknown[] = [];
  const readable = readableScopeSql(actor, "n", params);
  const rows = await db.selectFrom("content_nodes as n")
    .select(["n.id", sql<string>`${sql.raw(shownMarkdownSql("n"))}`.as("markdown")])
    .where("n.id", "in", [...noteIds]).where(numberedSql<boolean>(readable, params)).execute();
  return new Map(rows.map((r) => [r.id, r.markdown]));
}

/** Rewrite a note's body with `rewrite`, when that changes it and `actor` may write the note. */
async function rewriteBody(actor: ActorCtx, workspaceId: string, noteId: string, rewrite: (markdown: string) => string): Promise<void> {
  if (!(await spaceCanWrite(actor, noteId, "live"))) return;
  const shown = (await shownBodies(actor, [noteId])).get(noteId);
  if (shown === undefined) return;
  const markdown = rewrite(shown);
  if (markdown === shown) return;
  await saveRewrittenNote(workspaceId, noteId, { markdown }, { actor, baseMarkdown: shown, keepUpdatedAt: true, event: FOLLOW_EVENT });
  await markBodyStampAsTagRewrite(workspaceId, noteId); // tells the other nodes nobody confirmed these words
}

/** Those of these notes that are skills, or will be when the module is on: the ones carrying a tag that holds the
 *  skills function (harness/noteSkills.ts). */
async function skillNotesAmong(workspaceId: string, noteIds: readonly string[]): Promise<Set<string>> {
  if (!noteIds.length) return new Set();
  const skillTags = await skillHolderTagIds(workspaceId);
  if (!skillTags.length) return new Set();
  return new Set((await db.selectFrom("node_tags").select("node_id").where("node_id", "in", [...noteIds]).where("tag_id", "in", skillTags).execute())
    .map((r) => r.node_id));
}

/** Read, before the change, which written names in paragraphs mean `tagId` or a tag under it, including a name the tag
 *  had before (blockNodes.writtenTagMeanings). The returned function rewrites them to the paths the tags have then;
 *  `becomes` is the tag that takes `tagId`'s paragraphs (a merge's target). A paragraph so rewritten also gets the
 *  present name for every other old name in it: the save looks all its names up again, and an old one would make a new
 *  tag. Both run in the caller's transaction.
 *
 *    const follow = await planParagraphTagRename(actor, ws, sourceId);
 *    …move the sub-tags, trash #source…
 *    await follow(targetId); */
export async function planParagraphTagRename(actor: ActorCtx, workspaceId: string, tagId: string): Promise<(becomes?: string) => Promise<void>> {
  const moving = new Set([tagId, ...(await descendantsOf(workspaceId, tagId))]);
  const tagged = await noteIdsTaggingBlocks(workspaceId, [...moving]);
  const skills = await skillNotesAmong(workspaceId, tagged);
  const noteIds = tagged.filter((id) => !skills.has(id));
  const plans = new Map<string, Map<number, Map<string, string>>>(); // note → where the braces start → written name → its tag
  for (const [noteId, markdown] of noteIds.length ? await shownBodies(actor, noteIds) : []) {
    const braces = new Map<number, Map<string, string>>();
    for (const [at, meanings] of await writtenTagMeanings(workspaceId, noteId, markdown)) {
      if (!meanings.some((m) => moving.has(m.tagId))) continue;
      braces.set(at, new Map(meanings.filter((m) => m.stale || moving.has(m.tagId)).map((m) => [m.name, m.tagId])));
    }
    if (braces.size) plans.set(noteId, braces);
  }
  return async (becomes = tagId) => {
    for (const noteId of noteIds) {
      const braces = plans.get(noteId);
      if (!braces) continue;
      const paths = new Map<string, string>();
      for (const id of new Set([...braces.values()].flatMap((names) => [...names.values()]))) {
        paths.set(id, await fullTagPath(workspaceId, id === tagId ? becomes : id));
      }
      await rewriteBody(actor, workspaceId, noteId, (markdown) => renameBlockTags(markdown, (written, at) => {
        const id = braces.get(at)?.get(writtenTagName(written));
        return id ? paths.get(id)! : null;
      }));
    }
  };
}

type Field = { rollup?: { tag?: string } };

/** A tag that was titled `oldTitle` is now `newTitle` (renamed, or merged into the tag titled so): calculated fields name
 *  a tag by its title alone, so theirs are rewritten. Not while another live tag still has the old title: the name goes on
 *  meaning that one. Runs in the caller's transaction, after the change. */
export async function followTagTitle(actor: ActorCtx, workspaceId: string, oldTitle: string, newTitle: string): Promise<void> {
  const key = (name: string) => normalizeText(name.trim().replace(/^#/, "")).toLowerCase();
  const old = key(oldTitle);
  if (old === key(newTitle)) return;
  const params: unknown[] = [];
  const inScope = spaceScopeSql(actor, "n", params);
  const tags = await db.selectFrom("content_nodes as n")
    .select(["n.id", "n.title", sql<Record<string, unknown> | null>`n.tag_schema`.as("tag_schema")])
    .where("n.workspace_id", "=", workspaceId).where("n.node_type", "=", TAG_NODE_TYPE).where("n.deleted_at", "is", null)
    .where(numberedSql<boolean>(inScope, params))
    .orderBy("n.id").execute();
  if (tags.some((tag) => key(tag.title) === old)) return;

  for (const tag of tags) {
    const fields = (tag.tag_schema?.fields ?? []) as Field[];
    if (!fields.some((f) => f.rollup?.tag && key(f.rollup.tag) === old)) continue;
    const next = fields.map((f) => (f.rollup?.tag && key(f.rollup.tag) === old
      ? { ...f, rollup: { ...f.rollup, tag: `${f.rollup.tag.startsWith("#") ? "#" : ""}${newTitle}` } } : f));
    await changeTagSchema({ actor, workspaceId, tag, patch: { fields: next }, whenNew: "private", uiContext: FOLLOW_EVENT.uiContext });
  }
}
