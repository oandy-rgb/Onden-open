// Guard over every package's `src` — not public/ or browser-sw/ (OWASP ASVS V1.3.2, V3.2.2, V15.3.5): no code made from a string
// (eval, new Function, setTimeout("…")), strict comparison (`== null` excepted), and markup written into the page
// only by the files listed below, each with what makes its markup safe. Parsed by ESLint, inline disables ignored.
// .astro files are not parsed: their text is searched for the same writes and for eval / new Function.
// What this does not see: code reached through `x.constructor.constructor` or node:vm, a document held in a variable
// whose name does not say so (`d.write`), and a property name computed at run time.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ESLint, type Linter, type Rule } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../../../..");

const SINKS = new Set(["innerHTML", "outerHTML", "srcdoc", "srcDoc", "dangerouslySetInnerHTML"]);
const SINK_CALLS = new Set(["insertAdjacentHTML", "createContextualFragment", "setHTMLUnsafe"]);
const GLOBALS = new Set(["window", "self", "globalThis"]);
const name = (node: any): string | undefined => node?.type === "Literal" ? String(node.value) : node?.name;
/** `document`, `doc`, `printDoc`, `frame.contentDocument`, `win.document`. */
const isDocument = (node: any) => /(^d|D)oc(ument)?$/.test(name(node.type === "MemberExpression" ? node.property : node) ?? "");

/** Whether a member expression is being assigned to, directly or inside a destructuring pattern. */
const written = (node: any) => {
  const parent = node.parent;
  if (parent.type === "AssignmentExpression" || parent.type === "AssignmentPattern") return parent.left === node;
  if (parent.type === "ArrayPattern" || parent.type === "RestElement") return true;
  return parent.type === "Property" && parent.parent.type === "ObjectPattern" && parent.value === node;
};

const htmlSink: Rule.RuleModule = {
  create(context) {
    const report = (node: any) => context.report({ node, message: "writes markup into the page" });
    return {
      MemberExpression(node: any) { if (SINKS.has(name(node.property)!) && written(node)) report(node); },
      JSXAttribute(node: any) { if (SINKS.has(node.name.name)) report(node); },
      // `{ innerHTML: x }` wherever it is written: Object.assign and createElement both take it.
      Property(node: any) { if (node.parent.type === "ObjectExpression" && SINKS.has(name(node.key)!)) report(node); },
      CallExpression(node: any) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression") return;
        const method = name(callee.property)!;
        if (SINK_CALLS.has(method)) report(node);
        else if ((method === "write" || method === "writeln") && isDocument(callee.object)) report(node);
        else if (method === "setAttribute" && name(node.arguments[0])?.toLowerCase() === "srcdoc") report(node);
        else if (method === "set" && name(callee.object) === "Reflect" && SINKS.has(name(node.arguments[1])!)) report(node);
      },
    };
  },
};

/** `self.eval(…)`, `new globalThis.Function(…)`, `self.setTimeout("…")`: the spellings the core rules do not follow. */
const globalFunction: Rule.RuleModule = {
  create(context) {
    const check = (node: any) => {
      const c = node.callee;
      if (c.type !== "MemberExpression" || !GLOBALS.has(name(c.object)!)) return;
      const method = name(c.property)!;
      const text = node.arguments[0]?.type === "TemplateLiteral" || typeof node.arguments[0]?.value === "string";
      if (method === "eval" || method === "Function" || (/^set(Timeout|Interval)$/.test(method) && text)) context.report({ node, message: "code from a string" });
    };
    return { NewExpression: check, CallExpression: check };
  },
};

// Writes of markup, file → how many. A new one needs a reason here, and the list only shrinks.
// ratchet:list html-sinks
const HTML_SINKS: Record<string, number> = {
  // inkToSvg / inkThumbnailSvg: numbers and checked colours only, no note text.
  "packages/frontend/src/modules/review/ReviewPanel.tsx": 1,
  "packages/frontend/src/components/history/InkChangeDisclosure.tsx": 1,
  "packages/frontend/src/lib/embedDom.ts": 1,
  // previewsScriptText escapes every `<`; the other is liteEmbedFrameHtml, which escapes address and label.
  "packages/frontend/src/components/siteFrame/SiteFrames.tsx": 1,
  "packages/frontend/src/components/MarkdownRenderer.tsx": 1,
  // KaTeX with trust off (KATEX_OPTIONS).
  "packages/frontend/src/lib/editorMath.ts": 1,
  // Read into a <template>, where nothing runs or loads; only the checked nodes are handed out.
  "packages/frontend/src/lib/diagramPicture.ts": 1,
  // The hidden frame's srcdoc: a fixed page with its own content security policy and our script's address.
  "packages/frontend/src/lib/drawDiagram.ts": 1,
  // The print frame's document: the page the server's export renderer made and sanitised.
  "packages/frontend/src/lib/noteExportPrint.ts": 1,
};

// The same in .astro files, counted by text.
const ASTRO_WRITES = /set:html|innerHTML|outerHTML|insertAdjacentHTML|srcdoc|document\.write|dangerouslySetInnerHTML|\beval\(|new Function\b/gi;
// ratchet:list html-sinks-astro
const ASTRO_SINKS: Record<string, number> = {
  // renderHeadTags: every attribute and text escaped (siteHead.ts).
  "packages/frontend/src/components/SiteHead.astro": 1,
  // Two style sheets: styleCss and scopedCss clean the owner's CSS.
  "packages/frontend/src/components/SiteLayout.astro": 2,
  // The app's own fixed boot script (appShell/head.ts).
  "packages/frontend/src/appShell/AppHead.astro": 1,
};

const lint = new ESLint({
  cwd: ROOT,
  overrideConfigFile: true,
  errorOnUnmatchedPattern: false,
  overrideConfig: [
    { ignores: ["**/node_modules/**", "**/dist/**", "**/vendor/**", "**/test/**", "**/*.test.*"] },
    {
      files: ["**/*.{ts,tsx,js,mjs,cjs}"],
      linterOptions: { reportUnusedDisableDirectives: "off", noInlineConfig: true },
      languageOptions: { parser: tsParser as Linter.Parser, parserOptions: { ecmaFeatures: { jsx: true } }, globals: { setTimeout: "readonly", setInterval: "readonly", window: "readonly", self: "readonly", globalThis: "readonly" } },
      plugins: { onden: { rules: { "html-sink": htmlSink, "global-function": globalFunction } } },
      rules: {
        "no-eval": "error",
        "no-new-func": "error",
        "no-implied-eval": "error",
        eqeqeq: ["error", "always", { null: "ignore" }],
        "onden/html-sink": "error",
        "onden/global-function": "error",
      },
    },
  ],
});

const found = (results: ESLint.LintResult[]) =>
  results.flatMap((r) => r.messages
    // Without a rule id it is a parse error (the file was not checked) or ESLint saying it ignored a disable comment.
    .filter((m) => m.ruleId !== null || m.fatal)
    .map((m) => ({ file: r.filePath.slice(ROOT.length + 1), rule: m.ruleId ?? m.message, line: m.line })));

describe("unsafe code in product sources", () => {
  it("no code from strings, no loose comparison, markup only from the listed files", async () => {
    const all = found(await lint.lintFiles(["packages/*/src/**/*.{ts,tsx,js,mjs,cjs}"]));
    const sinks: Record<string, number> = {};
    for (const m of all) if (m.rule === "onden/html-sink") sinks[m.file] = (sinks[m.file] ?? 0) + 1;
    expect(all.filter((m) => m.rule !== "onden/html-sink")).toEqual([]);
    expect(sinks).toEqual(HTML_SINKS);
  }, 180_000);

  it(".astro files write markup only where listed", () => {
    const counts: Record<string, number> = {};
    for (const pkg of readdirSync(join(ROOT, "packages"))) {
      let files: string[] = [];
      try { files = readdirSync(join(ROOT, "packages", pkg, "src"), { recursive: true, encoding: "utf8" }); } catch { /* no src */ }
      for (const file of files.filter((f) => f.endsWith(".astro"))) {
        const path = `packages/${pkg}/src/${file.replaceAll("\\", "/")}`;
        const found = readFileSync(join(ROOT, path), "utf8").match(ASTRO_WRITES)?.length ?? 0;
        if (found) counts[path] = found;
      }
    }
    expect(counts).toEqual(ASTRO_SINKS);
  });

  it.each([
    ["no-eval", "eval(x)"],
    ["onden/global-function", "self.eval(x)"],
    ["no-eval", "globalThis.eval(x)"],
    ["no-eval", "window['eval'](x)"],
    ["no-implied-eval", "globalThis.setTimeout('go()', 1)"],
    ["onden/global-function", "self.setTimeout('go()', 1)"],
    ["onden/global-function", "new globalThis.Function('return 1')"],
    ["onden/html-sink", "frame.contentDocument.write(x)"],
    ["onden/html-sink", "doc.write(x)"],
    ["onden/html-sink", "win.document.writeln(x)"],
    ["onden/html-sink", "const a = <iframe srcDoc={x} />"],
    ["onden/html-sink", "el.setAttribute('srcdoc', x)"],
    ["onden/html-sink", "Object.assign(el, { innerHTML: x })"],
    ["onden/html-sink", "Reflect.set(el, 'innerHTML', x)"],
    ["onden/html-sink", "[el.innerHTML] = [x]"],
    ["onden/html-sink", "({ v: el.innerHTML } = o)"],
    ["no-eval", "window.eval(x)"],
    ["no-new-func", "new Function('return 1')"],
    ["no-implied-eval", "setTimeout('go()', 1)"],
    ["eqeqeq", "if (a == b) {}"],
    ["onden/html-sink", "el.innerHTML = x"],
    ["onden/html-sink", "el['outerHTML'] += x"],
    ["onden/html-sink", "el.insertAdjacentHTML('beforeend', x)"],
    ["onden/html-sink", "document.write(x)"],
    ["onden/html-sink", "const a = <div dangerouslySetInnerHTML={{ __html: x }} />"],
    ["onden/html-sink", "createElement('div', { dangerouslySetInnerHTML: h })"],
    ["onden/html-sink", "// eslint-disable-next-line\nel.innerHTML = x"],
  ])("catches %s: %s", async (rule, code) => {
    const out = found(await lint.lintText(code, { filePath: join(ROOT, "packages/x/src/a.tsx") }));
    expect(out.map((m) => m.rule)).toContain(rule);
  });

  it("allows what is safe", async () => {
    const out = found(await lint.lintText("if (a == null) {} el.textContent = x; const y = el.innerHTML; const { outerHTML } = el; stream.write(x); el.setAttribute('src', x)", { filePath: join(ROOT, "packages/x/src/a.ts") }));
    expect(out).toEqual([]);
  });
});
