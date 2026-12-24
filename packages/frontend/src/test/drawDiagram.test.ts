// @vitest-environment jsdom
// What a drawing may carry into the page (lib/diagramPicture): nothing that loads from outside. The drawing itself runs
// in a real browser only: e2e/diagrams/safety.mjs.
import { describe, expect, it } from "vitest";
import { pictureWithoutOutsideLoads } from "../lib/diagramPicture";

const picture = (inside: string) => pictureWithoutOutsideLoads(`<svg xmlns="http://www.w3.org/2000/svg" id="m1">${inside}</svg>`)!.outerHTML;

describe("a finished drawing", () => {
  it.each([
    '<style>#m1{background:url(https://out.test/a)}</style>',
    '<style>@import "https://out.test/a";</style>',
    '<style>#m1{background:\\75 rl(https://out.test/a)}</style>',
    '<style>#m1{background:\\\\75 rl(x);color:u\\72l(//out.test/a)}</style>',
    '<style>@font-face{src:url("https://out.test/a")}</style>',
    '<style>#m1{background:image-set("https://out.test/a" 1x)}</style>',
    '<rect style="fill:url(https://out.test/a)"/>',
    '<rect fill="url(https://out.test/a)"/>',
    '<image href="https://out.test/a"/>',
    '<image xlink:href="https://out.test/a"/>',
    '<use href="https://out.test/a#x"/>',
    '<image href="/api/same-origin?q=out.test"/>',
    '<foreignObject><img src="https://out.test/a" srcset="https://out.test/a 2x"></foreignObject>',
    '<foreignObject><video poster="https://out.test/a"></video><object data="https://out.test/a"></object></foreignObject>',
    '<foreignObject><iframe src="https://out.test/a"></iframe><link rel="stylesheet" href="https://out.test/a"></foreignObject>',
    '<image><set attributeName="href" to="https://out.test/a"/></image>',
    '<script href="https://out.test/a"></script><rect onload="fetch(\'https://out.test/a\')"/>',
  ])("keeps no outside address: %s", (inside) => {
    // What was made meaningless is taken out first; nothing that asks for a file, and no other address, is left.
    const out = picture(inside).replace(/blocked-[^;}]*/g, "");
    expect(out).not.toMatch(/url\((?!["']?#)|@import|image-set\(/i);
    expect(out).not.toContain("out.test");
  });

  it("keeps what points inside the drawing, inline data and links a person follows", () => {
    const inside = '<style>#m1 .a{marker-end:url(#arrow);fill:url("#g");content:"\\61"}</style>' +
      '<path marker-end="url(#arrow)"></path><image href="data:image/png;base64,AA=="></image><a href="https://example.test/">x</a>';
    expect(picture(inside)).toContain(inside);
  });
});
