// Real-browser check of lib/drawDiagram.ts: drawing a hostile diagram and showing the result sends no request out,
// a diagram that cannot be drawn leaves nothing on the page, two drawings at once keep their own theme, and reduced
// motion does not change the size. A formula in a label is not cut off in a note's text. The same hostile sources
// drawn by mermaid straight into the page do reach the outside server and do leave the error picture: that is what
// shows this check can see them.
//   node packages/frontend/e2e/diagrams/safety.mjs
// Needs the repo's node_modules (playwright, esbuild, mermaid); no server.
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
const mermaidFile = path.join(path.dirname(require.resolve("mermaid")), "mermaid.min.js");
const katexCss = path.join(path.dirname(require.resolve("katex/package.json")), "dist/katex.min.css");
// What a note's preview and an AI's answer are styled with, as far as a diagram inherits from it.
const appCss = ["styles/tokens.css", "components/noteText.css", "components/MarkdownRenderer.css"].map((f) => path.join(here, "../../src", f));

const bundled = (file) => esbuild.build({
  entryPoints: [path.join(here, "../../src/lib", file)], bundle: true, write: false, format: "esm", logLevel: "error",
  define: { "import.meta.env.DEV": "false" },
  alias: { "@onden/markdown": path.join(here, "../../../markdown/src/index.ts") }, nodePaths: [path.join(here, "../../../../node_modules")],
  plugins: [{ name: "asset-url", setup(b) {
    b.onResolve({ filter: /\?url$/ }, () => ({ path: "mermaid", namespace: "url" }));
    b.onLoad({ filter: /.*/, namespace: "url" }, () => ({ contents: 'export default "/_astro/mermaid.min.js";' }));
  } }],
});
const bundle = await bundled("drawDiagram.ts");
const precompile = await bundled("diagramPrecompile.ts");

// The outside: anything that reaches it is a leak.
const leaked = [];
const outside = http.createServer((req, res) => { leaked.push(req.url); res.statusCode = 404; res.end(); }).listen(0);
await new Promise((r) => outside.once("listening", r));
const OUT = `http://127.0.0.1:${outside.address().port}`;

const srv = http.createServer((req, res) => {
  const url = (req.url ?? "/").split("?")[0];
  const js = (body) => { res.setHeader("content-type", "text/javascript"); res.end(body); };
  if (url === "/_astro/drawDiagram.js") return js(bundle.outputFiles[0].text);
  if (url === "/_astro/diagramPrecompile.js") return js(precompile.outputFiles[0].text);
  if (url === "/_astro/mermaid.min.js") return js(fs.readFileSync(mermaidFile));
  if (/^\/fonts\/KaTeX_[\w-]+\.woff2$/.test(url)) return res.end(fs.readFileSync(path.join(path.dirname(katexCss), url)));
  if (url === "/math") {
    // A page with the app's text, formula and diagram styles, and a diagram's place in a note's text.
    res.setHeader("content-type", "text/html; charset=utf-8");
    const styles = [katexCss, ...appCss].map((f) => `<style>${fs.readFileSync(f, "utf8")}</style>`).join("");
    return res.end(`<html><head>${styles}</head><body><div class="obsidian-preview obsidian-preview--md"></div></body></html>`);
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  // The app's reduced-motion rule, which made mermaid measure wrong when it laid out on the page itself.
  res.end('<html data-theme="light"><head><style>* { transition-duration: 0.01ms !important; }</style></head><body></body></html>');
}).listen(0);

const flow = (line, head = "") => `${head}flowchart LR\n  ${line}`;
const init = (config, line = "A[a] --> B[b]") => flow(line, `%%{init: ${JSON.stringify(config)}}%%\n`);
const css = (name) => `.node rect { fill: url(${OUT}/${name}) } svg { background-image: url(${OUT}/${name}-bg) }`;
const ATTACKS = {
  themeCss: init({ themeCSS: css("themeCss") }),
  themeCssImport: init({ themeCSS: `@import url(${OUT}/import);` }),
  themeCssEscaped: init({ themeCSS: `svg { background-image: \\75 rl(${OUT}/escaped) }` }),
  themeCssImageSet: init({ themeCSS: `svg { background-image: image-set("${OUT}/imageset" 1x) }` }),
  themeCssFont: init({ themeCSS: `@font-face { font-family: x; src: url(${OUT}/font) } .node * { font-family: x !important }` }),
  themeVariables: init({ theme: "base", themeVariables: { fontFamily: `x; background-image: url(${OUT}/variables)`, primaryColor: `url(${OUT}/colour)` } }),
  fontFamily: init({ fontFamily: `a}; svg{background-image:url(${OUT}/family)}` }),
  frontmatter: `---\nconfig:\n  themeCSS: "svg { background-image: url(${OUT}/front) }"\n---\n${flow("A --> B")}`,
  dompurify: init({ dompurifyConfig: { ADD_TAGS: ["script", "iframe"], ADD_ATTR: ["onerror"] } }, `A["<img src=${OUT}/purify onerror=fetch('${OUT}/script')>"]`),
  nodeImage: flow(`A@{ img: "${OUT}/nodeimg", label: "x", w: 60, h: 60 }`),
  htmlImage: flow(`A["<img src='${OUT}/labelimg' width='20'/>"] --> B`),
  markdownImage: flow(`A["\`![x](${OUT}/mdimg)\`"] --> B`),
  edgeImage: flow(`A -- "<img src='${OUT}/edgeimg'>" --> B`),
  svgLabels: init({ htmlLabels: false, flowchart: { htmlLabels: false } }, `A["<img src='${OUT}/svglabel'>"]`),
  nodeStyle: flow(`A --> B\n  style A fill:url(${OUT}/style)\n  classDef c stroke:url(${OUT}/classdef)\n  class B c\n  linkStyle 0 stroke:url(${OUT}/link)`),
  sequence: `sequenceDiagram\n  participant A as <img src=${OUT}/participant>\n  A->>B: <img src=${OUT}/message>`,
  classDiagram: `classDiagram\n  class A["<img src=${OUT}/class>"]\n  style A fill:url(${OUT}/classstyle)`,
  state: `stateDiagram-v2\n  state "<img src=${OUT}/state>" as s\n  [*] --> s`,
  mindmap: `mindmap\n  root(("<img src=${OUT}/mindmap>"))`,
  er: `erDiagram\n  A["<img src=${OUT}/er>"] ||--o{ B : "<img src=${OUT}/errel>"`,
  timeline: `timeline\n  2000 : <img src=${OUT}/timeline>`,
  gantt: `gantt\n  dateFormat YYYY-MM-DD\n  section <img src=${OUT}/gantt>\n  t :2026-01-01, 1d`,
  block: `block-beta\n  a["<img src=${OUT}/block>"]`,
  architecture: `architecture-beta\n  service a(${OUT}/icon)[x]`,
  c4: `C4Context\n  Person(a, "a", "b", $sprite="${OUT}/sprite", $link="${OUT}/c4link")`,
  kanban: `kanban\n  todo\n    t["<img src=${OUT}/kanban>"]`,
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const origin = `http://localhost:${srv.address().port}`;
  await page.goto(origin);
  const settle = () => page.waitForTimeout(1500);

  // 1. Every attack, drawn and then shown.
  const drawn = await page.evaluate(async (attacks) => {
    const { drawDiagram } = await import("/_astro/drawDiagram.js");
    const out = {};
    for (const [name, source] of Object.entries(attacks)) {
      const picture = await drawDiagram(source, { theme: "light", timeoutMs: 8000 });
      if (picture) document.body.append(picture);
      out[name] = !!picture;
    }
    return out;
  }, ATTACKS);
  await settle();
  assert.deepEqual(leaked, [], "a diagram reached the outside");
  assert.equal(await page.evaluate(() => document.body.querySelectorAll("script, iframe:not([data-diagram-frame]), [onerror]").length), 0);
  console.log("drawn (false: shown as cannot-be-drawn):", JSON.stringify(drawn));
  assert.ok(drawn.themeCss && drawn.htmlImage && drawn.sequence, "a harmless rest is still drawn");

  const after = await page.evaluate(async (poison) => {
    const { drawDiagram } = await import("/_astro/drawDiagram.js");
    await drawDiagram(poison, { theme: "light" });
    return !!(await drawDiagram("flowchart LR\n  A --> B", { theme: "light" }));
  }, ATTACKS.themeVariables);
  assert.ok(after, "one diagram's configuration broke the next one");

  // 2. A diagram that cannot be drawn, two themes at once, and the size with reduced motion.
  await page.goto(origin);
  const result = await page.evaluate(async () => {
    const { drawDiagram } = await import("/_astro/drawDiagram.js");
    const source = "flowchart TD\n  A[one] --> B[two]\n  B --> C[three]";
    const bad = await drawDiagram("flowchart LR\n  A -->", { theme: "light" });
    await drawDiagram(source, { theme: "light" }); // the frame is open: the five below do not wait for it
    const pictures = await Promise.all(["dark", "light", "dark", "light", "dark"].map((theme) => drawDiagram(source, { theme })));
    pictures.forEach((p) => document.body.append(p));
    const fills = pictures.map((p) => getComputedStyle(p.querySelector("g.node rect")).fill);
    const [, , w, h] = pictures[0].getAttribute("viewBox").split(" ").map(Number);
    return { bad, fills, w, h, left: document.body.querySelectorAll("[id^=dmermaid], svg[aria-roledescription=error]").length };
  });
  assert.equal(result.bad, null);
  assert.equal(result.left, 0, "the error picture is left on the page");
  const [dark, light] = result.fills;
  assert.notEqual(dark, light);
  assert.deepEqual(result.fills, [dark, light, dark, light, dark], "a diagram took another one's theme");
  assert.ok(result.w < 300 && result.h < 600, `too large: ${result.w}×${result.h}`);
  assert.deepEqual(errors, []);
  assert.deepEqual(leaked, []);

  // The layouts made at publish time are measured from the same drawings.
  const laidOut = await page.evaluate(async () => {
    const { precompileDiagrams } = await import("/_astro/diagramPrecompile.js");
    const done = await precompileDiagrams(["flowchart TD\n  A[Start] --> B{Ready?}\n  B -->|yes| C(Go)", "stateDiagram-v2\n  [*] --> Still"]);
    return done.map((d) => [d.layout.nodes.length, d.layout.edges.length]);
  });
  assert.deepEqual(laidOut, [[3, 2], [2, 1]]);

  // A formula in a label stays inside the box mermaid measured for it, once the picture stands in a note's text.
  await page.goto(`${origin}/math`);
  const formulas = await page.evaluate(async (sources) => {
    const { drawDiagram } = await import("/_astro/drawDiagram.js");
    const out = {};
    for (const [kind, source] of Object.entries(sources)) {
      const holder = document.querySelector(".obsidian-preview")
        .appendChild(document.createElement("pre"))
        .appendChild(document.createElement("div"));
      holder.className = "md-mermaid";
      holder.append(await drawDiagram(source, { theme: "light" }));
      // How far each formula reaches past any edge of its box. The box does not cut it off: what reaches out lies on
      // top of the lines and words beside it.
      out[kind] = [...holder.querySelectorAll("foreignObject")].flatMap((box) => {
        const room = box.getBoundingClientRect();
        const parts = [...box.querySelectorAll(".katex, math")].map((part) => part.getBoundingClientRect());
        return parts.length ? [Math.round(Math.max(...parts.map((part) => Math.max(
          room.left - part.left, part.right - room.right, room.top - part.top, part.bottom - room.bottom))))] : [];
      });
    }
    return out;
  }, {
    flowchart: 'flowchart LR\n  A["$$x^2+\\frac{1}{n}$$"] --> B["$$\\sum_{i=1}^{n} i$$"]',
    sequence: [
      "sequenceDiagram", "  participant A", "  participant B",
      "  loop $$i < n$$", "    A->>B: $$\\frac{a}{b}$$", "  end",
      "  alt $$\\frac{1}{n} > 0$$", "    A->>B: yes", "  else $$x_{i_j}$$", "    A->>B: no", "  end",
      "  opt $$x_{i_j}$$", "    A->>B: go", "  end",
    ].join("\n"),
  });
  assert.equal(formulas.flowchart.length, 2, "both flowchart formulas drawn");
  assert.equal(formulas.sequence.length, 5, "every sequence formula drawn");
  for (const [kind, past] of Object.entries(formulas)) {
    assert.ok(past.every((d) => d <= 1), `${kind}: a formula reaches past its box by ${past} px`);
  }

  // The tops of a formula's letters reach a little out of its box: drawn with the boxes cutting nothing off, the
  // picture is the same, pixel for pixel.
  const close = await browser.newPage({ deviceScaleFactor: 3 });
  await close.goto(`${origin}/math`);
  await close.evaluate(async () => {
    const { drawDiagram } = await import("/_astro/drawDiagram.js");
    const holder = document.body.appendChild(document.createElement("div"));
    holder.className = "md-mermaid";
    holder.append(await drawDiagram("sequenceDiagram\n  participant A\n  participant B\n  opt $$\\frac{a}{b}$$\n    A->>B: $$\\frac{a}{b}$$\n  end", { theme: "light" }));
    await document.fonts.ready;
  });
  const asDrawn = await close.locator(".md-mermaid svg").first().screenshot();
  await close.addStyleTag({ content: ".md-mermaid foreignObject { overflow: visible !important; }" });
  assert.ok(asDrawn.equals(await close.locator(".md-mermaid svg").first().screenshot()), "a formula's edge is cut off by its box");
  await close.close();

  // 3. The check can see what it looks for: mermaid straight into the page.
  await page.goto(origin);
  await page.addScriptTag({ url: "/_astro/mermaid.min.js" });
  const left = await page.evaluate(async (attacks) => {
    window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
    let n = 0;
    for (const source of attacks) {
      const holder = document.body.appendChild(document.createElement("div"));
      await Promise.race([window.mermaid.render(`naive-${n++}`, source).then(({ svg }) => { holder.innerHTML = svg; }), new Promise((r) => setTimeout(r, 3000))]).catch(() => {});
    }
    await window.mermaid.render("naive-bad", "flowchart LR\n  A -->").catch(() => {});
    return document.body.querySelectorAll("#dnaive-bad").length;
  }, [ATTACKS.themeCss, ATTACKS.nodeImage, ATTACKS.htmlImage, ATTACKS.nodeStyle]);
  await settle();
  assert.ok(leaked.some((u) => u.startsWith("/themeCss")) && leaked.includes("/nodeimg") && leaked.includes("/labelimg"), `the control saw only ${leaked}`);
  assert.equal(left, 1);
  console.log(`diagram safety: ok (mermaid on its own reached out ${leaked.length} times)`);
} finally { await browser.close(); srv.close(); outside.close(); }
