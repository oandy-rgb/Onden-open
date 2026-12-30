// The built-in tags every database starts with (migrations 012/015/020), as the browser app shows them: a person who never
// asked for them does not see the empty English ones. Decided here only, apart from whether there are sample notes, so a
// first open with none (waiting for another device's notes, or a temporary session) has the same tag list.
//
//   await hidePackagedSeedTags();                               // prepareSnapshot.ts: what every new copy starts from
//   const n = await hideUnusedSeedTags(fetchLocal, origin);     // worker.ts, every start: copies made before
//   const back = await hideRetiredSeedTags(fetchLocal, origin); // worker.ts, once per older copy
//
// A hidden tag is out of the lists and the graph but is not a deleted note, so 「最近刪除」 never shows something the person
// did not delete; a template or a starter pack that uses the tag still finds it.

import { sql } from "kysely";
import { withTransaction } from "../db.js";
import { db } from "../dbKysely.js";
import { liveNodeSql, tagNodeSql } from "../spine/nodeSql.js";
import { readAppState, writeAppState } from "./appState.js";
import { requestLocal, type Fetch } from "./localRequest.js";

/** #admin-only can never be applied here (the trial has no administrator); the others are empty English tags that only
 *  confuse in a Chinese-first first open. */
export const UNUSED_SEED_TAG_NAMES = ["admin-only", "archive", "book", "meeting", "person", "project"] as const;

const isUnusedSeedTag = (name: string) => (UNUSED_SEED_TAG_NAMES as readonly string[]).includes(name);

/** Whether the row `n` is one of those built-in tags: it carries one of the names AND a migration made it. A name alone is
 *  not enough, the person may give any tag of theirs the same one. A migration runs in one transaction with its row of
 *  schema_migrations, so what it inserted has `created_at` equal to that `applied_at` (both `now()`), and migration 037 kept
 *  it when tags became nodes; nothing made afterwards can share it. The write stamp would not do: only a newer packaged
 *  database stamps these rows genesis, an older copy holds them under its own node id (nodeIdentity.ts). A creation event
 *  would not do either: not every way of making a tag records one. A row this cannot vouch for stays listed. */
const builtInTagSql = (n: string) => sql`(${sql.raw(tagNodeSql(n))} AND ${sql.ref(`${n}.title`)} = ANY(${[...UNUSED_SEED_TAG_NAMES]}::text[])
  AND EXISTS (SELECT 1 FROM schema_migrations m WHERE m.applied_at = ${sql.ref(`${n}.created_at`)}))`;

/** For the packaged database only, before its rows are stamped as genesis (nodeIdentity.ts): the tags are hidden in what a
 *  new copy starts from, so nothing is written at a first open. A write there would count as the person's and a database
 *  waiting for another device's notes would refuse them (spine/stampedImport.ts decideJoin). */
export async function hidePackagedSeedTags(): Promise<void> {
  await withTransaction(async () => {
    await sql`UPDATE content_nodes AS n SET hidden = true WHERE ${builtInTagSql("n")}`.execute(db);
  });
}

/** The built-in tags still listed that nobody used or changed: on no note (the trash included), nothing filed under them,
 *  and not written since they were made (renaming one, or giving it a view or a function, writes it). */
async function unusedSeedTags(): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`SELECT n.id::text AS id FROM content_nodes n
     WHERE ${builtInTagSql("n")} AND ${sql.raw(liveNodeSql("n"))} AND NOT n.hidden AND n.updated_at = n.created_at
       AND NOT EXISTS (SELECT 1 FROM node_tags t WHERE t.tag_id = n.id)
       AND NOT EXISTS (SELECT 1 FROM content_nodes c WHERE c.parent_id = n.id)`.execute(db);
  return rows.map((r) => r.id);
}

/** Catch up a copy made before the packaged database hid them; answers how many were hidden, so the caller knows there is
 *  something to save. These are writes, so none while the database waits for another device's notes (the head of
 *  services/stampedJoin.ts), and none in one that was joined: its tags are as the other device shows them. */
export async function hideUnusedSeedTags(fetchLocal: Fetch, origin: string): Promise<number> {
  const ids = await unusedSeedTags();
  if (ids.length === 0) return 0;
  const join = await requestLocal<{ ready: boolean; waiting?: boolean; code?: string }>(fetchLocal, origin, "GET", "/api/snapshot/readiness");
  if (join.ready ? join.waiting : join.code !== "join_not_empty") return 0;
  for (const id of ids) await requestLocal(fetchLocal, origin, "PATCH", `/api/nodes/${id}`, { hidden: true });
  return ids.length;
}

const SEED_TAGS_HIDDEN_KEY = "seed-tags-hidden";

/** Which of `ids` are deleted built-in tags (「最近刪除」 lists every kind of note and does not say which). */
export async function deletedSeedTagsAmong(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await sql<{ id: string }>`SELECT n.id::text AS id FROM content_nodes n
    WHERE ${builtInTagSql("n")} AND n.deleted_at IS NOT NULL AND n.id = ANY(${ids}::uuid[])`.execute(db);
  return new Set(rows.map((r) => r.id));
}

/** Copies opened before the seed tags were hidden instead of deleted have them in 「最近刪除」. Once per copy: bring each such
 *  tag back from the trash and hide it, so the trash holds only what the person deleted. Only the built-in ones: a note or a
 *  tag of the person's own titled 「book」 or 「meeting」 stays in the trash. A built-in tag they deleted on purpose is brought
 *  back hidden too (hidden = out of every list, nothing lost), which is the harmless side of not being able to tell the two
 *  deletions apart. When one fails the copy is not marked done, so the next open tries again. */
export async function hideRetiredSeedTags(fetchLocal: Fetch, origin: string, tagsAmong = deletedSeedTagsAmong): Promise<number> {
  if ((await readAppState<boolean>(SEED_TAGS_HIDDEN_KEY)) === true) return 0;
  const page = await requestLocal<{ notes?: Array<{ id: string; title: string }> }>(fetchLocal, origin, "GET", "/api/history/deleted?days=365");
  const named = (page.notes ?? []).filter((note) => isUnusedSeedTag(note.title));
  const tags = await tagsAmong(named.map((note) => note.id));
  let changed = 0;
  let failed = false;
  for (const note of named) {
    if (!tags.has(note.id)) continue;
    try {
      await requestLocal(fetchLocal, origin, "POST", `/api/nodes/${note.id}/undelete`);
      await requestLocal(fetchLocal, origin, "PATCH", `/api/nodes/${note.id}`, { hidden: true });
      changed++;
    } catch {
      failed = true;
    }
  }
  if (!failed) await writeAppState(SEED_TAGS_HIDDEN_KEY, true);
  return changed;
}
