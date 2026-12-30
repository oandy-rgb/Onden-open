// Copies that had the built-in tags deleted get them back hidden (browser/seedTags.ts hideRetiredSeedTags).
import { describe, it, expect, vi } from "vitest";

const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../browser/appState.js", () => ({
  readAppState: async (key: string) => kept.get(key),
  writeAppState: async (key: string, value: unknown) => { kept.set(key, value); },
}));

import { hideRetiredSeedTags } from "../browser/seedTags.js";

describe("hideRetiredSeedTags", () => {
  /** 「最近刪除」 with a deleted seed tag 「book」 (a), the person's own plain note also titled 「book」 (c), and another note (b). */
  function trash(refuse: string[] = []) {
    const calls: string[] = [];
    const fetchLocal = async (request: Request): Promise<Response> => {
      const path = new URL(request.url).pathname;
      calls.push(`${request.method} ${path}`);
      if (request.method === "GET") return Response.json({ notes: [{ id: "a", title: "book" }, { id: "b", title: "我刪的筆記" }, { id: "c", title: "book" }] });
      if (refuse.some((id) => path.includes(`/${id}/`) || path.endsWith(`/${id}`))) return new Response("{}", { status: 500 });
      return Response.json({});
    };
    return { calls, fetchLocal };
  }
  const onlyA = async (ids: string[]) => new Set(ids.filter((id) => id === "a"));

  it("brings the seed tags back from the trash hidden, once, and leaves the person's own deleted notes, even one named like a tag", async () => {
    kept.clear();
    const { calls, fetchLocal } = trash();
    const asked: string[][] = [];
    expect(await hideRetiredSeedTags(fetchLocal, "http://localhost", async (ids) => { asked.push(ids); return onlyA(ids); })).toBe(1);
    expect(asked).toEqual([["a", "c"]]);
    expect(calls).toEqual(["GET /api/history/deleted", "POST /api/nodes/a/undelete", "PATCH /api/nodes/a"]);
    expect(await hideRetiredSeedTags(fetchLocal, "http://localhost", onlyA)).toBe(0);
    expect(calls).toHaveLength(3);
  });

  it("does not count a tag it could not bring back, and tries again on the next open", async () => {
    kept.clear();
    const refused = trash(["a"]);
    expect(await hideRetiredSeedTags(refused.fetchLocal, "http://localhost", onlyA)).toBe(0);
    const later = trash();
    expect(await hideRetiredSeedTags(later.fetchLocal, "http://localhost", onlyA)).toBe(1);
    expect(later.calls).toEqual(["GET /api/history/deleted", "POST /api/nodes/a/undelete", "PATCH /api/nodes/a"]);
  });
});
