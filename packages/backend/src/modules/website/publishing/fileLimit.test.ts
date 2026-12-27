import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { itFailsBecause } from "../../../../../../scripts/lib/expectedFailure.mjs";
import type { BundleFile } from "./githubPages.js";
import { limitStaticFiles, oversizeMediaIds, STATIC_FILE_MAX_BYTES } from "./fileLimit.js";
import { retargetStaticSite } from "./staticSite.js";

const BIG = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4";
const SMALL = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.mp4";
const page = (lang: string) => `<html lang="${lang}"><body><p><video src="../../media/${BIG}" controls preload="none"></video></p><p><video src="../../media/${SMALL}" controls></video></p></body></html>`;
const files = (): BundleFile[] => [
  { path: "site/a/index.html", content: page("zh-TW") },
  { path: `media/${BIG}`, content: Buffer.alloc(11) },
  { path: `media/${SMALL}`, content: Buffer.alloc(5) },
];
const sizes = (fs: readonly BundleFile[]) => fs.map((f) => ({ path: f.path, bytes: typeof f.content === "string" ? f.content.length : f.content.length }));
// The push decides from sizes and never reads the big file; this mirrors it.
const limit = (fs: BundleFile[], origin: string, max: number) => {
  const tooBig = oversizeMediaIds(sizes(fs), max);
  return { files: limitStaticFiles(fs.filter((f) => !(f.path.startsWith("media/") && tooBig.has(f.path.slice(6)))), origin, tooBig), leftOut: [...tooBig] };
};

describe("limitStaticFiles", () => {
  it("leaves a file over the limit out and links its page back to the original site", () => {
    const { files: out, leftOut } = limit(files(), "https://notes.example/", 10);
    expect(leftOut).toEqual([BIG]);
    expect(out.map((f) => f.path)).toEqual(["site/a/index.html", `media/${SMALL}`]);
    const html = out[0]!.content as string;
    expect(html).toContain(`<a class="md-file-toolarge" href="https://notes.example/api/media/${BIG}" target="_blank" rel="noreferrer">這個檔案太大，到原站開啟</a>`);
    expect(html).toContain(`<video src="../../media/${SMALL}"`); // the small one is untouched
    expect(html).not.toContain(`src="../../media/${BIG}"`); // no player for the big one
  });

  it("uses the page's language, with English as the fallback", () => {
    const en = [{ path: "site/a/index.html", content: page("en") }, files()[1]!];
    expect(limit(en, "https://n.example", 10).files[0]!.content).toContain("This file is too large — open it on the original site");
  });

  it("a site with no address says so instead of linking nowhere", () => {
    const html = limit(files(), "", 10).files[0]!.content as string;
    expect(html).toContain("這個檔案太大，這個版本沒有附");
    expect(html).not.toContain("<a class=\"md-file-toolarge\"");
  });

  it("nothing over the limit: the files are returned as they are", () => {
    const { files: out, leftOut } = limit(files(), "https://n.example", 100);
    expect(leftOut).toEqual([]);
    expect(out).toEqual(files());
  });

  it("every kind of media counts: a big recording, PDF or picture is left out too", () => {
    const ids = ["c.webp", "d.mp3", "e.pdf"].map((end) => `cccccccccccccccccccccccccccccccc.${end.split(".")[1]}`);
    expect(limit(ids.map((id) => ({ path: `media/${id}`, content: Buffer.alloc(50) })), "https://n.example", 10).leftOut).toEqual(ids);
  });

  it("a link around a left-out picture holds no second link, and a link elsewhere keeps its address", () => {
    const html = `<html lang="en"><a href="../../media/${BIG}"><img src="../../media/${BIG}" alt=""></a><a href="../x/"><img src="../../media/${BIG}" alt=""></a><a href="../y/">plain</a></html>`;
    const out = limit([{ path: "site/a/index.html", content: html }, { path: `media/${BIG}`, content: Buffer.alloc(11) }], "https://n.example", 10).files[0]!.content as string;
    const missing = `<span class="md-file-toolarge">This file is too large to be in this copy</span>`;
    expect(out).toBe(`<html lang="en"><a class="md-file-toolarge" href="https://n.example/api/media/${BIG}" target="_blank" rel="noreferrer">${missing}</a><a href="../x/">${missing}</a><a href="../y/">plain</a></html>`);
  });
});

const run = (content: string, origin: string, path = "site/a/index.html") =>
  limitStaticFiles([{ path, content }], origin, new Set([BIG]))[0]!.content as string;

describe("which files are too big", () => {
  it("a file exactly at the limit goes, one byte more stays behind", () => {
    const at = (bytes: number) => oversizeMediaIds([{ path: `media/${BIG}`, bytes }]).has(BIG);
    expect(at(STATIC_FILE_MAX_BYTES)).toBe(false);
    expect(at(STATIC_FILE_MAX_BYTES + 1)).toBe(true);
  });

  it("only files under media/ are media, however long their name", () => {
    expect([...oversizeMediaIds([{ path: `notes/${BIG}`, bytes: 99 }, { path: BIG, bytes: 99 }], 10)]).toEqual([]);
  });
});

describe("what is pushed", () => {
  it("never includes a file that is too big, and reads the page's language wherever the tag names it", () => {
    const out = limitStaticFiles(
      [{ path: `media/${BIG}`, content: Buffer.alloc(1) }, { path: "site/a/index.html", content: `<html data-theme="dark" lang="en"><img src="../../media/${BIG}">` }],
      "https://n.example", new Set([BIG]));
    expect(out.map((f) => f.path)).toEqual(["site/a/index.html"]);
    expect(out[0]!.content).toContain("This file is too large");
  });
});

describe("the head of a page", () => {
  const head = `<html lang="en"><head><meta property="og:image" content="../../media/${BIG}"><link rel="icon" href="../../media/${BIG}#v=2"><meta name="x" content="../../media/${SMALL}"></head><body></body></html>`;

  it("a social picture and an icon that were left out are named on the original site", () => {
    const out = run(head, "https://notes.example");
    expect(out).toContain(`<meta property="og:image" content="https://notes.example/api/media/${BIG}">`);
    expect(out).toContain(`<link rel="icon" href="https://notes.example/api/media/${BIG}#v=2">`);
    expect(out).toContain(`content="../../media/${SMALL}"`);
  });

  it("with no address for the original site the head stays as it was", () => {
    expect(run(head, "")).toBe(head);
  });
});

describe("what a page says in place of a file left out", () => {
  it("an address with several trailing slashes still gives one slash", () => {
    expect(run(`<img src="../media/${BIG}">`, "https://n.example///")).toContain(`href="https://n.example/api/media/${BIG}"`);
  });

  it("the original site's address is written so it cannot end the attribute or open a tag", () => {
    const out = run(`<img src="../media/${BIG}">`, `https://n.example/"><script>&`);
    expect(out).toContain(`href="https://n.example/&quot;>&lt;script>&amp;/api/media/${BIG}"`);
  });

  it("a PDF opened at a page keeps the page", () => {
    expect(run(`<iframe src="../media/${BIG}#page=3"></iframe>`, "https://n.example")).toContain(`href="https://n.example/api/media/${BIG}#page=3"`);
  });

  it("a link to a left-out file with no address for the original site keeps its words and says why", () => {
    expect(run(`<html lang="en"><a href="../media/${BIG}">my talk</a></html>`, "")).toBe(
      `<html lang="en"><span class="md-file-toolarge">my talk (This file is too large to be in this copy)</span></html>`);
  });

  it("files that are not pages are left as they are", () => {
    const script = `const a = '<img src="../media/${BIG}">';`;
    expect(run(script, "https://n.example", "_astro/x.js")).toBe(script);
  });

  // Whatever mix of players, pictures and links a page holds: no address in it still points into the copy at a file that was left out,
  // every other file is still shown, and the words around them are untouched.
  it("any mix of them: no copy address of a left-out file survives, the others stay", () => {
    const element = fc.tuple(fc.constantFrom(BIG, SMALL), fc.constantFrom("", "#page=2", "#t=5"), fc.constantFrom("img", "video", "audio", "iframe", "a", "a-img"))
      .map(([file, tail, kind]) => {
        const at = `../../media/${file}${tail}`;
        const html = kind === "img" ? `<img src="${at}" alt="">` : kind === "a" ? `<a href="${at}">words</a>`
          : kind === "a-img" ? `<a href="${at}"><img src="${at}"></a>` : `<${kind} src="${at}" controls></${kind}>`;
        return { file, html };
      });
    fc.assert(fc.property(fc.array(element, { maxLength: 6 }), fc.constantFrom("https://n.example", ""), (elements, origin) => {
      const out = run(`<html lang="en"><body>${elements.map((e, i) => `<p>${i} ${e.html}</p>`).join("")}</body></html>`, origin);
      expect(out).not.toContain(`../media/${BIG}`);
      elements.forEach((e, i) => {
        expect(out).toContain(`<p>${i} `);
        if (e.file === SMALL) expect(out).toContain(e.html);
      });
      expect(out.split(`href="https://n.example/api/media/${BIG}`).length - 1).toBe(origin ? elements.filter((e) => e.file === BIG).length : 0);
    }));
  });
});

describe("an address with more than one parameter", () => {
  itFailsBecause(/to contain '#page=2&amp;view=FitH"'/)("FINDING #3585: a left-out PDF's link keeps its `&` as written in the page", () => {
    expect(run(`<iframe src="../media/${BIG}#page=2&amp;view=FitH"></iframe>`, "https://n.example")).toContain(`#page=2&amp;view=FitH"`);
  });
});

describe("the copy's feeds", () => {
  // The steps pagesPush takes: give the copy its own address, then leave the big files out.
  const push = (content: string, path: string) => {
    const facts = { liveOrigin: "https://notes.example", allowIndexing: true };
    const files = retargetStaticSite({ files: [{ path, content }], facts }, "https://me.pages.example/blog/");
    return limitStaticFiles(files, facts.liveOrigin, new Set([BIG]))[0]!.content as string;
  };

  itFailsBecause(/feed\.xml names a file the copy does not hold/)(
    "FINDING #3584: a podcast file left out of the copy is not named at the copy's address in feed.xml",
    () => {
      const feed = push(`<rss><item><enclosure url="https://notes.example/api/media/${BIG}" length="99" type="video/mp4"/></item></rss>`, "site/feed.xml");
      expect(feed.includes(`https://me.pages.example/blog/media/${BIG}`), "feed.xml names a file the copy does not hold").toBe(false);
    });
});
