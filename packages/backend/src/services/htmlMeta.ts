// The <meta> tags of a page as their attributes: the one reader, for a page's
// own metadata (pageMeta.ts) and its declared encoding (declaredText.ts).
// A value ends at the quote that opened it, so `content="Tom's"` is whole.

const META_TAG = /<meta(?=[\s/>])/gi;
// Sticky, one attribute at a time: a page is user input, and this stays linear.
const ATTRIBUTE = /[\s/]*([^\s/>"'=<]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'<]+)))?/y;

/** Every <meta> tag, its attribute names lower-cased; values as written (entities not decoded). */
export function metaTags(html: string): Map<string, string>[] {
  const tags: Map<string, string>[] = [];
  const tag = new RegExp(META_TAG);
  const attribute = new RegExp(ATTRIBUTE);
  while (tag.exec(html)) {
    const attributes = new Map<string, string>();
    attribute.lastIndex = tag.lastIndex;
    for (let m = attribute.exec(html); m; m = attribute.exec(html)) {
      const name = m[1]!.toLowerCase();
      if (!attributes.has(name)) attributes.set(name, m[2] ?? m[3] ?? m[4] ?? "");
      tag.lastIndex = attribute.lastIndex;
    }
    tags.push(attributes);
  }
  return tags;
}
