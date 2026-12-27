import { expect } from "vitest";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { INK_PAGE_ATTRS, NOTE_INK_ATTR } from "@onden/markdown/contract";
import { lostCells } from "./exportKinds.js";
import { exportMarkdown, importFiles, zipFiles, type ImportReport, type Zip } from "./roundTripApi.js";
import { expectNotesSurvive, expectSameExport, fileTitle, importedBody, liveNotes, noteFiles, withAncestors } from "./roundTripCompare.js";
import { INCLUDE_KNOWN } from "./propsConfig.js";
import { roundTripRuns } from "./roundTripArb.js";
import { freshWorkspace, snapshotWorkspace, type TaskSnapshot, type WorldSnapshot } from "./roundTripWorld.js";
import type { ActorCtx } from "../../types.js";

const lost = (kind: string) => lostCells().includes(`${kind}|markdownZip`);

/** `before` without what a Markdown export is listed as not carrying (helpers/exportKinds.ts; a kind that leaves the list
 *  is compared again), and without what issue #3580 reports as lost and unlisted: a tag's description in its schema, and a
 *  tag that no carried note has on it. */
function carriedByMarkdown(before: WorldSnapshot): WorldSnapshot {
  const ink = new Set<string>(lost("ink") ? INK_PAGE_ATTRS : []);
  const notes = (lost("trashedNote") ? liveNotes(before) : before.notes)
    .map((n) => ({ ...n, attributes: Object.fromEntries(Object.entries(n.attributes).filter(([key]) => !ink.has(key))) }));
  const used = new Set(withAncestors(notes.flatMap((n) => n.tags)));
  return {
    notes,
    tasks: lost("trashedNote") ? before.tasks.filter((t) => !t.deleted) : before.tasks,
    // A tag made with no colour and one made with the default gray look the same. A colour a person chose is compared:
    // the generated worlds have none, and `FINDING tag-colour` holds that one.
    tags: before.tags.filter((t) => used.has(t.path))
      .map((t) => ({ ...t, color: t.color ?? "#888888", description: null, ...(lost("tagField") ? { fields: null } : {}) })),
    canvases: lost("position") ? [] : before.canvases,
  };
}

/** A link to a note whose file name is not its title comes back with the title added as its label (`[[t]]` → `[[t|t]]`,
 *  and a link to a block of it `[[t#^id]]` → `[[t#^id|t]]`): issue #2143, pinned in exportImportRoundTrip.property.test.ts.
 *  Only such titles; PROPS_INCLUDE_KNOWN=1 compares them too. */
function withoutAddedLabels(body: string, zip: Zip): string {
  if (INCLUDE_KNOWN) return body;
  const renamed = new Set(noteFiles(zip).flatMap(([name, data]) => {
    const title = fileTitle(data.toString("utf8"));
    return title !== undefined && title !== posix.basename(name, ".md") ? [title] : [];
  }));
  return body.replace(/\[\[([^\]|#\n]+)(#[^\]|\n]*)?\|\1\]\]/g, (link, title: string, fragment: string | undefined) =>
    (renamed.has(title) ? `[[${title}${fragment ?? ""}]]` : link));
}

/** A note with strokes on its 手寫 tab goes out with a picture of them embedded after its text (services/exportInk.ts):
 *  the imported body must end with exactly that picture, which is taken off before the text is compared. */
function withoutInkPicture(title: string, body: string, zip: Zip): string {
  const file = noteFiles(zip).find(([, data]) => fileTitle(data.toString("utf8")) === title)!;
  const pictures = [...file[1].toString("utf8").matchAll(/!\[\]\((?:\.\.?\/)+(attachments\/ink-[^)]+\.svg)\)/g)];
  expect(pictures, `handwriting pictures embedded in the exported ${title}`).toHaveLength(1);
  const svg = zip.get(pictures[0]![1]!)!;
  // The colours of the two strokes and the shape the builder draws (roundTripRichSpec.ts inkValue).
  for (const colour of ["#112233", "#aa5500", "#336699"]) expect(svg.toString("utf8"), `the picture of ${title}`).toContain(colour);
  const embed = `![](media:${createHash("sha1").update(svg).digest("hex").slice(0, 12)})`;
  expect(body.trimEnd().endsWith(embed), `${title} ends with its handwriting picture:\n${body}`).toBe(true);
  const text = body.trimEnd().slice(0, -embed.length).trimEnd();
  return text === "" ? "" : `${text}\n`;
}

/** A finished task's completion time travels as a day (the ✅ of its line): compared by date. One that had none gains the
 *  day it was exported. 何時做 is written under its current key. */
function tasksAsListed(before: TaskSnapshot[], after: TaskSnapshot[]): { want: TaskSnapshot[]; got: TaskSnapshot[] } {
  const dated = new Set(before.filter((t) => t.attributes._task_done_at !== undefined).map((t) => t.title));
  const read = (task: TaskSnapshot): TaskSnapshot => {
    const { _task_done_at: done, ...rest } = task.attributes;
    return { ...task, attributes: done !== undefined && dated.has(task.title) ? { ...rest, _task_done_at: done.slice(0, 10) } : rest };
  };
  return {
    want: before.map((task) => {
      const { _task_due: due, ...rest } = task.attributes;
      return read({ ...task, attributes: due === undefined || rest._task_when !== undefined ? task.attributes : { ...rest, _task_when: due } });
    }),
    got: after.map(read),
  };
}

/** What the first Markdown trip keeps of `before`. The listed losses are taken off `before` only; `after` is compared as it
 *  is, but for: its stored frontmatter and file links (importedBody), an added link label (#2143), the handwriting picture
 *  (required), a tag page imported as a note (expectNotesSurvive), completion times (tasksAsListed) and the tag of a
 *  paragraph's `{name}`. */
export function expectFirstTripKeeps(before: WorldSnapshot, after: WorldSnapshot, zip: Zip): void {
  const want = carriedByMarkdown(before);
  const drawn = new Set(liveNotes(before).filter((n) => NOTE_INK_ATTR in n.attributes).map((n) => n.title));
  const got: WorldSnapshot = {
    ...after,
    notes: after.notes.map((n) => {
      const body = withoutAddedLabels(importedBody(n, zip), zip);
      return { ...n, body: drawn.has(n.title) ? withoutInkPicture(n.title, body, zip) : body };
    }),
  };
  // An import makes the tag a paragraph's `{name}` names, which no note has on it.
  const used = new Set(withAncestors(got.notes.flatMap((n) => n.tags)));
  got.tags = got.tags.filter((t) => used.has(t.path) || !got.notes.some((n) => n.body.includes(`{${t.path}}`)));
  expectNotesSurvive(want, got, zip);
  const tasks = tasksAsListed(want.tasks, got.tasks);
  expect(tasks.got, "tasks").toEqual(tasks.want);
  expect(got.tags, "tags on notes").toEqual(want.tags);
  expect(got.canvases, "canvases").toEqual(want.canvases);
}

/** Run count of a two-round property: `quick` in an ordinary run (each run is several whole workspaces), PROPS_RUNS (at most
 *  100) when the daily or a long run sets it; ROUNDTRIP_RUNS overrides both, as for every round trip. */
export const twiceRuns = (quick: number) => roundTripRuns({ maxRuns: Math.min(Number(process.env.PROPS_RUNS ?? quick), 100) });

/** Export `ws`, import the zip into an empty workspace of its own. */
export async function markdownTrip(from: { ws: string; actor: ActorCtx }): Promise<{ zip: Zip; report: ImportReport; ws: string; actor: ActorCtx }> {
  const zip = await exportMarkdown(from.ws, from.actor);
  const to = await freshWorkspace("rt-trip");
  // A workspace whose notes are all in the trash exports nothing; the import refuses an empty file list.
  const report = zip.size > 0 ? await importFiles(to.ws, to.actor, zipFiles(zip)) : { imported: 0, skipped: 0, conflicts: [] };
  return { zip, report, ...to };
}

/** `imported` came out of an import. One more export → import must change nothing: the workspaces read the same, and so do
 *  the exports of the two. */
export async function expectSecondTripChangesNothing(imported: { ws: string; actor: ActorCtx }): Promise<void> {
  const second = await markdownTrip(imported);
  expect(second.report.skipped, JSON.stringify(second.report.conflicts)).toBe(0);
  expect(await snapshotWorkspace(second.ws), "the workspace after the second trip").toEqual(await snapshotWorkspace(imported.ws));
  expectSameExport(second.zip, await exportMarkdown(second.ws, second.actor));
}
