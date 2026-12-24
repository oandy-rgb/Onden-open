// Part of lib/drawDiagram.ts: the finished drawing as this page may show it, with nothing that loads from outside.

// SVG animation (animate, set) is dropped because it can give an element an address after it has been checked.
const DROPPED = /^(script|noscript|template|iframe|frame|object|embed|link|meta|base|audio|video|source|track|animate|animatemotion|animatetransform|set)$/;
const LOADING_ATTRIBUTES = /^(srcset|poster|background|data|ping|srcdoc|action|formaction)$/;
const LOCAL = /^\s*(#|data:)/i;
const FOLLOWED_ON_CLICK = /^\s*(https?:|mailto:|#)/i;
/** What makes CSS (a style sheet, a style attribute, fill="url(…)") ask for a file: all but url(#…) and url(data:…). */
const CSS_LOAD = /(@import|\burl\((?!\s*["']?\s*(?:#|data:))|image-set\(|(?<![\w-])(?:image|src)\()/gi;

/** `css` as it is when it loads nothing; otherwise with its escapes resolved and every load made meaningless. */
function cssWithoutLoads(css: string): string {
  const plain = css.replace(/\\([0-9a-f]{1,6})\s?|\\([\s\S])/gi, (_, hex: string | undefined, char: string | undefined) =>
    hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char!);
  return plain.search(CSS_LOAD) < 0 ? css : plain.replace(/\\/g, "").replace(CSS_LOAD, "blocked-$1");
}

/** The svg of mermaid's markup, as an element of this page with nothing in it that loads from outside. It is read
 *  in a <template>, where nothing loads, and the checked nodes themselves are handed out (never parsed again). */
export function pictureWithoutOutsideLoads(markup: string): SVGSVGElement | null {
  const inert = document.createElement("template");
  inert.innerHTML = markup;
  for (const el of inert.content.querySelectorAll("*")) {
    const tag = el.localName.toLowerCase();
    if (DROPPED.test(tag)) { el.remove(); continue; }
    for (const attr of [...el.attributes]) {
      const name = attr.localName.toLowerCase();
      if (name.startsWith("on") || LOADING_ATTRIBUTES.test(name)) el.removeAttributeNode(attr);
      else if (name === "href" || name === "src") {
        if (!(tag === "a" ? FOLLOWED_ON_CLICK : LOCAL).test(attr.value)) el.removeAttributeNode(attr);
      } else if (cssWithoutLoads(attr.value) !== attr.value) el.removeAttributeNode(attr);
    }
    if (tag === "style") {
      const css = el.textContent ?? "";
      const safe = cssWithoutLoads(css);
      if (safe !== css) el.textContent = safe;
    }
  }
  const svg = inert.content.querySelector("svg");
  return svg ? document.importNode(svg, true) : null;
}
