// THE GUARANTEE (owner, 2026-12): once a save was accepted (the server or the device's own store answered it), the full text the person sent is in the
// note's history as its own version, readable and restorable, on every node that should hold the note. A merge, right or wrong, decides only what is SHOWN.
// Checked on the tables alone, so it holds or fails the same whichever merge runs.
//
// The one question every path asks. A test notes each body whose save was answered, and at the end asks every node that should hold it.
//
//   const kept = new AcceptedTexts();
//   kept.accept(noteId, text, "tablet save 3");                 // only after the save was answered
//   expect(await kept.unreadable()).toEqual([]);                // on this node
//   expect(await onNode(b.node, () => kept.unreadable())).toEqual([]);      // on another node
//   expect(await kept.unreadableIn(versionsOverHttp)).toEqual([]);          // a node in another process
//
// "Readable and restorable" = a `note_versions` row of the note's text with that exact content, whose content is stored, and which is one of the note's
// states (services/history lists and restores those; a `set_aside` row is neither).
import { q } from "../../db.js";
import { sha256Hex } from "../../utils.js";
import { STATE_VERSION_SQL } from "../../spine/noteVersions.js";

export class AcceptedTexts {
  private readonly texts = new Map<string, Accepted>();

  /** A save of `noteId` with this body was answered as accepted. */
  accept(noteId: string, text: string, who: string): void {
    const hash = sha256Hex(text);
    if (!this.texts.has(`${noteId}/${hash}`)) this.texts.set(`${noteId}/${hash}`, { noteId, hash, text, who });
  }

  get size(): number { return this.texts.size; }

  /** Every accepted text the current database does not hold as a readable version, one line each, and every noted note whose STORED body is in no version
   *  (a body written without its version: a crash or a writer between the two). Empty = the guarantee holds here. */
  async unreadable(): Promise<string[]> {
    const wanted = [...this.texts.values()];
    if (wanted.length === 0) return [];
    const lost = (await q<{ i: number }>(
      `SELECT w.i::int AS i FROM unnest($1::uuid[], $2::text[]) WITH ORDINALITY AS w(note_id, hash, i)
        WHERE NOT EXISTS (SELECT 1 FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
                           WHERE v.note_id = w.note_id AND v.unit = 'body' AND v.content_hash = w.hash AND ${STATE_VERSION_SQL})
        ORDER BY w.i`, [wanted.map((t) => t.noteId), wanted.map((t) => t.hash)])).rows.map((r) => wanted[r.i - 1]!);
    const bare = (await q<{ id: string; markdown: string }>(
      `SELECT n.id::text, n.markdown FROM content_nodes n
        WHERE n.id = ANY($1::uuid[]) AND n.markdown <> ''
          AND NOT EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = n.id AND v.unit = 'body' AND v.content_hash = encode(sha256(convert_to(n.markdown, 'UTF8')), 'hex') AND ${STATE_VERSION_SQL})`,
      [[...new Set(wanted.map((t) => t.noteId))]])).rows;
    return [...lost.map(missing), ...bare.map((n) => `note ${n.id}: the stored body is in no version: ${shown(n.markdown)}`)];
  }

  /** The same question for a node asked from outside: `bodiesOf` answers the bodies of a note's history (GET /api/nodes/:id/versions). That read
   *  knows no note in the trash: `asked` leaves those for after their undelete. */
  async unreadableIn(bodiesOf: (noteId: string) => Promise<string[]>, asked: (noteId: string) => boolean = () => true): Promise<string[]> {
    const held = new Map<string, Set<string>>();
    const problems: string[] = [];
    for (const t of this.texts.values()) {
      if (!asked(t.noteId)) continue;
      if (!held.has(t.noteId)) held.set(t.noteId, new Set(await bodiesOf(t.noteId)));
      if (!held.get(t.noteId)!.has(t.text)) problems.push(missing(t));
    }
    return problems;
  }
}

type Accepted = { noteId: string; hash: string; text: string; who: string };
const shown = (text: string): string => JSON.stringify(text.slice(0, 300));
const missing = (t: Accepted): string => `note ${t.noteId}: the text ${t.who} saved is not a version in history: ${shown(t.text)}`;
