// Whose a note is: the one answer to "which feature does this note belong to, which space is it in, where is it
// opened from" (docs/decisions/three-layers-folder-moc.md). Each module says how it knows its own notes
// (`featureNotes` on its registration, modules/index FEATURE_NOTES); this file knows no module by name.
//
// The rules every feature shares are here: what counts as "filed under a note" is what the tree shows
// (lib/noteTree treeParents), and a note no feature claims itself goes with the note it is under.
import { FEATURE_NOTES, type FeatureNoteContext } from "../modules";
import type { ContentNode } from "./api";
import { nodeIndexOf } from "./nodeIndex";
import { treeParents } from "./noteTree";
import { shownParentId } from "./utils";

export type FeatureNote = {
  /** The module's id, which is also the `?view=` page that lists the note. */
  feature: string;
  /** Null: the row has no space yet (made on this device, not answered by the server). */
  spaceId: string | null;
  /** The note tree still lists it. False: it is read on the feature's page only. */
  listedInTree: boolean;
};

/** Ask about any note of `nodes` (every note the device holds); null = no feature's, so the person's own. Make one per
 *  set of data and ask it many times: it keeps what it has worked out. */
export function featureNotesOf({ nodes, tags, spaces }: FeatureNoteContext & { nodes: ContentNode[] }): (note: ContentNode) => FeatureNote | null {
  const claims = FEATURE_NOTES.map(({ feature, featureNotes }) => ({ feature, claim: featureNotes({ tags, spaces }) }));
  const parents = treeParents(nodes, tags);
  const held = nodeIndexOf(nodes);
  const answered = new Map<string, FeatureNote | null>();

  function claimed(note: ContentNode, filedUnder: string | null): FeatureNote | null {
    let listed: FeatureNote | null = null;
    for (const { feature, claim } of claims) {
      const own = claim(note, filedUnder);
      if (!own) continue;
      const answer = { feature, spaceId: own.spaceId, listedInTree: own.listedInTree ?? false };
      // Two features may know one note (a capture titled with a date): the one that takes it off the tree answers.
      if (!answer.listedInTree) return answer;
      listed ??= answer;
    }
    return listed;
  }

  return (note) => {
    const passed: string[] = [];
    let answer: FeatureNote | null = null;
    for (let at: ContentNode | undefined = note; at && !passed.includes(at.id);) {
      const known = answered.get(at.id);
      if (known !== undefined) { answer = known; break; }
      passed.push(at.id);
      const parent: string | null = shownParentId(at, parents);
      const filedUnder: string | null = parent === at.id ? null : parent;
      answer = claimed(at, filedUnder);
      if (answer || !filedUnder) break;
      at = held.get(filedUnder);
    }
    for (const id of passed) answered.set(id, answer);
    return answer;
  };
}
