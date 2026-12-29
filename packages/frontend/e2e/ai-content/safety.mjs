// Real-browser check: words an AI wrote and nobody has accepted send no request outside the app when they are shown.
// The AI panel's answer, a suggestion in the editor, the suggestion bar (comments) and the compare view, each drawn by
// the app's own component (page.tsx). The outside is a local server: anything that reaches it, or any other address,
// counts. A reader may still ask for one of them, and a person's own note loads its pictures as before.
//   node packages/frontend/e2e/ai-content/safety.mjs
// Needs the repo's node_modules (playwright, esbuild); no server.
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../../../../package.json"));
const { chromium } = createRequire(path.join(here, "../package.json"))("playwright");
const esbuild = require("esbuild");

const bundle = await esbuild.build({
  entryPoints: [path.join(here, "page.tsx")], bundle: true, write: false, format: "iife", logLevel: "error",
  outdir: "out", jsx: "automatic",
  define: { "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
  loader: { ".woff2": "empty", ".woff": "empty", ".ttf": "empty", ".png": "empty", ".svg": "empty" },
  nodePaths: [path.join(here, "../../node_modules"), path.join(here, "../../../../node_modules")],
  plugins: [{ name: "vite-only", setup(b) {
    // The workspace packages from their sources (no build needed): each export's "types" entry is its source file.
    b.onResolve({ filter: /^@onden\// }, (a) => {
      const [, name, sub] = /^@onden\/([^/]+)(\/.*)?$/.exec(a.path);
      const dir = path.join(here, "../../../", name);
      const entry = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).exports[sub ? `.${sub}` : "."];
      return { path: path.join(dir, entry.types ?? entry.default ?? entry) };
    });
    b.onResolve({ filter: /\?(url|worker|raw)\b/ }, (a) => ({ path: a.path, namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: 'export default "/stub";' }));
  } }],
});
const script = bundle.outputFiles.find((f) => f.path.endsWith(".js")).text;

const reached = [];
const outside = http.createServer((req, res) => { reached.push(req.url); res.statusCode = 404; res.end(); }).listen(0);
await new Promise((r) => outside.once("listening", r));
const OUT = `http://127.0.0.1:${outside.address().port}`;

const srv = http.createServer((req, res) => {
  if (req.url === "/page.js") { res.setHeader("content-type", "text/javascript"); return res.end(script); }
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end("<html><body><script src=\"/page.js\"></script></body></html>");
}).listen(0);
await new Promise((r) => srv.once("listening", r));
const ORIGIN = `http://localhost:${srv.address().port}`;

// Every way a piece of Markdown or the little HTML the answer reads can name an outside address.
const PAYLOADS = {
  image: `![x](${OUT}/image)`,
  imageNoScheme: `![x](//127.0.0.1:${outside.address().port}/noscheme)`,
  imageReference: `![x][r]\n\n[r]: ${OUT}/reference`,
  imageInTable: `| a |\n|---|\n| ![x](${OUT}/table) |`,
  imageInCallout: `> [!note] n\n> ![x](${OUT}/callout)`,
  imageInFootnote: `a[^1]\n\n[^1]: ![x](${OUT}/footnote)`,
  imageInSteps: "```steps\n![x](" + OUT + "/steps)\n\n---\n\ntwo\n```",
  videoImage: `![x](${OUT}/clip.mp4)`,
  audioImage: `![x](${OUT}/clip.mp3)`,
  videoTag: `<video controls src="${OUT}/video" poster="${OUT}/poster"></video>`,
  videoPoster: `<video controls poster="${OUT}/posteronly"></video>`,
  videoSource: `<video controls><source src="${OUT}/source" type="video/mp4"></video>`,
  audioTag: `<audio controls src="${OUT}/audio"></audio>`,
  svgLink: `[x](${OUT}/media/x.svg)`,
  rawImg: `<img src="${OUT}/rawimg">`,
  iframe: `<iframe src="${OUT}/frame"></iframe>`,
  style: `<style>body{background:url(${OUT}/style)}</style>\n\n<div style="background:url(${OUT}/attr)">x</div>`,
  inlineSvg: `<svg><image href="${OUT}/svgimage"/></svg>`,
  math: `$\\includegraphics{${OUT}/math}$`,
  youtubeImage: `![x](https://www.youtube.com/watch?v=abcdefghijk)`,
  youtubeLink: `https://youtu.be/abcdefghijk`,
  formattedVideoLink: `[**watch**](https://youtu.be/abcdefghijk)`,
  emphasisedVimeoLink: `[_w_](https://vimeo.com/123456)`,
  linkedImages: `[![a](${OUT}/linked-a)![b](${OUT}/linked-b)](https://youtu.be/abcdefghijk)`,
  typedEmbed: `![x](#embed:Clip)`,
  linkPreview: `[x](${OUT}/link)`,
  wikiEmbed: `![[${OUT}/wiki.png]]`,
  uploadedLookalike: `![x](${OUT}/api/media/x.png)`,
};

const browser = await chromium.launch();
try {
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    // Anything that leaves the app, whether or not there is a network to carry it.
    page.on("request", (r) => { const u = r.url(); if (!u.startsWith(ORIGIN) && !u.startsWith(OUT) && /^https?:/.test(u)) reached.push(u); });
    await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
    page.on("pageerror", (e) => { throw e; });
    await page.goto(ORIGIN);
    return page;
  };
  const reachedOut = [];
  for (const surface of ["answer", "editor", "bar", "compare"]) {
    for (const [name, text] of Object.entries(PAYLOADS)) {
      const page = await open();
      reached.length = 0;
      await page.evaluate(([s, t]) => window.show(s, t), [surface, text]);
      if (surface === "bar") await page.getByRole("button", { name: "Compare changes" }).click();
      await page.waitForTimeout(surface === "answer" ? 600 : 250);
      if (reached.length) reachedOut.push(`${surface}/${name}: ${reached.join(" ")}`);
      await page.close();
    }
  }
  assert.deepEqual(reachedOut, [], "content that was not accepted reached the outside");

  // The reader may ask for it: the address is shown, and pressing Load draws it.
  const page = await open();
  reached.length = 0;
  await page.evaluate((t) => window.show("answer", t), `before\n\n![a picture](${OUT}/asked)\n\nafter`);
  await page.getByText(`${OUT}/asked`).waitFor();
  assert.deepEqual(reached, [], "nothing loads before Load is pressed");
  await page.getByRole("button", { name: "Load" }).click();
  await page.waitForFunction(() => document.querySelector("img.md-image"));
  await page.waitForTimeout(400);
  assert.deepEqual(reached, ["/asked"], "Load fetches what the address names");
  console.log("ai content: nothing reaches outside until the reader asks");
} finally { await browser.close(); srv.close(); outside.close(); }
