// Round trip 1: Markdown export → import into an empty workspace, then export
// again (docs/architecture/… none; contract: services/exportZip.ts and
// modules/importers/markdown/note.ts).
//
// fast-check generates realistic workspaces (helpers/roundTripArb.ts), the
// test builds one in a workspace of its own, exports it through
// GET /api/export/markdown.zip, imports the zip into another empty workspace
// through POST /api/import/obsidian, and compares the two (helpers/
// roundTripWorld.ts snapshotWorkspace). Replay a failing world with
// ROUNDTRIP_SEED=<seed> (printed by fast-check).
//
// A test marked `it.fails` pins a loss that exists today and goes red once it
// is fixed, which is the cue to drop the `.fails`.

import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { roundTripRuns, worldSpec, type WorldSpec } from "../helpers/roundTripArb.js";
import { buildWorld, freshWorkspace, snapshotWorkspace } from "../helpers/roundTripWorld.js";
import { createStandaloneTask } from "../../services/standaloneTasks.js";
import { exportMarkdown, fullBackup, importFiles } from "../helpers/roundTripApi.js";
import { danglingAttachments, unportableEntries, danglingLinks, expectNotesSurvive, expectSameExport, fileTitle, liveNotes, noteFiles } from "../helpers/roundTripCompare.js";
import { seedQ } from "../helpers/seedQ.js";
import { zipEntries } from "../helpers/zipEntries.js";
import { MEDIA_DIR } from "../../services/mediaStore.js";
import { LEFT_OUT_FILE } from "../../services/exportLeftOut.js";
import { rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import exportRouter from "../../routes/export.js";
import { workspaceSwitch } from "../helpers/workspaceSwitch.js";
import type { ActorCtx } from "../../types.js";
import { join } from "node:path";
import { fixedCase } from "../helpers/propsConfig.js";
import { hostileWorld } from "../helpers/roundTripHostile.js";
import { expectFirstTripKeeps, expectSecondTripChangesNothing, markdownTrip, twiceRuns } from "../helpers/roundTripTwice.js";


vi.mock("../../db.js", async (original) => {
  const { workspaceSwitch } = await import("../helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});

const enabled = isTestDatabase();

/** Build `spec`, export it, import the zip into an empty workspace. */
async function trip(spec: WorldSpec) {
  const a = await freshWorkspace("rt-a");
  const built = await buildWorld(spec, a);
  const before = await snapshotWorkspace(a.ws);
  const b = await markdownTrip(a);
  const { zip, report } = b;
  const after = await snapshotWorkspace(b.ws);
  return { a, b, built, before, zip, report, after };
}

// An export names a note's file in its `aliases` when the file name is not its title (a `:` or a
// duplicate title): `without` drops that alias the note did not start with.
const valuesOf = (attributes: Record<string, { value: string }>, without: string[] = []) =>
  Object.fromEntries(Object.entries(attributes).filter(([k]) => !without.includes(k)).map(([k, v]) => [k, v.value]));

describe("the generated worlds", () => {
  it("reach every kind of content a round trip must carry", () => {
    const specs = fc.sample(worldSpec({ trashed: true, exotic: true, canvas: true, tagFunctions: true, media: true, linksToTrashed: true }), { numRuns: 150, seed: fixedCase(1, "a reach check of the generator, not a property: one fixed sample") });
    const kinds = new Set(specs.flatMap((s) => s.notes.flatMap((n) => n.blocks.map((b) => b.kind === "link" ? `link:${b.via}` : b.kind))));
    for (const kind of ["paragraph", "heading", "list", "task", "code", "math", "image", "quote", "link:wikilink", "link:node", "embed", "blockLink"]) expect(kinds, kind).toContain(kind);
    expect(specs.some((s) => s.notes.some((n) => n.blocks.some((b) => b.kind === "paragraph" && b.ref)))).toBe(true);
    expect(specs.some((s) => s.notes.some((n) => n.trashed)) && specs.some((s) => s.notes.some((n) => !n.trashed))).toBe(true);
    expect(specs.some((s) => s.tags.some((t) => t.parent !== null))).toBe(true);
    expect(specs.some((s) => s.tags.some((t) => t.functions))).toBe(true);
    expect(specs.some((s) => s.notes.some((n) => n.media))).toBe(true);
    expect(specs.some((s) => s.notes.some((n) => n.attrs.some((a) => a.key.includes(" ") || a.value.includes("\n"))))).toBe(true);
    expect(specs.some((s) => s.canvas && s.canvas.cards.length > 0)).toBe(true);
    expect(specs.some((s) => s.notes.some((n) => n.title.includes("/")))).toBe(true);
  });
});

describe.skipIf(!enabled)("Markdown export → import into an empty workspace", () => {
  it("keeps titles, bodies, tree, tags, attributes, links and block references", async () => {
    await fc.assert(fc.asyncProperty(worldSpec({ trashed: true, media: true, canvas: true, tagFunctions: true }), async (spec) => {
      const { before, zip, report, after } = await trip(spec);
      expect(report.skipped, JSON.stringify(report.conflicts)).toBe(0);

      expectNotesSurvive(before, after, zip);
    }), roundTripRuns());
  }, 300_000);

  // Issue #2143: a title holding a character no file name may hold (vaultPath.ts UNSAFE_NAME_CHARS: `:`, `"`, `\`…) has
  // another file name, so the export writes `[[file|title]]`; the import reads that back as the link it was.
  it.each(["xJ案:x", 'a"b c', "WN得é試E\\wE作 ñgZ"])("a link and an embed to a note titled %j come back as written", async (title) => {
    const spec: WorldSpec = {
      tags: [],
      notes: [
        { title, parent: null, blocks: [{ kind: "paragraph", text: "target", ref: null, tag: null }], tags: [], attrs: [], trashed: false, media: false },
        { title: "from", parent: null, blocks: [{ kind: "link", target: 0, alias: null, via: "wikilink" }], tags: [], attrs: [], trashed: false, media: false },
        { title: "embeds it", parent: null, blocks: [{ kind: "embed", target: 0 }], tags: [], attrs: [], trashed: false, media: false },
      ],
      canvas: null,
    };
    const { before, zip, report, after } = await trip(spec);
    expect(report.skipped, JSON.stringify(report.conflicts)).toBe(0);
    expectNotesSurvive(before, after, zip);
    const body = (of: string) => after.notes.find((n) => n.title === of)!.body;
    expect(body("from")).toContain(`[[${title}]]`);
    expect(body("embeds it")).toContain(`![[${title}]]`);
  }, 300_000);

  // A label of the writer's own that only looks like a title (`[[What|What?]]`): without a file of this import saying
  // that the linked file IS the note so titled, the link stays as written. Rewritten, it would name no note.
  it("a person's own label is kept unless the import itself shows the file is the note so titled", async () => {
    const note = (name: string, title: string, body: string) => ({
      path: `${name}.md`,
      content: `---\ntitle: ${JSON.stringify(title)}\nid: ${randomUUID()}\nupdated_at: "2026-01-02 03:04:05+00"\n---\n\n${body}\n`,
    });
    const own = "[[What|What?]] [[Mr|Mr.]] [[TODO|TODO:]] [[Chapter 2|Chapter?]] [[Gone|Gone?]] [[L 2|L]] [[a b|a:b]]";
    const added = "[[Q A|Q: A]] ![[Q A#Part|q: a]] `[[Q A|Q: A]]`";
    const b = await freshWorkspace("rt-b");
    const report = await importFiles(b.ws, b.actor, [
      note("What", "What", "x"), note("Mr", "Mr", "x"), note("TODO", "TODO", "x"), note("Chapter 2", "Chapter 2", "x"),
      note("L", "L", "x"), note("L 2", "L", "x"), note("a b", "a b", "x"), note("a b 2", "a:b", "x"), note("Q A", "Q: A", "x"),
      note("from", "from", `${own}\n\n${added}`),
    ]);
    expect(report.skipped, JSON.stringify(report.conflicts)).toBe(0);
    const from = (await snapshotWorkspace(b.ws)).notes.find((n) => n.title === "from")!;
    expect(from.body).toContain(own);
    expect(from.body).toContain("[[Q: A]] ![[q: a#Part]] `[[Q A|Q: A]]`");
  }, 120_000);

  // FINDING (issue #3682): the export writes a link to a title no file can be named by with a bare `|`, also inside a table,
  // where it splits the cell. Turns red when fixed.
  itFailsBecause(/the bar of the link in the table: .*expected false to be true/)("FINDING table-link-pipe: a link in a table to a note whose title no file can have keeps its cell", async () => {
    const spec: WorldSpec = {
      tags: [],
      notes: [
        { title: "週一:計畫", parent: null, blocks: [], tags: [], attrs: [], trashed: false, media: false },
        { title: "CON", parent: null, blocks: [], tags: [], attrs: [], trashed: false, media: false },
        // With a label, without one, and to a Windows reserved name (its file is `CON note`).
        { title: "from", parent: null, blocks: [{ kind: "raw", markdown: "| 連結 | 重要 |\n| --- | --- |\n| [[週一:計畫\\|看]] | 不能不見 |\n| [[週一:計畫]] | 沒別名 |\n| [[CON\\|看]] | 保留名 |" }], tags: [], attrs: [], trashed: false, media: false },
      ],
      canvas: null,
    };
    const { report, after } = await trip(spec);
    expect(report.skipped, JSON.stringify(report.conflicts)).toBe(0);
    const rows = after.notes.find((n) => n.title === "from")!.body.split("\n").slice(2, 5);
    for (const row of rows) expect(row.includes("\\|"), `the bar of the link in the table: ${row}`).toBe(true);
  }, 300_000);

  it("a second export equals the first, apart from the id and updated_at lines", async () => {
    await fc.assert(fc.asyncProperty(worldSpec({ trashed: true, media: true }), async (spec) => {
      const { b, zip } = await trip(spec);
      const again = await exportMarkdown(b.ws, b.actor);
      expectSameExport(zip, again);
    }), roundTripRuns());
  }, 300_000);

  // A tag page with no text is not written (its tag travels in each note's
  // frontmatter): the import would make it a plain note titled like the tag,
  // and a second export would hold both `tag-x.md` and `x.md`.
  it("an empty tag page is not exported, so the workspace gains no notes", async () => {
    await fc.assert(fc.asyncProperty(worldSpec({ maxNotes: 3 }).filter((s) => s.tags.length > 0), async (spec) => {
      const { before, after } = await trip(spec);
      expect(after.notes.map((n) => n.title).sort()).toEqual(liveNotes(before).map((n) => n.title).sort());
    }), roundTripRuns({ maxRuns: 4 }));
  }, 300_000);

  // KNOWN: review #10 — fix/a2-structure-import-backup. exportedNoteFile
  // leaves out an attribute whose key is outside the key grammar ("Due Date",
  // a colon, an emoji) and one whose value has a newline, and says nothing.
  it("KNOWN #10 (fix/a2-structure-import-backup): attributes with odd keys or multi-line values survive", async () => {
    const hasExotic = (s: WorldSpec) => s.notes.some((n) => !n.trashed && n.attrs.some((a) => !/^[\p{L}_][\p{L}\p{M}\p{N}_-]*$/u.test(a.key) || a.value.includes("\n")));
    await fc.assert(fc.asyncProperty(worldSpec({ maxNotes: 3, exotic: true }).filter(hasExotic), async (spec) => {
      const { before, after } = await trip(spec);
      for (const want of liveNotes(before)) {
        const got = after.notes.find((n) => n.title === want.title)!;
        expect(valuesOf(got.attributes, "aliases" in want.attributes ? [] : ["aliases"]), `attributes of ${want.title}`).toEqual(valuesOf(want.attributes));
      }
    }), roundTripRuns({ maxRuns: 4 }));
  }, 300_000);

  // KNOWN: review #23 — fix/a2-structure-import-backup. A note link to a note
  // the export leaves out (one in the trash) is written as `./<uuid>.md`, a
  // file that is not in the archive.
  it("KNOWN #23 (fix/a2-structure-import-backup): no exported link points at a file that is not in the archive", async () => {
    const linksToTrashed = (s: WorldSpec) => s.notes.some((n) => !n.trashed && n.blocks.some((b) => b.kind === "link" && b.via === "node" && s.notes[b.target]!.trashed));
    await fc.assert(fc.asyncProperty(worldSpec({ maxNotes: 4, trashed: true, linksToTrashed: true }).filter(linksToTrashed), async (spec) => {
      const a = await freshWorkspace("rt-a");
      await buildWorld(spec, a);
      expect(danglingLinks(await exportMarkdown(a.ws, a.actor))).toEqual([]);
    }), roundTripRuns({ maxRuns: 4 }));
  }, 300_000);

  // KNOWN: review #23 — fix/a2-structure-import-backup. fullTagPath stops at
  // a deleted ancestor, so a tag under one is exported with a shorter path and
  // comes back as a root tag.
  it("KNOWN #23 (fix/a2-structure-import-backup): a tag under a deleted tag keeps its full path", async () => {
    const a = await freshWorkspace("rt-a");
    const spec: WorldSpec = {
      tags: [{ name: "projects", parent: null, functions: false }, { name: "school", parent: 0, functions: false }, { name: "algorithms", parent: 1, functions: false }],
      notes: [{ title: "Sorting", parent: null, blocks: [], tags: [2], attrs: [], trashed: false, media: false }], canvas: null,
    };
    const built = await buildWorld(spec, a);
    // The middle tag is deleted (merged away, or removed by a person).
    await seedQ(`UPDATE content_nodes SET deleted_at = now() WHERE id = $1`, [built.tagIds[1]]);
    const zip = await exportMarkdown(a.ws, a.actor);
    const file = noteFiles(zip).find(([, data]) => fileTitle(data.toString("utf8")) === "Sorting")![1].toString("utf8");
    expect(file).toContain("projects/school/algorithms");
  }, 120_000);

  // The export leaves some of the workspace out on purpose (notes in the
  // trash, canvases, a tag's fields and colour), which is fine, but says
  // nothing about it: the archive holds the notes and their attachments and
  // no other entry. The contract asked for: what is left out is reported.
  it("the export reports what it leaves out (trash, canvases, tag functions)", async () => {
    const leavesSomethingOut = (s: WorldSpec) => s.notes.some((n) => n.trashed) || (s.canvas?.cards.length ?? 0) > 0 || s.tags.some((t) => t.functions);
    await fc.assert(fc.asyncProperty(worldSpec({ maxNotes: 4, trashed: true, canvas: true, tagFunctions: true }).filter(leavesSomethingOut), async (spec) => {
      const a = await freshWorkspace("rt-a");
      await buildWorld(spec, a);
      const zip = await exportMarkdown(a.ws, a.actor);
      const other = [...zip.keys()].filter((name) => !name.endsWith(".md") && !name.startsWith("attachments/"));
      expect(other, "an entry that lists what was left out").not.toEqual([]);
    }), roundTripRuns({ maxRuns: 4 }));
  }, 300_000);

  // Scan 14 #9. A link becomes `./attachments/<file>` only when the file is in the archive; one whose file is gone from
  // the disk keeps its address and is counted in the left-out report. Any subset of the media files may be missing.
  it("no exported link points at an attachment that is not in the archive, and the missing ones are reported", async () => {
    const hasMedia = (s: WorldSpec) => s.notes.some((n) => n.media && !n.trashed);
    await fc.assert(fc.asyncProperty(
      worldSpec({ maxNotes: 4, trashed: true, media: true }).filter(hasMedia), fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }),
      async (spec, lose) => {
        const a = await freshWorkspace("rt-a");
        const built = await buildWorld(spec, a);
        const lost = [...built.mediaFiles].filter(([index]) => lose[index % lose.length] && !spec.notes[index]!.trashed);
        for (const [, file] of lost) rmSync(join(MEDIA_DIR, file), { force: true });
        const zip = await exportMarkdown(a.ws, a.actor);
        expect(danglingAttachments(zip)).toEqual([]);
        if (lost.length > 0) expect(zip.get(LEFT_OUT_FILE["zh-TW"])?.toString("utf8") ?? "", "the left-out report names the lost attachments").toContain("沒有附上的附件");
      },
    ), roundTripRuns({ maxRuns: 6 }));
  }, 300_000);

  it("a note whose image file is gone keeps the image's original address (fixed case)", async () => {
    const a = await freshWorkspace("rt-a");
    const built = await buildWorld({ tags: [], canvas: null, notes: [{ title: "Pic", parent: null, blocks: [], tags: [], attrs: [], trashed: false, media: true }] }, a);
    const file = built.mediaFiles.get(0)!;
    rmSync(join(MEDIA_DIR, file), { force: true });
    const zip = await exportMarkdown(a.ws, a.actor);
    const text = noteFiles(zip).map(([, data]) => data.toString("utf8")).join("\n");
    expect(text).toContain(`/api/media/${file}`);
    expect(text).not.toContain(`attachments/${file}`);
    expect(zip.get(LEFT_OUT_FILE["zh-TW"])?.toString("utf8")).toContain("沒有附上的附件");
  }, 120_000);

  // Scan 14 #12, #14. Every entry of an export can be unzipped on any system: a task's note file name is cut like a
  // note's (200 bytes), and trashed notes whose titles differ only in case do not share a `.trash/` name.
  it("every export entry name is at most 255 bytes and unique apart from case", async () => {
    await fc.assert(fc.asyncProperty(
      worldSpec({ maxNotes: 4, trashed: true, standaloneTasks: 3 }), fc.array(fc.integer({ min: 0, max: 150 }), { minLength: 3, maxLength: 3 }),
      async (base, extra) => {
        const spec: WorldSpec = {
          ...base,
          notes: base.notes.map((n, i) => (n.trashed ? { ...n, title: i % 2 ? "Note" : "note" } : n)),
          tasks: (base.tasks ?? []).map((t, i) => ({ ...t, title: `${t.title}${"任".repeat(extra[i % extra.length]!)}`, body: t.body.length ? t.body : ["內文"] })),
        };
        const a = await freshWorkspace("rt-a");
        await buildWorld(spec, a);
        expect(unportableEntries(await exportMarkdown(a.ws, a.actor)), "markdown export").toEqual([]);
        expect(unportableEntries(zipEntries(await fullBackup(a.ws, a.actor))), "full backup").toEqual([]);
      },
    ), roundTripRuns({ maxRuns: 8 }));
  }, 300_000);

  it("a task with a 100-character title keeps a file name a disk accepts (fixed case)", async () => {
    const a = await freshWorkspace("rt-a");
    await buildWorld({ tags: [], canvas: null, notes: [], tasks: [{ title: "任".repeat(100), status: "todo", when: null, whenKey: "_task_when", deadline: null, recur: null, recurMode: null, evening: false, someday: false, remindAt: null, trashed: false, body: ["內文"] }] } as WorldSpec, a);
    const zip = await exportMarkdown(a.ws, a.actor);
    expect([...zip.keys()].some((name) => name.startsWith("任務/任")), "the task note is written").toBe(true);
    expect(unportableEntries(zip)).toEqual([]);
  }, 120_000);

  it("trashed notes titled Note and note get different .trash names (fixed case)", async () => {
    const trashed = (title: string) => ({ title, parent: null, blocks: [], tags: [], attrs: [], trashed: true, media: false });
    const a = await freshWorkspace("rt-a");
    await buildWorld({ tags: [], canvas: null, notes: [trashed("Note"), trashed("note")] }, a);
    expect(unportableEntries(zipEntries(await fullBackup(a.ws, a.actor)))).toEqual([]);
  }, 120_000);

  // Scan 14 #22. `?lang=en` names the task list and the left-out file in English, for any world; the download is no-store.
  it("an English export holds no Chinese-named task list or left-out file", async () => {
    await fc.assert(fc.asyncProperty(worldSpec({ maxNotes: 3, trashed: true, standaloneTasks: 2 }), async (spec) => {
      const a = await freshWorkspace("rt-a");
      await buildWorld(spec, a);
      const zip = await exportMarkdown(a.ws, a.actor, { lang: "en" });
      expect([...zip.keys()].filter((name) => name.startsWith("任務/") || name === LEFT_OUT_FILE["zh-TW"])).toEqual([]);
    }), roundTripRuns({ maxRuns: 5 }));
  }, 300_000);

  it("the Markdown download is not cached (fixed case)", async () => {
    const a = await freshWorkspace("rt-a");
    workspaceSwitch.ws = a.ws;
    const hono = new Hono<{ Variables: { actor: ActorCtx } }>();
    hono.use("*", async (c, next) => { c.set("actor", a.actor); await next(); });
    hono.route("/api/export", exportRouter);
    const res = await hono.request("/api/export/markdown.zip");
    expect(res.headers.get("cache-control")).toBe("no-store");
    await res.arrayBuffer();
  }, 120_000);
});

// A second trip must change nothing: the first may lose only what helpers/exportKinds.ts lists, and the workspace it made goes
// out and comes back exactly as it is (helpers/roundTripTwice.ts).
describe.skipIf(!enabled)("Markdown export → import, twice", () => {
  it("awkward notes keep everything but the listed losses, and the second trip changes nothing", async () => {
    await fc.assert(fc.asyncProperty(hostileWorld({ maxNotes: 3, trashed: true, media: true, standaloneTasks: 2, ink: true, canvas: true, tagFunctions: true }), async (spec) => {
      const a = await freshWorkspace("rt-twice-a");
      await buildWorld(spec, a);
      const before = await snapshotWorkspace(a.ws);
      const b = await markdownTrip(a);
      expect(b.report.skipped, JSON.stringify(b.report.conflicts)).toBe(0);
      expectFirstTripKeeps(before, await snapshotWorkspace(b.ws), b.zip);
      await expectSecondTripChangesNothing(b);
    }), twiceRuns(3));
  }, 600_000);

  it("a finished task keeps the day it was done (fixed case)", async () => {
    const a = await freshWorkspace("rt-twice-done");
    await createStandaloneTask({ actor: a.actor, workspaceId: a.ws, title: "交報告", fields: { _task_status: "done", _task_done_at: "2025-03-04T10:30:00.000Z" }, uiContext: "test.roundtrip" });
    const b = await markdownTrip(await markdownTrip(a));
    const [task] = (await snapshotWorkspace(b.ws)).tasks;
    expect(task!.attributes._task_done_at?.slice(0, 10)).toBe("2025-03-04");
  }, 120_000);

  /** One note `T` (plus `tags`) through one Markdown trip: the workspace before and after. */
  async function oneNoteTrip(body: string, tags: WorldSpec["tags"] = [], carried: number[] = []) {
    const a = await freshWorkspace("rt-twice-pin");
    const spec: WorldSpec = { tags, canvas: null, notes: [{ title: "T", parent: null, blocks: body ? [{ kind: "raw", markdown: body }] : [], tags: carried, attrs: [], trashed: false, media: false }] };
    const built = await buildWorld(spec, a);
    const trip = async () => ({ before: await snapshotWorkspace(a.ws), after: await snapshotWorkspace((await markdownTrip(a)).ws) });
    return { built, trip };
  }

  // FINDING (issue #3579): a `---` block a person typed at the start of a note is read as frontmatter, and the export writes its
  // own `title:` and `tags:` over what they wrote; an empty one (two rules) goes away altogether. Turn red when fixed.
  itFailsBecause(/the typed frontmatter keys: expected \{\} to deeply equal \{ tags: /)("FINDING leading-frontmatter: `tags:` typed in a leading block comes back", async () => {
    const { before, after } = await (await oneNoteTrip("---\ntags: [x]\n---\n\nbody")).trip();
    expect(valuesOf(after.notes[0]!.attributes), "the typed frontmatter keys").toEqual(valuesOf(before.notes[0]!.attributes));
  }, 120_000);

  itFailsBecause(/the typed frontmatter keys: expected \{\} to deeply equal \{ title: /)("FINDING leading-frontmatter-title: `title:` typed in a leading block comes back", async () => {
    const { before, after } = await (await oneNoteTrip("---\ntitle: 舊標題\n---\n\nbody")).trip();
    expect(valuesOf(after.notes[0]!.attributes), "the typed frontmatter keys").toEqual(valuesOf(before.notes[0]!.attributes));
  }, 120_000);

  itFailsBecause(/the typed body: expected 'text\\n' to be '---/)("FINDING leading-rules: two rules at the start of a note come back", async () => {
    const { before, after } = await (await oneNoteTrip("---\n\n---\n\ntext")).trip();
    expect(after.notes[0]!.body, "the typed body").toBe(before.notes[0]!.body);
  }, 120_000);

  // FINDING (issue #3580): what a Markdown trip loses of a tag and helpers/exportKinds.ts has no row for (the archive's
  // left-out report does speak of colours and descriptions). Turn red when the export carries it.
  const redTag: WorldSpec["tags"] = [{ name: "red", parent: null, functions: true }];
  itFailsBecause(/the tag's colour: expected '#888888' to be '#ff0000'/)("FINDING tag-colour: a tag keeps the colour a person gave it", async () => {
    const { built, trip } = await oneNoteTrip("", redTag, [0]);
    await seedQ(`UPDATE content_nodes SET tag_color = '#ff0000' WHERE id = $1`, [built.tagIds[0]]);
    const { after } = await trip();
    expect(after.tags[0]!.color, "the tag's colour").toBe("#ff0000");
  }, 120_000);

  itFailsBecause(/the tag's description: expected null to be 'functions of red'/)("FINDING tag-schema-description: a tag keeps its description", async () => {
    const { after } = await (await oneNoteTrip("", redTag, [0])).trip();
    expect(after.tags[0]!.description, "the tag's description").toBe("functions of red");
  }, 120_000);

  itFailsBecause(/the unused tag: expected \[\] to deeply equal \[ 'red' \]/)("FINDING unused-tag: a tag no note has on it comes back", async () => {
    const { after } = await (await oneNoteTrip("", redTag)).trip();
    expect(after.tags.map((t) => t.path), "the unused tag").toEqual(["red"]);
  }, 120_000);
});
