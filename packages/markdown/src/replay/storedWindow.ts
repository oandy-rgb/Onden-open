// Where a record of typing may start: a text the note holds, and the edits since. The live-editing room keeps one for whoever joins
// (backend modules/collab/engine.ts), and each editor carries it on from what it was handed (frontend modules/collab/engineEgWalker.ts).
// A Replica's own window moves by size alone, stored or not, so it cannot be that.
//
//   const window = new StoredWindow({ base: "ab", heads: [], edits: [] });
//   window.took(1, { id: "c1:1", parents: [], ops: [[2, 0, "c"]] });   // versions only ever grow
//   window.saved(1, "abc");                                            // the note holds "abc", the text of version 1
//   window.kept();       // → { base: "ab", heads: [], edits: [c1:1] }: all of it, for someone joining
//   window.snapshot();   // → { base: "abc", heads: ["c1:1"], edits: [] }: the shortest record that still draws every edit here
//   window.snapshot(unsent);   // the same, and what the caller has still to add (made on older edits, perhaps) still goes on top of it
//
// It keeps at least the REPLICA_LIMITS.recent newest edits, which is how far back the deciding copy lets a new edit reach, so an edit that
// comes later and was made further back than `snapshot` started moves that start back again.
import { REPLICA_LIMITS, type LiveEdit, type ReplicaSnapshot } from "./replica.js";

/** `text`: set where the note holds the text of `version`. */
type Entry = { version: number; edit: LiveEdit; text: string | null };

/** What the next edit would be made on after `entries`, made on `heads`. */
function frontier(heads: readonly string[], entries: readonly Entry[]): string[] {
  const out = new Set(heads);
  for (const { edit } of entries) { for (const parent of edit.parents) out.delete(parent); out.add(edit.id); }
  return [...out];
}

/** Whether every one of `later` was made after all of `heads`: a window may then start there. */
function allAfter(heads: readonly string[], later: readonly LiveEdit[]): boolean {
  const after = new Set<string>();
  return later.every((edit) => {
    const ok = edit.parents.some((p) => after.has(p)) || heads.every((h) => edit.parents.includes(h));
    if (ok) after.add(edit.id);
    return ok;
  });
}

export class StoredWindow {
  /** Stored texts before the newest are kept only this many edits apart: each is a whole note. */
  static readonly SPACING = REPLICA_LIMITS.recent / 5;
  private base: string;
  private heads: string[];
  private entries: Entry[];
  /** Set where it grew past what a record may hold with nowhere to start it anew: it says nothing, and keeps only what the next edit
   *  would be made on and the newest version, until the note holds that version's text. */
  private over: { heads: string[]; version: number } | null = null;

  /** `start` begins at a stored text. `end`: its newest edit's version and text, where the note holds that text too. */
  constructor(start: ReplicaSnapshot, end?: { version: number; text: string }) {
    this.base = start.base;
    this.heads = [...start.heads];
    this.entries = start.edits.map((edit) => ({ version: 0, edit, text: null }));
    const last = this.entries.at(-1);
    if (end && last) Object.assign(last, end);
  }

  took(version: number, edit: LiveEdit): void {
    if (this.over) { this.over = { heads: frontier(this.over.heads, [{ version, edit, text: null }]), version }; return; }
    this.entries.push({ version, edit, text: null });
    if (this.entries.length <= REPLICA_LIMITS.maxWindow) return;
    this.over = { heads: frontier(this.heads, this.entries), version };
    this.entries = [];
  }

  /** The note holds `text`, which is the text of `version`. */
  saved(version: number, text: string): void {
    if (this.over) {
      if (version === this.over.version) { this.base = text; this.heads = this.over.heads; this.over = null; }
      return;
    }
    const newestBefore = (i: number, is: (e: Entry) => boolean) => { let k = i - 1; while (k >= 0 && !is(this.entries[k]!)) k--; return k; };
    const at = newestBefore(this.entries.length, (e) => e.version === version);
    if (at < 0) return;
    const storedBefore = (i: number) => newestBefore(i, (e) => e.text !== null);
    const last = storedBefore(at);
    if (last >= 0 && last - storedBefore(last) < StoredWindow.SPACING) this.entries[last]!.text = null;
    this.entries[at]!.text = text;
    this.trim();
  }

  kept(): ReplicaSnapshot | undefined {
    if (this.over) return undefined;
    return { base: this.base, heads: [...this.heads], edits: this.entries.map((e) => e.edit) };
  }

  /** `unsent`: edits of the caller's own that are not among those taken, in the order they were made. The start is one they can be
   *  added to as well; they are not part of what is returned. */
  snapshot(unsent: readonly LiveEdit[] = []): ReplicaSnapshot | undefined {
    const cut = this.cut(this.entries.length, unsent);
    if (!cut) return this.kept();
    return { base: this.entries[cut.k - 1]!.text!, heads: cut.heads, edits: this.entries.slice(cut.k).map((e) => e.edit) };
  }

  /** The newest stored text among the first `most` entries that everything after it, and `unsent`, was made on. */
  private cut(most: number, unsent: readonly LiveEdit[] = []): { k: number; heads: string[] } | null {
    for (let k = most; k > 0; k--) {
      if (this.entries[k - 1]!.text === null) continue;
      const heads = frontier(this.heads, this.entries.slice(0, k));
      if (allAfter(heads, [...this.entries.slice(k).map((e) => e.edit), ...unsent])) return { k, heads };
    }
    return null;
  }

  private trim(): void {
    const cut = this.cut(this.entries.length - REPLICA_LIMITS.recent);
    if (!cut) return;
    this.base = this.entries[cut.k - 1]!.text!;
    this.heads = cut.heads;
    this.entries = this.entries.slice(cut.k);
  }
}
