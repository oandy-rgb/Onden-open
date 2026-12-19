// "Data can always be taken out": what the exports admit they do not carry (helpers/exportKinds.ts) stays on one list that can only
// shrink, and the list stays tied to the code — a field of a note's backup sidecar that no kind owns is a compile error there, and an
// entry here must still be a real cell of the table. exportCompleteness.integration.test.ts checks every cell against real exports.
import { describe, expect, it } from "vitest";
import { CONTENT_KINDS, EXPORTS, SIDECAR_FIELD_KIND, brokenCells, lostCells } from "../helpers/exportKinds.js";

// Losses the exports admit to, as `kind|export`. A fixed loss leaves the list; none may be added (a new kind is carried, or the owner decides).
// ratchet:list export-known-losses
const KNOWN_LOSSES = [
  "edge|markdownZip", "edge|singleNote", "image|singleNote", "ink|markdownZip", "ink|singleNote", "pdfPages|markdownZip", "pdfPages|singleNote",
  "position|markdownZip", "position|singleNote", "reviewCard|markdownZip", "reviewCard|singleNote", "trashedNote|markdownZip", "trashedNote|singleNote",
  "version|fullBackup", "version|markdownZip", "version|singleNote",
  // A tag's own content (its fields, views, description and the description's earlier versions) was not on the table until the tag description got versions.
  "tagField|markdownZip", "tagField|singleNote", "tagView|markdownZip", "tagView|singleNote", "tagDescription|singleNote",
  "tagDescriptionVersion|fullBackup", "tagDescriptionVersion|markdownZip", "tagDescriptionVersion|singleNote",
];

// Promises that are not kept, each pinned by an `it.fails` in the integration test; a fix removes the entry (and the pin goes red until it does).
// ratchet:list export-broken-promises
const BROKEN_PROMISES = ["blockId|fullBackup"];

describe("export completeness table", () => {
  it("the losses it admits to are exactly the ratchet list", () => {
    expect(lostCells()).toEqual([...KNOWN_LOSSES].sort());
    expect(brokenCells()).toEqual([...BROKEN_PROMISES].sort());
  });

  it("every kind says something about every export, and every loss has a reason", () => {
    for (const [kind, row] of Object.entries(CONTENT_KINDS)) {
      for (const exp of EXPORTS) {
        const verdict = row.verdicts[exp];
        expect(verdict, `${kind}|${exp}`).toBeDefined();
        if (typeof verdict === "object") expect(("lost" in verdict ? verdict.lost : verdict.broken).length, `${kind}|${exp} needs a reason`).toBeGreaterThan(15);
      }
    }
  });

  it("every field of a note's backup sidecar belongs to a kind of content or is structure only", () => {
    for (const [field, kind] of Object.entries(SIDECAR_FIELD_KIND)) expect(kind === "structure" || kind in CONTENT_KINDS, `${field} -> ${kind}`).toBe(true);
  });

  // Negative controls: the comparison fails when a loss is added without the list, or removed without the list shrinking.
  it("a loss that is not on the list is noticed, and so is a stale entry", () => {
    expect(lostCells()).not.toEqual([...KNOWN_LOSSES, "body|markdownZip"].sort());
    expect(lostCells()).not.toEqual(KNOWN_LOSSES.filter((c) => c !== "ink|singleNote").sort());
  });
});
