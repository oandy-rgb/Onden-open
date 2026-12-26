import { describe, expect, it, vi } from "vitest";
import { sitePagePaths } from "../../lib/siteStatic";
import { createSiteLoader } from "./_siteLoad";
import { createSiteApi } from "../../lib/siteApi";

const snapshot = (title: string) => ({ title, home_node_id: null, payload: { nodes: [], edges: [], presentation: {} } });
const ok = (title: string, etag: string | null) =>
  new Response(JSON.stringify(snapshot(title)), { status: 200, headers: etag ? { ETag: etag } : {} });

const loaderOver = (fetchImpl: unknown) => createSiteLoader(createSiteApi(fetchImpl as typeof fetch, "http://api"));
function loaderWith(...responses: Array<Response | Error>) {
  const queue = [...responses];
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
    const next = queue.shift()!;
    if (next instanceof Error) throw next;
    return next;
  });
  return { load: loaderOver(fetchImpl), fetchImpl };
}
const titleOf = (r: Awaited<ReturnType<ReturnType<typeof createSiteLoader>>>) => (r.kind === "ok" ? r.data.title : null);

describe("loadSite", () => {
  it("asks without a validator first, then reuses the kept copy on 304", async () => {
    const { load, fetchImpl } = loaderWith(ok("A", '"v1"'), new Response(null, { status: 304 }));
    const first = await load();
    const second = await load();
    expect(fetchImpl.mock.calls[0]![1]).toEqual({ redirect: "error" });
    expect(fetchImpl.mock.calls[1]![1]).toEqual({ redirect: "error", headers: { "If-None-Match": '"v1"' } });
    expect(second.kind === "ok" && first.kind === "ok" && second.data === first.data).toBe(true); // the same shaped copy, not parsed again
  });

  it("takes the new copy on 200 and validates against its ETag next", async () => {
    const { load, fetchImpl } = loaderWith(ok("A", '"v1"'), ok("B", '"v2"'), new Response(null, { status: 304 }));
    await load();
    expect(titleOf(await load())).toBe("B");
    expect(titleOf(await load())).toBe("B");
    expect(fetchImpl.mock.calls[2]![1]).toEqual({ redirect: "error", headers: { "If-None-Match": '"v2"' } });
  });

  it("reports an error when the API fails, and does not answer from a copy the server did not confirm", async () => {
    const { load } = loaderWith(ok("A", '"v1"'), new Response("boom", { status: 500 }), new Response(null, { status: 304 }), new Error("down"));
    await load();
    expect((await load()).kind).toBe("error");
    expect((await load()).kind).toBe("error"); // 304 with nothing kept is not usable
    expect((await load()).kind).toBe("error"); // unreachable
  });

  it("keeps no copy when the server sends no ETag", async () => {
    const { load, fetchImpl } = loaderWith(ok("A", null), ok("B", null));
    await load();
    expect(titleOf(await load())).toBe("B");
    expect(fetchImpl.mock.calls[1]![1]).toEqual({ redirect: "error" });
  });
});

describe("history rendering", () => {
  it("validates every page but downloads each unchanged edition only for the first wave of six workers", async () => {
    const releases = Array.from({ length: 19 }, (_, i) => ({ id: "release-" + i, at: "2026-12-01" }));
    const nodes = Array.from({ length: 100 }, (_, i) => ({
      id: String(i), slug: "n" + i, node_type: "content" as const, title: "Note " + i, markdown: "", releases,
    }));
    const paths = sitePagePaths({ nodes, tagSlugs: [] }).filter(path => path.startsWith("/site/history/"));
    let requests = 0, downloads = 0;
    const loadEdition = loaderOver(async (url: string, init?: RequestInit) => {
      requests++;
      const id = new URL(url).searchParams.get("edition")!;
      const tag = '"' + id + '"';
      if (new Headers(init?.headers).get("If-None-Match") === tag) return new Response(null, { status: 304 });
      downloads++;
      return ok(id, tag);
    });
    let cursor = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (cursor < paths.length) {
        const id = paths[cursor++]!.split("/")[3]!;
        expect(titleOf(await loadEdition(id))).toBe(id);
      }
    }));
    expect(requests).toBe(1900);
    expect(downloads).toBeLessThanOrEqual(releases.length * 6);
  });

  it("binds a late 304 to the requested edition while the next group starts", async () => {
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>(done => { resolve = done; });
    const responses = [ok("A", '"a"'), pending, ok("B", '"b"')];
    const load = loaderOver(async () => responses.shift()!);
    await load("a");
    const slow = load("a");
    expect(titleOf(await load("b"))).toBe("B");
    resolve(new Response(null, { status: 304 }));
    expect(titleOf(await slow)).toBe("A");
  });

  it("drops withdrawn content, never lending a validator to a different edition or serving on failure", async () => {
    const responses = [ok("public", '"old"'), ok("withdrawn", '"cut"'), new Response(null, { status: 503 }),
      ok("no copy", '"cut"'), ok("other", '"other"'), ok("back", '"cut"')];
    const validators: (string | null)[] = [];
    const load = loaderOver(async (_: string, init?: RequestInit) => {
      validators.push(new Headers(init?.headers).get("If-None-Match"));
      return responses.shift()!;
    });
    const results = [];
    for (const id of ["a", "a", "a", "a", "b", "a"]) results.push(titleOf(await load(id)));
    expect(results).toEqual(["public", "withdrawn", null, "no copy", "other", "back"]);
    expect(validators).toEqual([null, '"old"', '"cut"', null, null, null]);
  });
});
