// A fetched page or feed is read in the encoding it declares (services/declaredText.ts):
// Big5 named by the Content-Type header, an XML declaration or a <meta> tag.
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fetchAndParseFeed } from "../modules/rss/fetch.js";
import { declaredText } from "../services/declaredText.js";
import { fetchPageMeta } from "../services/pageMeta.js";

/** ASCII text and Big5 byte runs (hex, from iconv), joined. */
const bytes = (strings: TemplateStringsArray, ...hex: string[]) =>
  Buffer.concat(strings.flatMap((s, i) => [Buffer.from(s, "latin1"), Buffer.from(hex[i] ?? "", "hex")]));

const NEWS = "a578c657aabab773bb44"; // 台灣的新聞
const FIRST = "b2c4a440ab68aef8aea7"; // 第一則消息
const BOOKMARK = "aed1c5d2bcd0c344"; // 書籤標題

const feed = (declaration: string) => bytes`${Buffer.from(declaration).toString("hex")}<rss version="2.0"><channel><title>${NEWS}</title><item><title>${FIRST}</title><guid>1</guid></item></channel></rss>`;

const PAGES: Record<string, [type: string, body: Buffer]> = {
  "/header.xml": ["application/rss+xml; charset=Big5", feed("")],
  "/declared.xml": ["text/xml", feed(`<?xml version="1.0" encoding="Big5"?>`)],
  // A declaration readable as ASCII cannot be in a UTF-16 document (.NET writes `utf-16` over UTF-8 bytes).
  "/utf16-declared.xml": ["application/rss+xml", Buffer.from(`<?xml version="1.0" encoding="utf-16"?><rss version="2.0"><channel><title>台灣的新聞</title><item><title>第一則消息</title><guid>1</guid></item></channel></rss>`)],
  "/header.html": ["text/html; charset=\"big5\"", bytes`<title>${BOOKMARK}</title>`],
  "/meta.html": ["text/html", bytes`<meta charset=big5><title>${BOOKMARK}</title>`],
  "/equiv.html": ["text/html", bytes`<meta http-equiv="Content-Type" content="text/html; charset=big5"><title>${BOOKMARK}</title>`],
  "/ms950.html": ["text/html; charset=MS950", bytes`<title>${BOOKMARK}</title>`],
  // The header wins over the page's own tag; a name nothing knows reads as UTF-8.
  "/header-wins.html": ["text/html; charset=utf-8", Buffer.from(`<meta charset="big5"><title>書籤標題</title>`)],
  "/unknown.html": ["text/html; charset=no-such", Buffer.from(`<title>書籤標題</title>`)],
  "/bom.html": ["text/html; charset=big5", Buffer.from(`\ufeff<title>書籤標題</title>`)],
  "/windows950.html": ["text/html; charset=windows-950", bytes`<title>${BOOKMARK}</title>`],
  "/commented.html": ["text/html", Buffer.from(`<!-- <meta charset=big5> --><title>書籤標題</title>`)],
  "/latin1-default.html": ["text/html; charset=ISO-8859-1", Buffer.from(`<title>書籤標題</title>`)],
  "/utf16-declared.html": ["text/html", Buffer.from(`<?xml version="1.0" encoding="utf-16"?><title>書籤標題</title>`)],
  "/mention.html": ["text/html", Buffer.from(`<meta name="description" content="charset=big5"><title>書籤標題</title>`)],
};

let server: Server;
let base: string;
beforeAll(async () => {
  vi.stubEnv("SAFE_FETCH_ALLOW_PRIVATE", "1");
  server = createServer((req, res) => {
    const [type, body] = PAGES[req.url!]!;
    res.writeHead(200, { "content-type": type }).end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server.close(); vi.unstubAllEnvs(); });

describe("the declared encoding", () => {
  it("is not asked of JSON, and latin1 bytes that are no UTF-8 stay latin1", () => {
    expect(declaredText(Buffer.from(`{"a":"中文"}`), "application/json; charset=big5")).toBe(`{"a":"中文"}`);
    expect(declaredText(Buffer.from("caf\xe9", "latin1"), "text/plain; charset=iso-8859-1")).toBe("café");
  });

  it.each(["/header.xml", "/declared.xml", "/utf16-declared.xml"])("reads a feed as it is written: %s", async (path) => {
    const parsed = await fetchAndParseFeed(base + path);
    expect(parsed.title).toBe("台灣的新聞");
    expect(parsed.items.map((i) => i.title)).toEqual(["第一則消息"]);
  });

  it.each(Object.keys(PAGES).filter((p) => p.endsWith(".html")))("reads a bookmarked page: %s", async (path) => {
    expect((await fetchPageMeta(base + path, "host"))?.title).toBe("書籤標題");
  });
});
