import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
// "Data can always be taken out" (docs/decisions/product-principles.md), kept as a test: every kind of content a note can hold is
// created through the real API, every export the product offers is run, and each (kind, export) cell of helpers/exportKinds.ts is
// held to its word — present (and, for the full backup, back after a restore), or a loss the list admits to, or a pinned finding.
// A loss on the list must really be absent, so the list cannot go stale; the probes are shown to fail on an export that lacks the content.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { q, getWorkspaceId } from "../db.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
import { apiOnError } from "../httpError.js";
import backupRouter from "../routes/backup.js";
import exportRouter from "../routes/export.js";
import nodesRouter from "../routes/nodes.js";
import tagsRouter from "../routes/tags.js";
import edgesRouter from "../routes/edges.js";
import reviewRouter from "../modules/review/routes.js";
import { storeMedia } from "../services/media.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { applyAndWait } from "./helpers/restoreJob.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { noteViewsOf } from "./helpers/noteViews.js";
import { zipEntries } from "./helpers/zipEntries.js";
import { CONTENT_KINDS, EXPORTS, EXPORT_LABEL, type ExportName, type Verdict } from "./helpers/exportKinds.js";
import { encodeInk, type InkDocument } from "@onden/markdown/ink";
import { excerptBlock } from "@onden/markdown";

registerShippedModules();

/** What an export produced: the text of every file (and its name), and the raw files. */
export type Haystack = { text: string; files: Map<string, Buffer> };
type Probe = (h: Haystack) => boolean;

const hay = (files: Map<string, Buffer>): Haystack => {
  const parts: string[] = [];
  for (const [name, data] of files) {
    parts.push(name);
    const text = data.toString("utf8");
    parts.push(text);
    // A sidecar is JSON: its strings (a stroke document, a position) are what a person's data is, unescaped.
    if (name.endsWith(".json")) {
      try { JSON.parse(text, (_k, v) => { if (typeof v === "string") parts.push(v); return v; }); } catch { /* not JSON after all */ }
    }
  }
  return { text: parts.join("\n"), files };
};
const textHay = (text: string): Haystack => ({ text, files: new Map() });
const contains = (needle: string): Probe => (h) => h.text.includes(needle);

const drawing = (token: string): InkDocument => ({
  version: 1, erased: {}, page: { width: 1000 },
  strokes: [{ id: token, color: "#d33", size: 4, toolId: "pen", points: [[10, 40], [70, 90], [130, 60], [190, 140]] }],
});

describe.skipIf(!isTestDatabase())("every kind of content can be taken out by every export", () => {
  const stamp = randomUUID().replace(/-/g, "").slice(0, 8);
  const tok = (name: string) => `${name}${stamp}`;
  let ws = "";
  let solo: ActorCtx;
  let spaceA = "";
  let spaceB = "";
  let kitchenId = "";
  let imageName = "";
  const probes: Record<string, Probe> = {};
  const outputs = {} as Record<ExportName, Haystack>;
  let restored = "";
  let restoredReviewCard = false;
  /** A tag belongs to the workspace, so a restore beside the original only finds it again: its definition is read back from a restore into an empty workspace. */
  let restoredElsewhere: Haystack = { text: "", files: new Map() };

  function app() {
    const hono = new Hono<{ Variables: { actor: ActorCtx } }>();
    hono.onError(apiOnError);
    hono.use("*", async (c, next) => { c.set("actor", solo); await next(); });
    hono.route("/api/backup", backupRouter);
    hono.route("/api/export", exportRouter);
    hono.route("/api/nodes", nodesRouter);
    hono.route("/api/tags", tagsRouter);
    hono.route("/api/edges", edgesRouter);
    hono.route("/api/review", reviewRouter);
    return hono;
  }
  const send = (url: string, method: string, body?: unknown) =>
    app().request(url, body === undefined ? { method } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const ok = async (res: Response, status = 200) => { expect(res.status, await res.clone().text()).toBeLessThan(300); expect(res.status).toBeGreaterThanOrEqual(status - 1); return res; };
  const create = async (title: string, markdown: string) => ((await (await ok(await send("/api/nodes", "POST", { title, markdown, space_id: spaceA }))).json()) as { id: string }).id;
  const putAttribute = async (id: string, key: string, value: string) => { await ok(await send(`/api/nodes/${id}/attributes/${key}`, "PUT", { value })); };
  const download = async (url: string) => zipEntries(Buffer.from(await (await ok(await app().request(url))).arrayBuffer()));

  beforeAll(async () => {
    ownWorkspace = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Export completeness', $1) RETURNING id::text`, [`export-all-${randomUUID()}`])).rows[0]!.id;
    ws = await getWorkspaceId();
    solo = await persistActor(ws, { id: "", name: `Solo ${stamp}`, type: "human", role: "editor" });
    await setWorkspaceOwner(ws, solo.id);
    spaceA = await makeSpace(ws, `A ${stamp}`, [{ id: solo.id, permission: "edit" }]);
    spaceB = await makeSpace(ws, `B ${stamp}`, [{ id: solo.id, permission: "edit" }]);

    const png = await sharp({ create: { width: 5, height: 5, channels: 3, background: { r: 200, g: 30, b: 90 } } }).png().toBuffer();
    const stored = await storeMedia(png, ".png", { actor: solo, workspaceId: ws, origin: "upload" });
    if (!stored.ok) throw new Error(`media: ${stored.reason}`);
    imageName = stored.filename;

    const targetTitle = tok("Target");
    const target = await create(targetTitle, `Target body.\n`);
    const kitchenTitle = tok("Kitchen");
    const blockId = `k${stamp}`;
    const body = [
      `${tok("BODYTEXT")} is a paragraph.`,
      ``,
      `A link to [[${targetTitle}]] and an embed:`,
      ``,
      `![[${targetTitle}]]`,
      ``,
      `Formula $$E = mc^{${tok("MATH")}}$$ in the text.`,
      ``,
      `| head | ${tok("TABLE")} |`,
      `| --- | --- |`,
      `| a | b |`,
      ``,
      `A paragraph with a block id. ^${blockId}`,
      ``,
      excerptBlock({ exact: tok("EXCERPT"), prefix: "see" }, { title: "A source", url: "https://example.org/a", feed: "Feed" }),
      ``,
      `- [ ] ${tok("TASK")} {task}`,
      ``,
      `![](/api/media/${imageName})`,
      ``,
    ].join("\n");
    // A first text that a later save replaces: the earlier version is what "version history" holds.
    kitchenId = await create(kitchenTitle, `${tok("OLDVERSION")} first draft.\n`);
    await ok(await send(`/api/nodes/${kitchenId}`, "PATCH", { markdown: body }));

    const tagName = tok("tag");
    const tag = (await (await ok(await send("/api/tags", "POST", { name: tagName }))).json()) as { id: string };
    await ok(await send(`/api/nodes/${kitchenId}/tags/${tag.id}`, "PUT"));
    // What the tag itself holds: a field, a view, and a description that was saved twice (the first text is a version).
    await ok(await send(`/api/tags/${tag.id}/schema`, "PATCH", { fields: [{ name: tok("TAGFIELD"), type: "text" }] }));
    await ok(await send(`/api/tags/${tag.id}/views`, "POST", { name: tok("TAGVIEW") }), 201);
    await ok(await send(`/api/nodes/${tag.id}`, "PATCH", { markdown: `${tok("OLDTAGDESC")} first.\n` }));
    await ok(await send(`/api/nodes/${tag.id}`, "PATCH", { markdown: `${tok("TAGDESC")} second.\n` }));
    await putAttribute(kitchenId, "x_note_attr", tok("ATTR"));
    await ok(await send("/api/edges", "POST", { source_node_id: kitchenId, target_node_id: target, edge_type: "x_cites" }));
    const ink = encodeInk(drawing(tok("stroke")));
    await putAttribute(kitchenId, "ink_data", ink);
    await ok(await send(`/api/nodes/${kitchenId}/position`, "PUT", { surface: "graph", x: 7771.5, y: 8882.5 }));
    await putAttribute(kitchenId, "slides_data", JSON.stringify({ v: 1, theme: "site", layouts: { [`p:${tok("SLIDE")}`]: "quote" } }));
    await putAttribute(kitchenId, "note_pages", JSON.stringify({ version: 1, runs: [{ id: "b1", kind: "blank" }, { id: "r1", kind: "pdf", file: `/api/media/${tok("PDF")}.pdf`, from: 1, to: null }] }));
    await ok(await send(`/api/review/cards/${kitchenId}`, "PUT"));
    const trashed = await create(tok("Trashed"), "gone.\n");
    await ok(await send(`/api/nodes/${trashed}`, "DELETE"));

    // What each kind looks like in an export. Zips carry files; a single note's Markdown is one string.
    Object.assign(probes, {
      title: contains(kitchenTitle),
      body: contains(tok("BODYTEXT")),
      tag: contains(tagName),
      attribute: contains(tok("ATTR")),
      task: contains(tok("TASK")),
      link: (h: Haystack) => new RegExp(`\\[\\[${targetTitle}\\]\\]|\\]\\([^)]*${targetTitle}[^)]*\\)`).test(h.text),
      edge: contains("x_cites"),
      image: (h: Haystack) => h.files.has(`attachments/${imageName}`) && h.files.get(`attachments/${imageName}`)!.length > 0,
      ink: contains(ink),
      position: contains("7771.5"),
      slides: contains(tok("SLIDE")),
      reviewCard: (h: Haystack) => /"review_card":\s*true/.test(h.text),
      pdfPages: contains(tok("PDF")),
      math: contains(tok("MATH")),
      table: contains(tok("TABLE")),
      embed: contains(`![[${targetTitle}]]`),
      blockId: contains(`^${blockId}`),
      excerpt: contains(tok("EXCERPT")),
      version: contains(tok("OLDVERSION")),
      tagField: contains(tok("TAGFIELD")),
      tagView: contains(tok("TAGVIEW")),
      tagDescription: contains(tok("TAGDESC")),
      tagDescriptionVersion: contains(tok("OLDTAGDESC")),
      trashedNote: contains(tok("Trashed")),
    });

    const current = (await q<{ title: string; markdown: string }>(`SELECT title, markdown FROM content_nodes WHERE id = $1`, [kitchenId])).rows[0]!;
    const single = (await (await ok(await send(`/api/nodes/${kitchenId}/export-preview`, "POST", { title: current.title, markdown: current.markdown, format: "markdown" }))).json()) as { markdown: string };
    outputs.singleNote = textHay(single.markdown);
    outputs.markdownZip = hay(await download("/api/export/markdown.zip"));
    const fullFiles = await download("/api/backup/full.zip");
    outputs.fullBackup = hay(fullFiles);
    outputs.backupWithHistory = hay(await download("/api/backup/full.zip?history=1"));

    // The full backup is only a promise if it comes back: restore it beside the original and read the copy.
    const zip = Buffer.from(await (await ok(await app().request("/api/backup/full.zip"))).arrayBuffer());
    const up = await app().request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
    const uploadId = ((await up.json()) as { upload_id: string }).upload_id;
    const done = await applyAndWait(app(), uploadId, spaceB, "empty");
    expect(done.status, await done.clone().text()).toBe(200);
    const views = [...(await noteViewsOf(ws)).values()].filter((v) => v.space === `B ${stamp}`);
    restored = hay(new Map([["restored.json", Buffer.from(JSON.stringify(views))]])).text;
    restoredReviewCard = ((await q(`SELECT 1 FROM content_nodes n WHERE n.space_id = $1 AND n.title = $2 AND EXISTS (SELECT 1 FROM function_refs f WHERE f.holder_node_id = n.id AND f.function_id = 'review')`, [spaceB, kitchenTitle])).rowCount ?? 0) > 0;

    const mainWorkspace = ownWorkspace;
    const mainActor = solo;
    ownWorkspace = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Export completeness restore', $1) RETURNING id::text`, [`export-all-restore-${randomUUID()}`])).rows[0]!.id;
    const ws2 = await getWorkspaceId();
    solo = await persistActor(ws2, { id: "", name: `Solo2 ${stamp}`, type: "human", role: "editor" });
    await setWorkspaceOwner(ws2, solo.id);
    const spaceC = await makeSpace(ws2, `C ${stamp}`, [{ id: solo.id, permission: "edit" }]);
    const up2 = await app().request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
    const done2 = await applyAndWait(app(), ((await up2.json()) as { upload_id: string }).upload_id, spaceC, "empty");
    expect(done2.status, await done2.clone().text()).toBe(200);
    restoredElsewhere = hay(await download("/api/backup/full.zip"));
    ownWorkspace = mainWorkspace;
    solo = mainActor;
  });

  /** After a restore: does the copy in space B hold the kind? (Most kinds are read off the note as the app would show it.) */
  const survivesRestore = (kind: string): boolean => {
    switch (kind) {
      case "reviewCard": return restoredReviewCard;
      case "image": return restored.includes(`/api/media/`);
      case "edge": return restored.includes("x_cites");
      case "link": return restored.includes(tok("Target"));
      case "position": return restored.includes("7771.5");
      case "version": return false;
      case "tagField": case "tagView": case "tagDescription": return probes[kind]!(restoredElsewhere);
      default: return probes[kind]!({ text: restored, files: new Map() });
    }
  };

  const cells = Object.entries(CONTENT_KINDS).flatMap(([kind, row]) => EXPORTS.map((exp) => ({ kind, exp, label: row.label, verdict: row.verdicts[exp] as Verdict })));
  describe.each(EXPORTS)("%s", (exp) => {
    it("is named in the table for every kind", () => {
      expect(Object.keys(CONTENT_KINDS).sort()).toEqual(Object.keys(probes).sort());
      expect(EXPORT_LABEL[exp]).toBeTruthy();
    });
    for (const { kind, label, verdict } of cells.filter((c) => c.exp === exp)) {
      const hold = () => {
        const found = probes[kind]!(outputs[exp]);
        if (typeof verdict === "object" && "lost" in verdict) {
          // A loss the list admits to must be real: if the export carries the content after all, the entry has to go.
          expect(found, `${label} is in ${exp} after all: remove it from the known losses (helpers/exportKinds.ts)`).toBe(false);
          return;
        }
        expect(found, `${label} is missing from ${exp}`).toBe(true);
        if (exp === "fullBackup") expect(survivesRestore(kind), `${label} does not come back after restoring the full backup`).toBe(true);
      };
      if (typeof verdict === "object" && "broken" in verdict) itFailsBecause(/a block id \(\^id\) does not come back after restoring the full backup/)(`${label}: ${verdict.broken}`, hold);
      else it(`${label}: ${typeof verdict === "string" ? "is in the output" : `is a known loss (${verdict.lost})`}`, hold);
    }
  });

  it("every kind of content a note can hold is in every export, or is a named loss", () => {
    const missing: string[] = [];
    for (const [kind, row] of Object.entries(CONTENT_KINDS)) {
      for (const exp of EXPORTS) {
        const verdict = row.verdicts[exp];
        if (typeof verdict === "object" && "broken" in verdict) continue; // pinned with it.fails above
        const found = probes[kind]!(outputs[exp]);
        const lostOnPurpose = typeof verdict === "object" && "lost" in verdict;
        if (found === lostOnPurpose) missing.push(`${kind}|${exp}`);
        if (!lostOnPurpose && exp === "fullBackup" && !survivesRestore(kind)) missing.push(`${kind}|${exp} (restore)`);
      }
    }
    expect(missing).toEqual([]);
  });

  // Negative controls: the probes fail on exports that do not hold the content, so a green cell means something.
  it("every probe fails on an empty output", () => {
    for (const [kind, probe] of Object.entries(probes)) expect(probe(textHay("")), kind).toBe(false);
  });
  it("every probe fails on a real export of a note that holds none of it", async () => {
    const plain = await create(tok("Plain"), "just words\n");
    const res = (await (await ok(await send(`/api/nodes/${plain}/export-preview`, "POST", { title: tok("Plain"), markdown: "just words\n", format: "markdown" }))).json()) as { markdown: string };
    const found = Object.entries(probes).filter(([, probe]) => probe(textHay(res.markdown))).map(([kind]) => kind);
    expect(found).toEqual([]);
  });
  it("a probe passes on an export that holds the content (the check is not vacuous)", () => {
    for (const kind of Object.keys(probes)) {
      const present = EXPORTS.some((e) => probes[kind]!(outputs[e]));
      expect(present, `${kind} is in no export at all`).toBe(true);
    }
  });
});
