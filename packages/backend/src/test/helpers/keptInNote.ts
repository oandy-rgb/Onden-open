// A note whose paragraphs a random history moves about, and the one check every such history runs after each step:
//   • no word a person typed is gone (or doubled);
//   • a task line that was not cut is the SAME task (id and day);
//   • a tagged paragraph still carries the tags it was given (by tag id, so a rename changes nothing and a merge
//     changes only which id is expected), and no other paragraph carries any.
// A paragraph is known by its `mark`, a string no other paragraph's text contains. Used by
// historyRunUndo.property.integration.test.ts and tags.property.integration.test.ts.

import { expect } from "vitest";
import { q } from "../../db.js";

// The history edits the note's CURRENT text the way an editor does (split into paragraphs, move them, type in them), so
// what the product rewrote itself (a merged tag's name) is carried along and not overwritten by a model's old copy.

export const paragraphsIn = (body: string): string[] => body.split("\n\n").map((b) => b.replace(/\n+$/, "")).filter(Boolean);
export const bodyOfParagraphs = (blocks: readonly string[]): string => (blocks.length ? `${blocks.join("\n\n")}\n` : "");
const BRACES = / \{([^{}]*)\}$/;
/** `word` typed at the end of a paragraph's words (before its `{…}`). */
export const typeWord = (block: string, word: string): string =>
  BRACES.test(block) ? block.replace(BRACES, (braces) => ` ${word}${braces}`) : `${block} ${word}`;
/** `name` written into a paragraph's `{…}`. */
export const writeTag = (block: string, name: string): string =>
  BRACES.test(block) ? block.replace(BRACES, (_, inner: string) => ` {${inner}, ${name}}`) : `${block} {${name}}`;

/** Every paragraph in another order, decided by `by` (the same number gives the same order). */
export function reordered<T>(items: readonly T[], by: number): T[] {
  const rest = [...items];
  const out: T[] = [];
  for (let n = by; rest.length; n = Math.floor(n / 7) + 3) out.push(rest.splice(n % rest.length, 1)[0]!);
  return out;
}

export type Kept = {
  /** Every string a person typed that is still meant to be in the note. */
  typed: readonly string[];
  /** mark → the task its line is, and that task's day. */
  tasks: ReadonlyMap<string, { id: string; day: string | null }>;
  /** mark → the tag ids of that paragraph (null: not judged now). A paragraph not named here carries none. */
  tags: ReadonlyMap<string, readonly string[] | null>;
};

/** The paragraph rows of the note, hidden ones left out. */
async function paragraphRows(noteId: string) {
  return (await q<{ text: string; task_id: string | null; task_deleted: boolean | null; day: string | null; tags: string[] }>(
    `SELECT b.text_cache AS text, b.task_id::text, t.deleted_at IS NOT NULL AS task_deleted, d.value AS day,
            COALESCE(ARRAY(SELECT bt.tag_id::text FROM block_node_tags bt WHERE bt.block_node_id = b.id ORDER BY 1), '{}') AS tags
       FROM block_nodes b
       LEFT JOIN content_nodes t ON t.id = b.task_id
       LEFT JOIN node_attributes d ON d.node_id = t.id AND d.key = '_task_when'
      WHERE b.note_id = $1 AND b.hidden_at IS NULL`, [noteId])).rows;
}

/** The task of the line `mark` is on, or null. */
export async function paragraphTaskId(noteId: string, mark: string): Promise<string | null> {
  return (await paragraphRows(noteId)).find((r) => r.text.includes(mark) && !r.task_deleted)?.task_id ?? null;
}

export async function checkKept(noteId: string, kept: Kept, where: string): Promise<void> {
  const body = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [noteId])).rows[0]!.markdown;
  for (const word of kept.typed) {
    expect(body.split(word).length - 1, `${where}: typed words ${word}, times in the note ${JSON.stringify(body)}`).toBe(1);
  }
  const rows = await paragraphRows(noteId);
  const rowOf = (mark: string) => {
    const found = rows.filter((r) => r.text.includes(mark));
    expect(found.length, `${where}: paragraph rows of ${mark} in ${JSON.stringify(body)}`).toBe(1);
    return found[0]!;
  };
  for (const [mark, task] of kept.tasks) {
    const row = rowOf(mark);
    expect({ id: row.task_id, day: row.day, deleted: row.task_deleted }, `${where}: the task of ${mark}`).toEqual({ ...task, deleted: false });
  }
  for (const [mark, tags] of kept.tags) {
    if (tags) expect(rowOf(mark).tags, `${where}: tags of ${mark} in ${JSON.stringify(body)}`).toEqual([...tags].sort());
  }
  for (const row of rows) {
    if ([...kept.tags.keys()].some((mark) => row.text.includes(mark))) continue;
    expect(row.tags, `${where}: tags of a paragraph given none, ${JSON.stringify(row.text)}`).toEqual([]);
  }
}
