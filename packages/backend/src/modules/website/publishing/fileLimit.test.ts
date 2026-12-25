import { describe, expect, it } from "vitest";
import type { BundleFile } from "./githubPages.js";
import { limitStaticFiles, oversizeMediaIds } from "./fileLimit.js";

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
