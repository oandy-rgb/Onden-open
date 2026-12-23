// The import's half of a note's place: the export writes `_place` as `location: [lat, lng]` (@onden/markdown place.ts),
// and left in a note's text that line becomes an ordinary attribute, which an AI reads and the website can show. Every
// import that makes a note of a Markdown file takes the line out here and writes the protected place instead.

import { attributeValues, entryValue, readFrontmatter, writeFrontmatter, type FrontmatterEntry } from "@onden/markdown";
import { decodePlace, encodePlace, PLACE_ATTR, PLACE_EXPORT_KEY, readImportedPlace, type Place } from "@onden/markdown/place";
import { setNodeAttribute } from "../../../services/attributeWrites.js";
import { recordAttributeChange } from "../../../services/attributeChange.js";
import { storedAttribute } from "./identity.js";
import type { ActorCtx } from "../../../types.js";

export type ImportedPlace = Pick<Place, "lat" | "lng">;

/** `entries` without the `location` lines that hold coordinates, and the place the last of them names. */
export function takePlaceEntries(entries: FrontmatterEntry[]): { entries: FrontmatterEntry[]; place: ImportedPlace | null } {
  let place: ImportedPlace | null = null;
  const kept = entries.filter((entry) => {
    const found = entry.key?.toLowerCase() === PLACE_EXPORT_KEY ? readImportedPlace(entryValue(entry)) : null;
    if (found) place = found;
    return !found;
  });
  return { entries: kept, place };
}

/** A frontmatter block written again from `kept`, over the body it had. */
export const withFrontmatter = (kept: FrontmatterEntry[], body: string): string =>
  writeFrontmatter(kept) + (kept.length ? body : body.replace(/^(\r?\n)+/, ""));

/** takePlaceEntries for a whole file; the text is returned as it is when it names no place. */
export function takeImportedPlace(markdown: string): { markdown: string; place: ImportedPlace | null } {
  const front = readFrontmatter(markdown);
  const taken = front && takePlaceEntries(front.entries);
  return front && taken?.place ? { markdown: withFrontmatter(taken.entries, front.body), place: taken.place } : { markdown, place: null };
}

/** Whether the note's place already is at `place` (its name is the person's to change). */
export async function hasPlaceAt(nodeId: string, place: ImportedPlace): Promise<boolean> {
  const current = decodePlace((await storedAttribute(nodeId, PLACE_ATTR))?.value);
  return current?.lat === place.lat && current.lng === place.lng;
}

/** Write the place a file named onto the note it became, named by its coordinates (the export carries no name). An
 *  ordinary `location` that an earlier import made of the same line is removed: it is what shows the place to others. */
export async function setImportedPlace(input: {
  workspaceId: string; actor: ActorCtx; nodeId: string; place: ImportedPlace; triggeredBy?: string;
}): Promise<void> {
  const { workspaceId, actor, nodeId, place, triggeredBy } = input;
  if (!(await hasPlaceAt(nodeId, place))) {
    await setNodeAttribute({ workspaceId, actor, nodeId, triggeredBy, attribute: {
      key: PLACE_ATTR, value: encodePlace({ name: `${place.lat}, ${place.lng}`, ...place }), value_type: "text", is_inheritable: false,
    } });
  }
  const left = await storedAttribute(nodeId, PLACE_EXPORT_KEY);
  if (left?.source === "frontmatter" && readImportedPlace(attributeValues(left.value))) {
    await recordAttributeChange({
      workspaceId, nodeId, key: PLACE_EXPORT_KEY, actor, next: null, rule: "always", triggeredBy,
      authority: { kind: "node", nodeId, op: "delete_attribute" }, uiContext: "import.place",
    });
  }
}
