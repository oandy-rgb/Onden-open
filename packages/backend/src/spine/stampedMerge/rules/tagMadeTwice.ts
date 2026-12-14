// A tag one person made on two devices before they exchanged (issue #2553, the owner's rule of 2026-12-09): one row, since a tag's id is its place, its
// name and its maker (`derivedIdName.tag`; rules/names.ts 4.2). What the person is told about it. A view of the stamps, like every notice of rules/trash.ts.
import type { Stamp } from "../unit.js";
import type { Notice } from "./trash.js";
/** The settings of a tag a person sees and may want back when two devices gave them different values (`tagsMadeTwice`); the order key, the slug and the
 *  written space are the app's own and differ between two devices' creations without anyone having chosen them. */
const TAG_SETTINGS_A_PERSON_CHOSE: readonly string[] = ["body", "color", "hidden", "presentation", "title"];

/**
 * A tag one person made on two devices before they exchanged (issue #2553): its row holds two creations of its current generation, from two origins. The person is told once, in plain words, that the two are one tag now ("兩台裝置都建了「期中考」，已經合成一個"), with the settings the two gave different values
 * (`fields`, those of TAG_SETTINGS_A_PERSON_CHOSE): the value shown is the later write's, the other is kept as a conflict of that field, so it can be chosen
 * back. A view of the stamps, like every notice here: every node that holds both creations says the same, again for each later bundle that bears on the tag
 * (whoever shows them dedupes by (note, to, kind)). A row made twice on ONE origin is no two devices (a write replayed) and tells nobody; nor does one whose creations name two makers.
 */
export function tagsMadeTwice(tags: readonly { id: string; creations: readonly Stamp[]; twoValued: readonly string[] }[]): Notice[] {
  const out = new Map<string, Notice>();
  for (const t of tags) {
    if (new Set(t.creations.map((c) => c.origin)).size < 2) continue;
    // one person's devices: the maker is in the id, so two people's tags are two rows (names.ts); a row whose creations name two makers is no case of this rule
    if (new Set(t.creations.map((c) => c.author)).size !== 1) continue;
    const fields = TAG_SETTINGS_A_PERSON_CHOSE.filter((f) => t.twoValued.includes(f));
    for (const c of t.creations) if (c.author !== null) out.set(`${t.id}|${c.author}`, { to: c.author, note: t.id, kind: "tag-made-twice", fields });
  }
  return [...out.values()].sort((a, b) => (a.note + a.to < b.note + b.to ? -1 : a.note + a.to > b.note + b.to ? 1 : 0));
}
