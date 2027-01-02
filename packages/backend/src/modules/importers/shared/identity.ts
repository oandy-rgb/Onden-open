import { sha256Hex } from "../../../utils.js";
import { freeFormType } from "@onden/markdown";
import { q } from "../../../db.js";
import { db } from "../../../dbKysely.js";
import { sql } from "kysely";
import { IMPORT_BOM_KEY } from "../../../services/systemAttributes.js";

const KEPT_OFF_STAMP_KEY = "_import_kept_off";
const LINKS_STAMP_KEY = "_import_links_file";
const LINKS_AWAITED_KEY = "_import_links_waiting";

import { readableScopeSql } from "../../../services/readPolicy.js";
import { isPersonAuthored } from "../../../spine/attributeSource.js";
import type { ActorCtx } from "../../../types.js";
import type { ImportSource } from "@onden/contract";
import { liveNodeSql } from "../../../spine/nodeSql.js";
import { followSystemRewrites } from "../../../services/blockPass.js";

export type ImportedNode = {
  id: string; title: string; markdown: string; slug: string;
  parent_id: string | null; deleted_at: string | null; baseline: string | null;
};

// Source identity is what the import wrote on the note, not an editable title or a copied value: the `_import_*` values of source `import`, which only
// the importer writes (stamp below; a person's frontmatter or a restored copy writes another source, so it never adopts a note). Source `import` is
// stamped and travels with the note (migration 251), so a re-import on any node that holds the notes finds them; nothing here reads this node's
// events. "legacy" is an explicit compatibility namespace (the imports before sources had ids); it never adopts nodes from a named source.
// Callers keep their authority/event lock.
const IMPORT_SOURCE = "import";
const ofSource = (alias: string, key: string) => `${alias}.node_id=n.id AND ${alias}.key='${key}' AND ${alias}.source='${IMPORT_SOURCE}'`;

export function importSourceMeta(source: ImportSource) {
  return { import_source_id: source.id, import_source_name: source.name };
}

export async function findImportedNotes(workspaceId: string, source: ImportSource, path: string) {
  return (await q<ImportedNode>(`SELECT n.id,n.title,n.markdown,n.slug,n.parent_id,n.deleted_at,
    (SELECT b.value FROM node_attributes b WHERE ${ofSource("b", "_import_baseline")}) AS baseline
    FROM content_nodes n JOIN node_attributes p ON ${ofSource("p", "_import_path")}
      JOIN node_attributes s ON ${ofSource("s", "_import_source_id")}
    WHERE n.workspace_id=$1 AND p.value=$2 AND s.value=$3 LIMIT 2`, [workspaceId,path,source.id])).rows;
}

export async function findImportedFolders(workspaceId: string, source: ImportSource, path: string, name: string, parentId: string | null) {
  return (await q<Pick<ImportedNode,"id" | "parent_id" | "deleted_at">>(`SELECT n.id,n.parent_id,n.deleted_at
    FROM content_nodes n JOIN node_attributes s ON ${ofSource("s", "_import_source_id")}
      LEFT JOIN node_attributes p ON ${ofSource("p", "_import_folder_path")}
    WHERE n.workspace_id=$1 AND s.value=$3
      AND (p.value=$2 OR ($3='legacy' AND p.node_id IS NULL AND n.title=$4 AND n.parent_id IS NOT DISTINCT FROM $5::uuid)) LIMIT 2`,
    [workspaceId,path,source.id,name,parentId])).rows;
}

/** Lists only source labels backed by currently readable live imported nodes.
 * Names are display labels: even two identically named sources have separate IDs. */
export async function listImportSources(actor: ActorCtx, workspaceId: string): Promise<ImportSource[]> {
  const params: unknown[] = [workspaceId];
  const scope = readableScopeSql(actor, "n", params);
  const rows = await q<ImportSource>(`SELECT DISTINCT s.value AS id, COALESCE(m.value,'Older imports') AS name
    FROM content_nodes n JOIN node_attributes s ON ${ofSource("s", "_import_source_id")}
      LEFT JOIN node_attributes m ON ${ofSource("m", "_import_source_name")}
    WHERE n.workspace_id=$1 AND ${liveNodeSql("n")} AND ${scope}
    ORDER BY name,id`, params);
  // A source's label may differ between requests; one selectable ID.
  return [...new Map(rows.rows.map(row => [row.id,row])).values()];
}

/** Stamp only inside the importing node's event transaction, after body-derived
 * attributes/cascades. The baseline compares state, not timestamps or row IDs;
 * a no-op reimport must not approve unrelated edits by advancing this baseline. */
export async function stampImportedNote(workspaceId: string, nodeId: string, source: ImportSource, path: string, keptOffFile: string | null = null, bom = false) {
  await stamp(workspaceId,nodeId,"_import_path",path);
  // Which file version's 「不發布」 was applied (stampKeptOffApplied); a file that no longer says it forgets it.
  if (keptOffFile === null) await db.deleteFrom("node_attributes").where("node_id", "=", nodeId).where("key", "=", KEPT_OFF_STAMP_KEY).execute();
  else await stampKeptOffApplied(workspaceId, nodeId, keptOffFile);
  if (bom) await stamp(workspaceId,nodeId,IMPORT_BOM_KEY,"true");
  else await db.deleteFrom("node_attributes").where("node_id", "=", nodeId).where("key", "=", IMPORT_BOM_KEY).execute();
  await stampSource(workspaceId,nodeId,source);
  // An earlier file's link marks would answer "unchanged" for a file put back to that version; the batch records them
  // again when the new file has old links.
  await db.deleteFrom("node_attributes").where("node_id", "=", nodeId).where("key", "in", [LINKS_STAMP_KEY, LINKS_AWAITED_KEY]).execute();
  await stamp(workspaceId,nodeId,"_import_baseline",await importedStateHash(workspaceId,nodeId));
  // The pre-repair types only reproduced the old stamp, now replaced.
  await q(`DELETE FROM node_attributes WHERE node_id=$1 AND key='_import_retyped'`, [nodeId]);
}

/** The note still equals what the import recorded, apart from what a system pass is about to write anew: the
 *  baseline moves to the note as it is after. Only for a note `isAsImported` answered yes to before that rewrite, in the
 *  same transaction. */
async function moveImportBaseline(workspaceId: string, nodeId: string) {
  await stamp(workspaceId, nodeId, "_import_baseline", await importedStateHash(workspaceId, nodeId));
}
/** The file version a batch brought in (`fileText`, as it stored it), so the same file again is "unchanged" once the
 *  note's old links are part links, whoever turned them. Only read together with `isAsImported`. */
export async function stampLinksFile(workspaceId: string, nodeId: string, fileText: string) {
  await stamp(workspaceId, nodeId, LINKS_STAMP_KEY, sha256Hex(fileText));
}
/** Whether the note still equals what the import last recorded of it: nobody has changed it since. */
export async function isAsImported(workspaceId: string, nodeId: string): Promise<boolean> {
  const baseline = (await storedAttribute(nodeId, "_import_baseline"))?.value;
  return !!baseline && (await importedStateHashes(workspaceId, nodeId)).accepted.includes(baseline);
}
// Whoever writes a note's old forms anew (old part links, `{task}`: a batch, the last pass, the background pass), a
// note as imported stays as imported.
followSystemRewrites(async (workspaceId, nodeId) =>
  (await isAsImported(workspaceId, nodeId)) ? () => moveImportBaseline(workspaceId, nodeId) : null);

/** Whether the batch that wrote the note left its part links for the last pass to count (`false`: it counted them). */
export async function markLinksAwaited(workspaceId: string, nodeId: string, awaited: boolean) {
  await stamp(workspaceId, nodeId, LINKS_AWAITED_KEY, String(awaited));
}
export async function linksAwaited(nodeId: string): Promise<boolean> {
  return (await storedAttribute(nodeId, LINKS_AWAITED_KEY))?.value === "true";
}
export async function linksConvertedFor(nodeId: string, fileText: string): Promise<boolean> {
  return (await storedAttribute(nodeId, LINKS_STAMP_KEY))?.value === sha256Hex(fileText);
}

/** An import that read `publish: false` marks the note 「不發布」 once per file version: a person who later puts the note
 *  back on the site (the mark removed) is not reversed by importing the same, unchanged file again. `fileText` is the
 *  whole file as imported. */
export async function stampKeptOffApplied(workspaceId: string, nodeId: string, fileText: string) {
  await stamp(workspaceId, nodeId, KEPT_OFF_STAMP_KEY, sha256Hex(fileText));
}
export async function keptOffAppliedFor(nodeId: string, fileText: string): Promise<boolean> {
  return (await storedAttribute(nodeId, KEPT_OFF_STAMP_KEY))?.value === sha256Hex(fileText);
}
/** What a note the import is writing already holds under `key`. */
export async function storedAttribute(nodeId: string, key: string) {
  return db.selectFrom("node_attributes").select(["value", "source"]).where("node_id", "=", nodeId).where("key", "=", key).executeTakeFirst();
}

export async function stampImportedFolder(workspaceId: string, nodeId: string, source: ImportSource, path: string) {
  await stamp(workspaceId,nodeId,"_import_folder_path",path);
  await stampSource(workspaceId,nodeId,source);
}

/** Which source the note came from: its id (what the finders match) and the name the import list shows. */
async function stampSource(workspaceId: string, nodeId: string, source: ImportSource) {
  await stamp(workspaceId,nodeId,"_import_source_id",source.id);
  await stamp(workspaceId,nodeId,"_import_source_name",source.name);
}

// `_import_` keys have no schema field: the type follows the value
// (@onden/markdown freeFormType), like any other value no writer typed.
// Source `import` (spine/attributeSource.ts): the one writer of it, stamped by the importer's root transaction and carried to every node.
function stamp(workspaceId: string, nodeId: string, key: string, value: string) {
  return db.insertInto("node_attributes")
    .values({ workspace_id: workspaceId, node_id: nodeId, key, value, value_type: freeFormType(value), is_inheritable: false, source: IMPORT_SOURCE })
    .onConflict((c) => c.columns(["node_id", "key"]).doUpdateSet((eb) => ({
      value: eb.ref("excluded.value"), value_type: eb.ref("excluded.value_type"), source: IMPORT_SOURCE, updated_at: sql<Date>`now()`,
    })))
    .execute();
}

/** The state an import baseline records. Only attributes a person authored
 *  are in it (isPersonAuthored): ones derived from the body (markdown or
 *  dispatcher: inline `key:: value`, behaviours) are left out because the
 *  body is already in the hash and they are written after commit, so
 *  including them made the next re-import see "local changes" that were only
 *  the derivation catching up; values Onden computes (derived) are no change
 *  a person made either. */
async function importedStateHash(workspaceId: string, nodeId: string): Promise<string> {
  return (await importedStateHashes(workspaceId, nodeId)).current;
}

/** The current baseline hash, and the older forms still accepted when
 *  comparing, so a baseline stamped before a change does not refuse its next
 *  re-import:
 *   * current (D106): only person-authored attributes, without value_type;
 *   * D21 until D106: without value_type — the type follows from the schema
 *     field and the value (@onden/markdown attributeValue), it is not state a
 *     person changed, so a retype by that rule is no "local change";
 *   * until D21: with value_type, using the type each row had before
 *     migration 105 retyped it (`_import_retyped`, {key: old type});
 *   * before 2026-10-14: that, also hashing body-derived attributes. */
export async function importedStateHashes(workspaceId: string, nodeId: string): Promise<{ current: string; accepted: string[] }> {
  const node = (await q(`SELECT title,markdown,parent_id,node_type FROM content_nodes WHERE workspace_id=$1 AND id=$2`, [workspaceId,nodeId])).rows[0];
  if (!node) throw new Error("Imported node disappeared within its transaction");
  type Row = { key: string; value: string; value_type: string; is_inheritable: boolean; source: string };
  const attrs = (await q<Row>(`SELECT key,value,value_type,is_inheritable,source FROM node_attributes
    WHERE workspace_id=$1 AND node_id=$2 AND left(key,8)<>'_import_' ORDER BY key`, [workspaceId,nodeId])).rows;
  const retypedRaw = (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id=$1 AND key='_import_retyped'`, [nodeId])).rows[0]?.value;
  let before: Record<string, string> = {};
  try { before = retypedRaw ? JSON.parse(retypedRaw) as Record<string, string> : {}; } catch { before = {}; }
  const tags = (await q(`SELECT tag_id FROM node_tags WHERE node_id=$1 ORDER BY tag_id`, [nodeId])).rows;
  const hash = (a: unknown[]) => sha256Hex(JSON.stringify({ node, attrs: a, tags }));
  // A person's values (isPersonAuthored, D106): the same rule as the zip
  // export and a duplicate. Until D106 this was "all but markdown and
  // dispatcher", so values Onden computes (derived defaults) counted too.
  const own = (rows: Row[]) => rows.filter((a) => isPersonAuthored(a.source));
  const notBodyDerived = (rows: Row[]) => rows.filter((a) => a.source !== "markdown" && a.source !== "dispatcher");
  const untyped = (rows: Row[]) => rows.map(({ key, value, is_inheritable, source }) => ({ key, value, is_inheritable, source }));
  // Same field order as the old SELECT row, so the old stamps reproduce.
  const typedAsBefore = (rows: Row[]) => rows.map(({ key, value, value_type, is_inheritable, source }) =>
    ({ key, value, value_type: before[key] ?? value_type, is_inheritable, source }));
  const current = hash(untyped(own(attrs)));
  return { current, accepted: [current, hash(untyped(notBodyDerived(attrs))), hash(typedAsBefore(notBodyDerived(attrs))), hash(typedAsBefore(attrs))] };
}
