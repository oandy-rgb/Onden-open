import type { ContentNode } from "./api";
import type { PendingWrite } from "./localDb";
// The slug entry point, not the package root: this runs inside the local-DB
// worker, and the root pulls in micromark, whose browser build touches
// `document` on load and kills the worker (test/workerImports.test.ts).
import { slugify } from "@onden/markdown/slug";
import { INK_PAGE_ATTRS, PAGE_PICTURE_ATTRS, PDF_LINES_ATTR, PDF_TEXT_ATTR } from "@onden/markdown/contract";
import { attributeKeyOf, targetIds, targetsEntity, writeTargets } from "./pendingWriteTargets";

/** The note a write changes, creates or deletes as a whole (not one of its
 *  parts: attributes, tasks, tags …), or null. */
function wholeNote(write: PendingWrite): string | null {
  return targetIds(write, "node").find(id => targetsEntity(write, "node", id)) ?? null;
}

function bodyOf(write: PendingWrite): Record<string, unknown> | null {
  if (!write.body) return null;
  try {
    const body: unknown = JSON.parse(write.body);
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch { return null; } // Invalid input stays queued for the server to classify.
}

/** Attributes a note list does not carry (drawings, placed stickers and a PDF's text): their hosts read them on open and merge them
 *  themselves, so a queued save of one is not laid over an answer. Other merged keys (page_text, page_images,
 *  note_pages) are listed and laid over: their queued save carries its own base for the server's merge, and hosts
 *  hear of another device's change from the delta as received. */
export const UNLISTED_ATTRS: readonly string[] = [...INK_PAGE_ATTRS, PAGE_PICTURE_ATTRS[1], "pdf_annotations", PDF_TEXT_ATTR, PDF_LINES_ATTR];

/** node id → key → the body of its queued save, later ones over earlier (null: a queued removal). */
function queuedAttributes(writes: PendingWrite[]) {
  const byNode = new Map<string, Map<string, Record<string, unknown> | null>>();
  for (const write of writes) {
    const body = write.method === "PUT" ? bodyOf(write) : null;
    if (write.method !== "DELETE" && typeof body?.value !== "string") continue;
    for (const target of writeTargets(write)) {
      const id = target.id;
      const key = attributeKeyOf(target);
      if (!key || UNLISTED_ATTRS.includes(key)) continue;
      const keys = byNode.get(id) ?? new Map<string, Record<string, unknown> | null>();
      byNode.set(id, keys.set(key, body && { ...keys.get(key), ...body }));
    }
  }
  return byNode;
}

/** A note's attribute map with the queued saves over it; the map itself when nothing differs. */
function attrsOver(attrs: Record<string, string>, queued: Map<string, Record<string, unknown> | null>): Record<string, string> {
  const next = new Map(Object.entries(attrs));
  let changed = false;
  for (const [key, body] of queued) {
    if (body ? next.get(key) === body.value : !next.has(key)) continue;
    changed = true;
    if (body) next.set(key, body.value as string); else next.delete(key);
  }
  // fromEntries defines its keys, so one named `__proto__` stays data.
  return changed ? Object.fromEntries(next) : attrs;
}

/** Project still-pending node text and attribute values onto a read-policy-filtered response.
 * Only supplied nodes remain visible; request references never grant access. A row that carries no attribute map
 * gets none. Input must be active pending rows in replay order. This does not replay structural changes or other
 * domains' operations. */
export function projectPendingNotes(nodes: ContentNode[], writes: PendingWrite[]): ContentNode[] {
  const textById = new Map<string, Partial<Pick<ContentNode, "title" | "markdown">>>();
  for (const write of writes) {
    if (write.method !== "PATCH") continue;
    const id = wholeNote(write);
    if (id === null) continue;
    const body = bodyOf(write);
    if (!body) continue;
    const text = textById.get(id) ?? {};
    if (typeof body.title === "string") text.title = body.title;
    if (typeof body.markdown === "string") text.markdown = body.markdown;
    textById.set(id, text);
  }
  const attributes = queuedAttributes(writes);
  return nodes.map(node => {
    const text = textById.get(node.id);
    const queued = attributes.get(node.id);
    const attrs = node.attrs && queued ? attrsOver(node.attrs, queued) : node.attrs;
    if (!text && attrs === node.attrs) return node;
    return { ...node, ...text,
      ...(text?.markdown !== undefined ? { body_len: text.markdown.length } : {}),
      ...(attrs !== node.attrs ? { attrs } : {}),
    };
  });
}

type AttributeRow = { node_id: string; key: string; value: string; value_type?: string; is_inheritable?: boolean; source?: string };
type AttributeRows<R> = { upsert: R[]; delete: Array<{ node_id: string; key: string }> };

/** The same rule over the attribute rows a sync delta carries: a queued value replaces the server's, a queued removal
 *  stays removed, and the server's removal does not take a queued value away. Rows the delta does not mention are
 *  left out. `held`: the notes a row was changed for. */
export function projectPendingAttributeRows<R extends AttributeRow>(rows: AttributeRows<R>, writes: PendingWrite[]): AttributeRows<R> & { held: string[] } {
  const queued = queuedAttributes(writes);
  const held = new Set<string>();
  const upsert: R[] = [];
  const removed = rows.delete.filter(row => {
    if (!queued.get(row.node_id)?.get(row.key)) return true;
    held.add(row.node_id);
    return false;
  });
  for (const row of rows.upsert) {
    const mine = queued.get(row.node_id)?.get(row.key);
    if (mine === undefined || mine?.value === row.value) { upsert.push(row); continue; }
    held.add(row.node_id);
    if (mine) upsert.push({ ...row, value: mine.value as string });
    else removed.push({ node_id: row.node_id, key: row.key });
  }
  return { upsert, delete: removed, held: [...held] };
}

/** The same rule over a bootstrap's attribute rows, which list everything each note in `nodes` has: a queued value
 *  the server does not have yet is added. */
export function projectPendingAttributeList<R extends AttributeRow>(rows: R[], nodes: Pick<ContentNode, "id">[], writes: PendingWrite[]): R[] {
  const queued = queuedAttributes(writes);
  if (!queued.size) return rows;
  const listed = projectPendingAttributeRows({ upsert: rows, delete: [] }, writes).upsert;
  const present = new Set(listed.map(row => `${row.node_id} ${row.key}`));
  for (const node of nodes) {
    for (const [key, mine] of queued.get(node.id) ?? []) {
      if (!mine || present.has(`${node.id} ${key}`)) continue;
      // The defaults propertyWriter sends for a value it names no type or flag for.
      listed.push({ node_id: node.id, key, value: mine.value, value_type: mine.value_type ?? "text", is_inheritable: mine.is_inheritable ?? false, source: "ui" } as AttributeRow as R);
    }
  }
  return listed;
}

/** Reconstruct absent, still-pending notes from the user's durable create input.
 * This never retains a cached row or its metadata/relations and is not a read
 * permission. Supplied nodes remain the authorized/cached projection. Later
 * queued text edits apply in replay order; a queued delete hides the creation.
 * Only the existing note writer's content/canvas creation contract is decoded. */
export function missingPendingNoteCreations(nodes: Pick<ContentNode, "id">[], writes: PendingWrite[]): ContentNode[] {
  const created = new Map<string, ContentNode>();
  for (const write of writes) {
    const body = bodyOf(write);
    const id = wholeNote(write);
    if (id === null) continue;
    if (write.method === "POST") {
      // The note writer's create. Other creates (a duplicate, a saved feed
      // item) carry no text, fail this contract and are not shown.
      if (!body || body.id !== id || typeof body.title !== "string") continue;
      if (body.source_type !== undefined && body.source_type !== "manual") continue;
      const nodeType = body.node_type ?? "content";
      if (nodeType !== "content" && nodeType !== "canvas") continue;
      if (body.markdown !== undefined && typeof body.markdown !== "string") continue;
      const markdown = typeof body.markdown === "string" ? body.markdown : "";
      created.set(id, { id, title: body.title, markdown, body_len: markdown.length,
        slug: slugify(body.title), source_type: "manual", node_type: nodeType });
      continue;
    }
    if (write.method === "DELETE") { created.delete(id); continue; }
    const note = created.get(id);
    if (write.method !== "PATCH" || !note || !body) continue;
    if (typeof body.title === "string") note.title = body.title;
    if (typeof body.markdown === "string") { note.markdown = body.markdown; note.body_len = body.markdown.length; }
  }
  const present = new Set(nodes.map(node => node.id));
  return [...created.values()].filter(node => !present.has(node.id));
}
