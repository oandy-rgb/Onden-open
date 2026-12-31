// Whose a note is: the one answer to "which feature does this note belong to, which space is it in, where is it
// opened from" (docs/decisions/three-layers-folder-moc.md). Each module says how it knows its own notes
// (`featureNotes` on its registration, modules/index FEATURE_NOTES); this file knows no module by name.
//
// The rules every feature shares are here: what counts as "filed under a note" is what the tree shows
// (lib/noteTree treeParents), and a note no feature claims itself goes with the note it is under — unless that
// claim is for its own note alone (`keepsUnder`), when what is under it is asked further up.
import { FEATURE_NOTES, type FeatureNoteContext } from "../modules";
import type { ContentNode } from "./api";
import { nodeIndexOf } from "./nodeIndex";
import { treeParents } from "./noteTree";
import { shownParentId } from "./utils";

type FeatureNote = {
  /** The module's id, which is also the `?view=` page that lists the note. */
  feature: string;
  /** Null: the row has no space yet (made on this device, not answered by the server). */
  spaceId: string | null;
  /** The note tree still lists it. False: it is read on the feature's page only. */
  listedInTree: boolean;
  /** The claim is for this note alone: what a person put under it is theirs. */
  keepsUnder?: true;
};

/** Ask about any note of `nodes` (every note the device holds); null = no feature's, so the person's own. Make one per
 *  set of data and ask it many times: it keeps what it has worked out. */
export function featureNotesOf({ nodes, tags, spaces }: FeatureNoteContext & { nodes: ContentNode[] }): (note: ContentNode) => FeatureNote | null {
  const claims = FEATURE_NOTES.map(({ feature, featureNotes }) => ({ feature, claim: featureNotes({ tags, spaces }) }));
  const parents = treeParents(nodes, tags);
  const held = nodeIndexOf(nodes);
  const own = new Map<string, FeatureNote | null>();
  /** What a note with no claim of its own gets from being under this one. */
  const passedDown = new Map<string, FeatureNote | null>();

  const filedUnder = (note: ContentNode): string | null => {
    const parent = shownParentId(note, parents);
    return parent === note.id ? null : parent;
  };

  function claimed(note: ContentNode): FeatureNote | null {
    const known = own.get(note.id);
    if (known !== undefined) return known;
    const under = filedUnder(note);
    let answer: FeatureNote | null = null;
    for (const { feature, claim } of claims) {
      const said = claim(note, under);
      if (!said) continue;
      const next: FeatureNote = { feature, spaceId: said.spaceId, listedInTree: said.listedInTree ?? false, ...(said.keepsUnder ? { keepsUnder: true } : {}) };
      // Two features may know one note (a capture titled with a date): one that takes it off the tree with what is
      // under it answers, then one that takes the note alone.
      if (!next.listedInTree && !next.keepsUnder) { answer = next; break; }
      if (!answer || (answer.listedInTree && !next.listedInTree)) answer = next;
    }
    own.set(note.id, answer);
    return answer;
  }

  return (note) => {
    const mine = claimed(note);
    if (mine) return mine;
    const passed: string[] = [];
    let answer: FeatureNote | null = null;
    for (let id = filedUnder(note); id && !passed.includes(id);) {
      const known = passedDown.get(id);
      if (known !== undefined) { answer = known; break; }
      passed.push(id);
      const at = held.get(id);
      if (!at) break;
      const claim = claimed(at);
      if (claim && !claim.keepsUnder) { answer = claim; break; }
      id = filedUnder(at);
    }
    for (const id of passed) passedDown.set(id, answer);
    return answer;
  };
}

/** Whether the person's note tree lists a note: the one answer. A feature's note read on its own page is not listed
 *  (above), and neither is a note the person hid (lib/hiddenFromTree) or anything filed under one. */
export function listedInTreeOf({ hidden, ...context }: FeatureNoteContext & { nodes: ContentNode[]; hidden: ReadonlySet<string> }): (note: ContentNode) => boolean {
  const featureNoteOf = featureNotesOf(context);
  const hiddenAt = hidden.size > 0 ? hiddenAncestry(context.nodes, context.tags, hidden) : () => null;
  return (note) => featureNoteOf(note)?.listedInTree !== false && hiddenAt(note) === null;
}

/** Which hidden note keeps `note` off the tree: itself or the nearest one above it; null when none does. */
export function hiddenAncestry(nodes: ContentNode[], tags: FeatureNoteContext["tags"], hidden: ReadonlySet<string>): (note: ContentNode) => string | null {
  const parents = treeParents(nodes, tags);
  const held = nodeIndexOf(nodes);
  return (note) => {
    const passed = new Set<string>();
    for (let at: ContentNode | undefined = note; at && !passed.has(at.id);) {
      if (hidden.has(at.id)) return at.id;
      passed.add(at.id);
      const above = shownParentId(at, parents);
      at = above ? held.get(above) : undefined;
    }
    return null;
  };
}
