// 「分享 → Onden」: what another app shares becomes the quick-capture draft
// (lib/share/sharePayload.ts) — a link, text, images, several at once.
import { describe, expect, it } from "vitest";
import { asUploadableImage, bareHttpUrl, findUrl, parseSharePayload } from "../lib/share/sharePayload";
import { draftWithTitle, fileFromNative, mergeShares, rawShareFromForm } from "../lib/share/shareForms";

const image = (name: string, type: string) => new File([new Uint8Array([1, 2, 3])], name, { type });

describe("bareHttpUrl (one web address and nothing else: a bookmark)", () => {
  it("answers the address when the text is only that, space around it aside", () => {
    expect(bareHttpUrl(" https://a.b ")).toBe("https://a.b");
    expect(bareHttpUrl("\nhttp://example.com/path?q=1#frag\n")).toBe("http://example.com/path?q=1#frag");
  });

  it("is null for words, a second address, other schemes and nothing", () => {
    for (const text of [
      "看 https://a.b", // a word before it
      "https://a.b 看", // a word after it
      "https://a.b\n看", // a line after it
      "https://a.b https://c.d", // two addresses
      "https://a.b\nhttps://c.d",
      "javascript:alert(1)", // other schemes
      "mailto:a@b.c",
      "ftp://a.b",
      "https:a.b", // no //
      "https://", // no host
      "a.b", // no scheme
      "", "   ", // nothing
    ]) {
      expect(bareHttpUrl(text), JSON.stringify(text)).toBeNull();
    }
  });
});

describe("findUrl", () => {
  it("finds the first http(s) URL and drops sentence punctuation after it", () => {
    expect(findUrl("Read this https://example.com/a?b=1.")).toBe("https://example.com/a?b=1");
    expect(findUrl("看這篇：https://example.com/文章。")).toBe("https://example.com/文章");
    expect(findUrl("(https://example.com/x)")).toBe("https://example.com/x");
    expect(findUrl("no link here")).toBeNull();
    expect(findUrl("ftp://example.com")).toBeNull();
    expect(findUrl(null)).toBeNull();
  });
});

describe("where a shared address ends", () => {
  const wiki = "https://en.wikipedia.org/wiki/Mercury_(planet)";

  it("keeps a closing bracket the address opened, in the url field and in the text", () => {
    expect(parseSharePayload({ url: wiki })).toMatchObject({ url: wiki, draft: wiki, bookmarkUrl: wiki });
    expect(parseSharePayload({ text: wiki })).toMatchObject({ url: wiki, draft: wiki, bookmarkUrl: wiki });
    expect(findUrl(`(see ${wiki}).`)).toBe(wiki);
    expect(findUrl("[1](https://example.com/a)]")).toBe("https://example.com/a");
    expect(findUrl("https://example.com/a[0]")).toBe("https://example.com/a[0]");
  });

  it("stops at Chinese punctuation, and keeps the words after it", () => {
    for (const after of ["，很好看", "。很好看", "！很好看", "？很好看", "；很好看", "：很好看", "、很好看", "（備註）", "「好」", "“好”", "…很好看"]) {
      expect(findUrl(`看這篇https://example.com/a${after}`), after).toBe("https://example.com/a");
    }
    const share = parseSharePayload({ text: "看這篇https://example.com/a，很好看" });
    expect(share.url).toBe("https://example.com/a");
    expect(share.draft).toContain("很好看");
    expect(share.bookmarkUrl).toBeNull();
  });

  it("keeps Chinese letters in a path, and takes a url field that is one address as it is", () => {
    expect(findUrl("https://zh.wikipedia.org/wiki/々〇中文")).toBe("https://zh.wikipedia.org/wiki/々〇中文");
    const odd = "https://example.com/標題：副標（上）";
    expect(parseSharePayload({ url: odd }).url).toBe(odd);
  });
});

describe("parseSharePayload", () => {
  it("a shared link: its title on the first line, then the URL", () => {
    expect(parseSharePayload({ title: "A page", url: "https://example.com/p" }))
      .toEqual({ url: "https://example.com/p", draft: "A page\nhttps://example.com/p", bookmarkUrl: "https://example.com/p", images: [], skipped: [] });
  });

  it("a link with no title is the URL alone", () => {
    expect(parseSharePayload({ url: "https://example.com/p" })).toMatchObject({ draft: "https://example.com/p", bookmarkUrl: "https://example.com/p" });
  });

  it("Android: the link inside EXTRA_TEXT is found, and said once", () => {
    const share = parseSharePayload({ title: "Article", text: "Article https://example.com/p" });
    expect(share.url).toBe("https://example.com/p");
    expect(share.draft).toBe("Article\nhttps://example.com/p");
    expect(share.bookmarkUrl).toBe("https://example.com/p"); // the title is not other words
  });

  it("keeps other shared words after the link", () => {
    const share = parseSharePayload({ text: "Look at this: https://example.com/p so good", url: "https://example.com/p" });
    expect(share.draft).toBe("https://example.com/p\n\nLook at this: so good");
    expect(share.bookmarkUrl).toBeNull(); // words came with it: an ordinary capture
  });

  it("plain text is the text itself, line breaks normalised", () => {
    expect(parseSharePayload({ text: "  line one\r\nline two  " }))
      .toEqual({ url: null, draft: "line one\nline two", bookmarkUrl: null, images: [], skipped: [] });
  });

  it("a subject with text and no link: the subject above the text", () => {
    expect(parseSharePayload({ title: "Subject", text: "Body" }).draft).toBe("Subject\nBody");
  });

  it("images: kept for upload, unnamed ones named from their type, refused types listed", () => {
    const share = parseSharePayload({
      files: [image("photo.jpg", "image/jpeg"), image("1000034", "image/png"), image("IMG.HEIC", "image/heic"), image("doc.bin", "application/octet-stream")],
    });
    expect(share.draft).toBe("");
    expect(share.images.map((f) => f.name)).toEqual(["photo.jpg", "1000034.png"]);
    expect(share.images[1]!.type).toBe("image/png");
    expect(share.skipped).toEqual(["IMG.HEIC", "doc.bin"]);
  });

  it("images with a caption keep both", () => {
    const share = parseSharePayload({ text: "Whiteboard", files: [image("a.png", "image/png"), image("b.webp", "image/webp")] });
    expect(share.draft).toBe("Whiteboard");
    expect(share.images).toHaveLength(2);
  });
});

describe("asUploadableImage", () => {
  it("keeps a named image as it is and gives an unnamed one a stem", () => {
    const named = image("x.gif", "image/gif");
    expect(asUploadableImage(named, 0)).toBe(named);
    expect(asUploadableImage(image("", "image/jpeg"), 2)?.name).toBe("shared-3.jpg");
  });
});

describe("mergeShares", () => {
  it("joins several shares into one capture", () => {
    const a = parseSharePayload({ url: "https://a.example/" });
    const b = parseSharePayload({ text: "second", files: [image("p.png", "image/png")] });
    expect(mergeShares([a, b])).toEqual({ url: "https://a.example/", draft: "https://a.example/\n\nsecond", bookmarkUrl: null, images: b.images, skipped: [] });
    expect(mergeShares([])).toBeNull();
    expect(mergeShares([a])).toBe(a);
  });
});

describe("draftWithTitle", () => {
  it("puts the fetched page title above a bare URL", () => {
    const share = parseSharePayload({ url: "https://example.com/p" });
    expect(draftWithTitle(share, "  The Real Title ")).toBe("The Real Title\nhttps://example.com/p");
  });

  it("replaces a shared title and keeps the words after the link", () => {
    const share = parseSharePayload({ title: "Site", text: "note https://example.com/p" });
    expect(draftWithTitle(share, "Page title")).toBe("Page title\nhttps://example.com/p\n\nnote");
  });

  it("leaves the draft alone with no title or no link", () => {
    const link = parseSharePayload({ url: "https://example.com/p" });
    expect(draftWithTitle(link, null)).toBe(link.draft);
    expect(draftWithTitle(link, "https://example.com/p")).toBe(link.draft);
    const text = parseSharePayload({ text: "hi" });
    expect(draftWithTitle(text, "Title")).toBe("hi");
  });
});

describe("raw shares from each source", () => {
  it("reads a Web Share Target form: fields and every `images` file", () => {
    const form = new FormData();
    form.set("title", "T");
    form.set("text", "https://example.com");
    form.append("images", image("a.png", "image/png"));
    form.append("images", image("b.png", "image/png"));
    form.append("images", new File([], "empty.png", { type: "image/png" }));
    const raw = rawShareFromForm(form);
    expect(raw).toMatchObject({ title: "T", text: "https://example.com", url: null });
    expect(raw.files!.map((f) => f.name)).toEqual(["a.png", "b.png"]);
  });

  it("decodes an Android plugin file (base64)", async () => {
    const file = fileFromNative({ name: null, mimeType: "image/png", data: btoa("abc") }, 0);
    expect(file.name).toBe("shared-1");
    expect(file.type).toBe("image/png");
    expect(new TextDecoder().decode(new Uint8Array(await file.arrayBuffer()))).toBe("abc");
  });
});
