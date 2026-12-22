// One case per process against the built frontend and backend. Use a fixed
// snapshot and, for attachments, an isolated in-memory database.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { defaultDesign } from "@onden/site";

const [variant, count = "1000", previous] = process.argv.slice(2);
const n = Number(count);
const depth = Number(previous ?? 0);
assert(Number.isInteger(depth) && depth >= 0 && depth <= 19, "use 0 to 19 previous editions");
assert(["flat", "title", "slug", "groups", "pairs"].includes(variant), "choose flat, title, slug, groups or pairs");
assert(Number.isInteger(n) && n >= 20 && n <= 1000 && n % 20 === 0, "use 20 to 1000 notes in multiples of 20");
const group = variant === "groups" ? 20 : variant === "pairs" ? 2 : 1;
// Stable, distinct identifiers so repeated builds compress the same data.
const digest = i => createHash("sha256").update(String(i)).digest("hex");
const id = i => digest(i).slice(0, 32).replace(/(.{8})(.{4}).(.{3}).(.{3})(.{12})/, "$1-$2-4$3-8$4-$5");
const stamp = "2026-12-01T00:00:00Z";
const nodes = Array.from({ length: n }, (_, i) => ({
  id: id(i), parent_id: i % group ? id(i - i % group) : null,
  title: `課堂筆記第${i}篇` + (variant === "title" ? "：作業系統與記憶體管理的觀念整理及課後練習" : ""),
  slug: `lesson-${i}` + (variant === "slug" ? "-" + digest(i + n).slice(0, 40) : ""),
  node_type: "content", markdown: "內文", created_at: stamp, updated_at: stamp,
}));
// An explicit count also verifies the zero-attachment control from the ZIP.
const attachments = process.env.SITE_ZIP_ATTACHMENTS === undefined ? null
  : (await import("./site-attachments.mjs")).attachments(nodes, Number(process.env.SITE_ZIP_ATTACHMENTS));
const design = defaultDesign();
design.reading.space = true;
// Only the live snapshot carries the release selector.
const releases = Array.from({ length: depth + 1 }, (_, i) => ({
  id: i ? id(-i) : undefined, at: new Date(Date.parse(stamp) - i * 86400000).toISOString(),
}));
const versions = new Map(releases.slice(1).map(({ id, at }) => [`/api/site?edition=${id}`, at]));
const snapshot = nodes => JSON.stringify({ title: "筆記", home_node_id: null, payload: {
  nodes, edges: [], presentation: { design, site: { locale: "zh-TW" }, time_zone: "Asia/Taipei" },
} });

// Omit the third argument to reproduce the original fixture without release metadata.
const live = snapshot(previous !== undefined ? nodes.map(node => ({ ...node, releases })) : nodes);
const root = await mkdtemp(join(process.env.SITE_ZIP_ROOT || tmpdir(), "onden-zip-"));
const tree = join(root, "tree");
const server = createServer((req, res) => {
  const at = versions.get(req.url);
  if (req.url !== "/api/site" && !at) return handler(req, res);
  const etag = `"${at ?? "fixture"}"`;
  if (req.headers["if-none-match"] === etag) return res.writeHead(304).end();
  // Stamp only the prose so historical players still reference their recording.
  const data = at ? snapshot(nodes.map(node => ({
    ...node, markdown: node.markdown.replace("內文", `內文 ${at} ${node.slug}。`), created_at: at, updated_at: at,
  }))) : live;
  res.writeHead(200, { "Content-Type": "application/json", ETag: etag }).end(data);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const ssrUrl = `http://127.0.0.1:${server.address().port}`;
process.env.SSR_API_URL = ssrUrl;
process.env.APP_URL = "https://notes.invalid";
process.env.ASTRO_NODE_AUTOSTART = "disabled";
let handler;
try {
  const workspaceId = attachments ? await attachments.seed(root) : "fixture";
  const { buildStaticSite } = await import("../../packages/backend/dist/modules/website/publishing/staticSite.js");
  const { indexStaticSite } = await import("../../packages/backend/dist/modules/website/publishing/siteSearchIndex.js");
  const { bundleFileSizes, bundleZip } = await import("../../packages/backend/dist/modules/website/publishing/siteBundle.js");
  ({ handler } = await import("../../packages/frontend/dist/server/entry.mjs"));
  const { files, facts } = await buildStaticSite({ workspaceId, ssrUrl });
  const sample = files.find(file => file.path === `site/${nodes.at(-1).slug}/index.html`);
  const nav = sample.content.match(/<nav class="s-tree".*?<\/nav>/s)?.[0];
  assert.equal(nav?.match(/<a /g)?.length, n);
  assert.equal(nav.match(/data-branch=/g)?.length ?? 0, group > 1 ? n / group : 0);
  const byPath = new Map(files.map(file => [file.path, file.content]));
  for (const { id, at } of releases.slice(1)) {
    for (const node of nodes) {
      const path = `site/history/${id}/${node.slug}/index.html`;
      assert(byPath.get(path)?.includes(`內文 ${at} ${node.slug}。`), path);
    }
  }
  for (const file of files) {
    const target = resolve(tree, file.path);
    assert(target.startsWith(tree + sep));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content);
  }
  const { pages } = await indexStaticSite(tree);
  assert.equal(pages, n);
  const bundle = { key: "fixture", tree, facts };
  const sizes = await bundleFileSizes(bundle);
  const sum = pattern => sizes.reduce((bytes, f) => bytes + (pattern.test(f.path) ? f.bytes : 0), 0);
  const html = sizes.filter(f => f.path.endsWith(".html"));
  assert.equal(html.length, n * (depth + 1) + 5); // root redirect, home, recent, graph and 404
  let zip = 0;
  const archive = await bundleZip(bundle);
  if (attachments) zip = await attachments.verify(root, archive, releases.slice(1));
  else for await (const chunk of archive) zip += chunk.length;
  console.log(JSON.stringify({ variant, depth: previous === undefined ? null : depth, pages, history: sum(/^site\/history\//), files: sizes.length, html: sum(/\.html$/),
    search: sum(/^site\/search\.idx\//), total: sum(/./), zip }));
} finally {
  server.close();
  await rm(root, { recursive: true, force: true });
}
