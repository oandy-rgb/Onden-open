// Two katex versions are installed (the markdown pipeline's 0.16 at the repo root, the frontend's 0.19), and they
// name the classes of a formula differently (`.base` and `.katex-base`). A stylesheet styles only its own names,
// so the sheet markdown/katex.css pulls in must be the one of the katex that rehype-katex renders with.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const markdownDir = path.resolve(__dirname, "../../../markdown");
const sheetDir = path.join(markdownDir, "src");
const requireFromRenderer = createRequire(createRequire(path.join(markdownDir, "package.json")).resolve("rehype-katex"));

describe("the formula stylesheets", () => {
  it("markdown/katex.css loads the stylesheet of the katex that renders the markdown pipeline's formulas", () => {
    const imported = /@import "([^"]+)"/.exec(readFileSync(path.join(sheetDir, "katex.css"), "utf8"))![1]!;
    const rendererSheet = requireFromRenderer.resolve("katex/dist/katex.min.css");
    expect(path.resolve(sheetDir, imported)).toBe(rendererSheet);
  });

  it("the layout classes of a rendered formula (base, strut, array, vertical list) are styled by that sheet", () => {
    const katex = requireFromRenderer("katex") as { renderToString: (tex: string) => string };
    const html = katex.renderToString("\\begin{bmatrix}1 & 2\\end{bmatrix} \\frac{a}{b} \\sqrt{x}");
    const sheet = readFileSync(requireFromRenderer.resolve("katex/dist/katex.min.css"), "utf8");
    // Whatever this version calls them, the sheet must have the rules of the classes the output carries.
    const layout = ["base", "strut", "mtable", "vlist-t", "pstrut", "katex-html"];
    const used = layout.filter((n) => new RegExp(`class="[^"]*\\b${n}\\b`).test(html));
    expect(used).toEqual(expect.arrayContaining(["base", "strut", "mtable", "vlist-t"]));
    for (const name of used) expect(sheet, name).toContain(`.${name}`);
    expect(html).toContain("katex-html");
  });
});
