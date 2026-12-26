// `![[Note#^id]]` / `![[Note#Heading]]` on the published site. The app shows
// these as the source's text, but the site never transcludes: the server pass
// (modules/website/publishing/drawingEmbeds.ts serveDrawingEmbeds) turns them into a
// plain link when the source is on the site and the placeholder when it is
// not, so no sentence of an unpublished note can reach a published page. Pure:
// no database.

import { describe, expect, it } from "vitest";
import { carriedPictures, serveDrawingEmbeds } from "../modules/website/publishing/drawingEmbeds.js";
import { redactPayloadNodes } from "../modules/website/publishing/redaction.js";

const WORDS = { privateText: "(private)", drawingAlt: "Drawing" };

type N = { id: string; title: string; slug: string; markdown: string; embeds?: string[] };

function publishAndServe(nodes: N[]): N[] {
  redactPayloadNodes(nodes, "(private)", undefined, undefined); // publish step: embeds of unpublished notes go inert
  serveDrawingEmbeds(nodes, () => false, WORDS); // serve step: what is left becomes links
  return nodes;
}

describe("published block / section embeds", () => {
  const home = (): N => ({
    id: "h", title: "Home", slug: "home",
    markdown: "![[Shared#^k]]\n\n![[Shared#Goals]]\n\n![[Secret#^s]]\n\n![[Secret#Plans|my plans]]\n\ninline ![[Shared#^k]] too",
  });
  const shared = (): N => ({ id: "s1", title: "Shared", slug: "shared", markdown: "Public idea.\n\n## Goals\n\nPublic goal" });

  it("a block / section of a note on the site is a link, never its text", () => {
    const [h] = publishAndServe([home(), shared()]);
    expect(h!.markdown).toBe("[[Shared#^k]]\n\n[[Shared#Goals]]\n\n(private)\n\nmy plans\n\ninline [[Shared#^k]] too");
    expect(h!.markdown).not.toContain("Public idea");
    expect(h!.markdown).not.toContain("![[");
  });

  it("keeps the bodies of the embeds that became links, so a page can tell them from plain links", () => {
    const [h, sh] = publishAndServe([
      { ...home(), markdown: `${home().markdown}\n\nplain [[Shared]]` },
      shared(),
    ]);
    // Only embeds of notes on the site; the unpublished ones left no trace, here either.
    expect(h!).toHaveProperty("embeds", ["Shared#^k", "Shared#Goals"]);
    expect(JSON.stringify(h)).not.toContain("Secret");
    expect(sh!).not.toHaveProperty("embeds");
  });

  it("an embed of an unpublished note's block leaves no trace of its text or title", () => {
    // `Secret` is not among the published nodes, so it is not in the payload.
    const [h] = publishAndServe([home(), shared()]);
    for (const leak of ["Hidden", "Secret", "^s", "Plans"]) expect(h!.markdown).not.toContain(leak);
  });

  it("a takedown after the publish still turns the link into the placeholder", () => {
    const frozen = [home(), shared()];
    redactPayloadNodes(frozen, "(private)", undefined, undefined);
    // Shared is taken down: the served nodes no longer include it.
    const served = frozen.filter((n) => n.id !== "s1");
    serveDrawingEmbeds(served, () => false, WORDS);
    expect(served[0]!.markdown).not.toContain("Shared");
    expect(served[0]!.markdown).not.toContain("Public");
  });

  it("the preview's picture list says which drawings are on the site as pages of their own", () => {
    const pic = (source: string) => ({ key: "p1", source_node_id: source, svg: "<svg/>" });
    const rows = carriedPictures([
      { id: "pub-drawing", title: "D", slug: "d", markdown: "", pictures: [] },
      { id: "host", title: "H", slug: "h", markdown: "", pictures: [pic("pub-drawing"), { ...pic("private-drawing"), key: "p2" }] },
    ]);
    expect(rows.map((r) => [r.source_id, r.source_on_site])).toEqual([["pub-drawing", true], ["private-drawing", false]]);
  });
});
