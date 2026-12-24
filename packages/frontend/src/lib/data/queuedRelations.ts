// How queued writes depend on one another, asked by the queue (writeQueue.ts) over its rows in their order. The only
// two relations it acts on: a later write that replaces an earlier one, and writes that need a create the server refused.

import { pendingCreateIds, writeTargets, type TargetedWrite } from "../pendingWriteTargets";

/** `PUT` of one attribute of one note. */
const ATTRIBUTE_WRITE = /^\/api\/nodes\/[^/]+\/attributes\/[^/]+$/;
/** The fields of a write that stores a whole value: no merge base, so the server keeps what it says. Null otherwise. */
function wholeValueFields(write: TargetedWrite): string[] | null {
  try {
    const fields = JSON.parse(write.body ?? "null") as Record<string, unknown> | null;
    if (!fields || typeof fields.value !== "string" || "base_value" in fields) return null;
    // client_updated_at says when the edit was made, not what is stored.
    return Object.keys(fields).filter((field) => field !== "client_updated_at");
  } catch { return null; }
}

/** The rows of `writes` that a later row replaces, each with that row: whole writes of one attribute of one note with
 *  only attribute writes between them. Anything else between (the note's text, a copy, a split, a move, a removal) may
 *  read the earlier value, and so may a merged write of the same attribute. The later row must say everything the
 *  earlier one does. `mayTake`: the row is waiting here (not on its way from a live page).
 *
 *  A replaced row is not sent and not dropped yet: it leaves the queue only once the server accepted the row that
 *  replaces it, so a refusal of that row leaves it to be sent. */
export function replacedWrites<R extends TargetedWrite & { idem_key: string | null }>(writes: readonly R[], mayTake: (row: R) => boolean): Map<R, R> {
  const replaced = new Map<R, R>();
  const newest = new Map<string, { row: R; fields: string[] }>();
  for (let i = writes.length - 1; i >= 0; i--) {
    const row = writes[i]!;
    if (row.method !== "PUT" || !ATTRIBUTE_WRITE.test(row.path)) { newest.clear(); continue; }
    const fields = mayTake(row) && row.idem_key ? wholeValueFields(row) : null;
    const later = newest.get(row.path);
    if (!fields) newest.delete(row.path);
    else if (later && fields.every((field) => later.fields.includes(field))) replaced.set(row, later.row);
    else newest.set(row.path, { row, fields });
  }
  return replaced;
}

/** Body fields that name a row the write cannot succeed without: its parent, an edge's ends, the note or tag it is put on,
 *  the space it goes to. An id anywhere else in a body (a board's cards, typed text) is no need: the server skips a row it
 *  does not have, or keeps the text as it is, and takes the rest of the write. */
const NEEDED_FIELDS = ["parent_id", "source_node_id", "target_node_id", "target_id", "node_id", "note_id", "tag_id", "class_tag_id", "label_tag_id", "home_node_id", "space_id", "to_space_id"] as const;

function namesInBody(body: string | null | undefined, ids: ReadonlySet<string>): boolean {
  if (!body) return false;
  let fields: unknown;
  try { fields = JSON.parse(body); } catch { return false; }
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return false;
  const record = fields as Record<string, unknown>;
  const into = record.into && typeof record.into === "object" ? (record.into as Record<string, unknown>).note_id : undefined;
  return [...NEEDED_FIELDS.map((field) => record[field]), into].some((value) => typeof value === "string" && ids.has(value));
}

/** What a create would have made: the row its body names. A segment of its own path is the row it acts on, or a word
 *  (`POST /api/tasks/focus` makes a focus record, no row called "focus"). */
const createdIds = (write: TargetedWrite) => {
  const segments = write.path.split(/[/?#]/);
  return [...pendingCreateIds([write])].filter((id) => !segments.includes(id));
};

/** The rows of `later` that cannot succeed once `refused` was not accepted: when it would have created something, every
 *  write on it (its path names it: an edit, a tag put on it) or that needs it (NEEDED_FIELDS), and what those would have
 *  created. A write that only mentions it is sent. */
export function writesNeeding<R extends TargetedWrite>(refused: TargetedWrite, later: readonly R[]): R[] {
  const missing = new Set(createdIds(refused));
  const needing: R[] = [];
  if (!missing.size) return needing;
  for (const row of later) {
    const segments = row.path.split(/[/?#]/);
    const named = writeTargets(row).some((target) => missing.has(target.id))
      || segments.some((segment) => missing.has(segment)) || namesInBody(row.body, missing);
    if (!named) continue;
    needing.push(row);
    for (const id of createdIds(row)) missing.add(id);
  }
  return needing;
}
