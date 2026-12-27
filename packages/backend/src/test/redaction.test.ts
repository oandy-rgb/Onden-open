// D9 PRIVACY: a published page's [[wikilink]] to an unpublished/private node
// must NOT leak that node's title into the static output. These pin the
// inert-link redaction at its source — the same functions the snapshot builder
// (modules/website/publishing/snapshot.ts) and GET /api/export-static run before the
// payload is frozen into site.json / the static zip. Pure unit tests: the
// functions touch no DB.
import { describe, it, expect } from "vitest";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import {
  keepServedQueryRows,
  typedTextForReaders,
  redactPayloadNodes,
  scrubUnpublishedParents,
} from "../modules/website/publishing/redaction.js";

describe("typedTextForReaders — no private title leaks via wikilinks", () => {
  const published = [
    { title: "Public Page", slug: "public-page" },
    { title: "About", slug: "about" },
  ];

  it("keeps wikilinks whose target IS published", () => {
    expect(typedTextForReaders("see [[Public Page]] here", published, "(private)")).toBe(
      "see [[Public Page]] here",
    );
  });

  it("redacts a wikilink to an UNPUBLISHED node — title must not appear", () => {
    const out = typedTextForReaders("ref [[Secret Private Title]] end", published, "(private)");
    expect(out).not.toContain("Secret Private Title");
    expect(out).toBe("ref (private) end");
  });

  it("uses the author's explicit alias instead of leaking, but never the title", () => {
    const out = typedTextForReaders("[[Secret Private Title|see notes]]", published, "(private)");
    expect(out).not.toContain("Secret Private Title");
    expect(out).toBe("see notes");
  });

  it("a link to a heading or block of a published note is kept; of an unpublished one, redacted with its heading", () => {
    expect(typedTextForReaders("[[About#Team]] [[About#^b1]]", published, "(private)")).toBe("[[About#Team]] [[About#^b1]]");
    const out = typedTextForReaders("[[Secret#Plans]]", published, "(private)");
    expect(out).toBe("(private)");
  });

  it("a link inside the same note is kept", () => {
    expect(typedTextForReaders("[[#Team]] [[#^b1|up]]", published, "(private)")).toBe("[[#Team]] [[#^b1|up]]");
  });

  it("resolves a published target by slug-like normalization", () => {
    // "About" published by title → "[[about]]" / "[[About]]" both keep.
    expect(typedTextForReaders("[[about]]", published, "(private)")).toBe("[[about]]");
  });
});

describe("typedTextForReaders — a link by alias (the app's one link rule)", () => {
  const published = [{ title: "Onden Handbook", slug: "onden-handbook", aliases: ["Handbook", "手冊"] }];

  it("keeps a link that names a published note by one of its aliases", () => {
    expect(typedTextForReaders("see [[handbook]] and [[手冊#安裝]]", published, "(private)")).toBe("see [[handbook]] and [[手冊#安裝]]");
  });

  it("still redacts a link whose name is no published note's title, slug or alias", () => {
    expect(typedTextForReaders("[[Handbook draft]]", published, "(private)")).toBe("(private)");
  });
});

describe("redactPayloadNodes — scrubs every node's markdown in place", () => {
  it("inerts cross-links to nodes NOT in the published payload set", () => {
    const nodes = [
      { id: "n1", title: "Home", slug: "home", markdown: "link to [[Home]] and [[Private Draft]]" },
      { id: "n2", title: "Home2", slug: "home2", markdown: "another [[Home]]" },
    ];
    redactPayloadNodes(nodes, "(private)", undefined, undefined);
    // [[Home]] is in the set → kept; [[Private Draft]] is not → no title leak.
    expect(nodes[0].markdown).toContain("[[Home]]");
    expect(nodes[0].markdown).not.toContain("Private Draft");
    expect(nodes[0].markdown).toContain("(private)");
  });
});

describe("redactPayloadNodes — aliases", () => {
  it("keeps a cross-link by alias when the aliases are passed in", () => {
    const nodes = [
      { id: "n1", title: "Home", slug: "home", markdown: "read the [[Guide]]" },
      { id: "n2", title: "User guide", slug: "user-guide", markdown: "" },
    ];
    redactPayloadNodes(nodes, "(private)", undefined, new Map([["n2", ["Guide"]]]));
    expect(nodes[0].markdown).toBe("read the [[Guide]]");
    // The aliases are read beside the payload, never written into it.
    expect(nodes[1]).not.toHaveProperty("aliases");
  });
});

describe("an alias with spaces around it", () => {
  it("is shown without them, and one that is only spaces shows the placeholder", () => {
    expect(typedTextForReaders("a [[Secret|  see notes  ]] b [[Other|   ]]", [], "(private)")).toBe("a see notes b (private)");
  });
});

describe("a quoted area of a drawing named by id", () => {
  const id = "3f2a1b4c-0000-4000-8000-00000000abcd";
  const embed = (target: string) => `before ![[${target}|ink=page@0,0,400,300]] after`;
  const redacted = (markdown: string, slug?: string) => {
    const nodes = [{ id: "host", title: "Host", slug: "host", markdown }, ...(slug === undefined ? [] : [{ id, title: "Sketch", slug, markdown: "" }])];
    redactPayloadNodes(nodes, "(private)", undefined, undefined);
    return nodes[0]!.markdown;
  };

  it("names a published note by its address instead, whatever case the id is written in", () => {
    for (const written of [id, id.toUpperCase()]) {
      expect(redacted(`${embed(`onden://node/${written}`)} and ${embed(`onden://node/${written}`)}`, "my-sketch"))
        .toBe(`${embed("my-sketch")} and ${embed("my-sketch")}`);
    }
  });

  it("of a note that is not on the site, or whose address cannot be written in a link, shows nothing of it", () => {
    for (const slug of [undefined, "a|b", "a#b", "a]b"]) {
      const out = redacted(embed(`onden://node/${id}`), slug);
      expect(out).toMatch(/^before .* after$/);
      expect(out).not.toMatch(/onden:|ink=|3f2a1b4c|Sketch|!\[\[/);
    }
  });

  itFailsBecause(/expected 'before ✎ after' to be 'before \(private\) after'/)("FINDING #3643: an area of a note that is not on the site reads as any private link does", () => {
    expect(redacted(embed(`onden://node/${id}`))).toBe("before (private) after");
  });
});

describe("a frozen list on a served page", () => {
  const served = () => [
    { id: "p", title: "Public", slug: "public", query_blocks: [{ rows: [
      { id: "p", note: "block-1", title: "see [[Secret]]", values: ["[[Secret|the plan]]", "[[Public]]", 3, null] },
      { id: "p", title: "A note's own [[title]]" },
      { id: "gone", title: "Secret" },
    ] }] as unknown },
    { id: "q", title: "No lists", slug: "q" },
  ];

  it("drops rows of pages no longer served and makes the typed text inert again", () => {
    const nodes = served();
    keepServedQueryRows(nodes, "(private)");
    expect(nodes[0]!.query_blocks).toEqual([{ rows: [
      { id: "p", note: "block-1", title: "see (private)", values: ["the plan", "[[Public]]", 3, null] },
      // A note row's title is that page's own title, not typed text.
      { id: "p", title: "A note's own [[title]]" },
    ] }]);
    expect(nodes[1]).toEqual({ id: "q", title: "No lists", slug: "q" });
  });
});

describe("a page's parent", () => {
  it("stays when the parent is on the site and is removed when it is not", () => {
    const nodes = [{ id: "a", parent_id: null }, { id: "b", parent_id: "a" }, { id: "c", parent_id: "private" }];
    scrubUnpublishedParents(nodes);
    expect(nodes.map((n) => n.parent_id)).toEqual([null, "a", null]);
  });
});
