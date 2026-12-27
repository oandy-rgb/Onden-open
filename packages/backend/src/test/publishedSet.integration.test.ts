// What the publishing rule tells the owner and hands the site (modules/website/publishing/publishedSet.ts): the settings
// laid over a frozen snapshot, why a note cannot be put on the site, what is listed as left off, and page addresses.
// Which notes are on the site at all: publishBySpace and properties/publishSet.
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { blockedFromSite, leftOutNotes, overlaySiteConfig, readablePictureSources, uniquePublishedSlugs } from "../modules/website/publishing/publishedSet.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { setSiteConfig } from "./helpers/siteConfigFixture.js";
import { makeSpace, publishDefaultSpace, putInSpace } from "./helpers/spaceFixtures.js";

registerShippedModules();

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);

describe.skipIf(!isTestDb)("the publishing rule (DB)", () => {
  let ws = "";
  let owner: ActorCtx;
  beforeEach(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Published set', $1) RETURNING id::text`, [`pubset-${randomUUID()}`])).rows[0]!.id;
    owner = await persistActor(ws, { id: "owner-pubset", name: "Owner", role: "admin", type: "human" });
  });

  async function note(space: string, opts: { markdown?: string; flag?: "true" | "false"; hidden?: boolean; deleted?: boolean } = {}): Promise<string> {
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, hidden, deleted_at)
       VALUES ($1,'manual','content','N',$2,$3,$4,$5) RETURNING id::text`,
      [ws, randomUUID(), opts.markdown ?? "words", opts.hidden ?? false, opts.deleted ? new Date().toISOString() : null])).rows[0]!.id;
    await putInSpace(id, space);
    if (opts.flag) await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'_published',$3,'bool')`, [ws, id, opts.flag]);
    return id;
  }
  const defaultSpace = async () => (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;
  const space = (publish: boolean, members: ActorCtx[] = [owner]) =>
    makeSpace(ws, `s-${randomUUID()}`, members.map((m) => ({ id: m.id, permission: "edit" as const })), { publish, external_ai: false, backup: true });

  describe("the settings over a frozen snapshot", () => {
    const KEYS = ["brand", "tagline", "logo", "locale", "description", "favicon", "analytics_provider", "analytics_id", "custom_domain"] as const;
    const TOKENS = ["accent", "font", "darkMode"] as const;
    const STYLES = ["custom_css", "site_bg"] as const;
    const layer = (word: string) => ({
      ...Object.fromEntries(STYLES.map((k) => [k, `${word} ${k}`])),
      site: { ...Object.fromEntries(KEYS.map((k) => [k, `${word} ${k}`])), nav: [{ label: word }], allow_indexing: word === "frozen" },
      tokens: Object.fromEntries(TOKENS.map((k) => [k, `${word} ${k}`])),
    });
    type Laid = Record<string, unknown> & { site: Record<string, unknown>; tokens: Record<string, unknown> };
    const laid = async (frozen: Record<string, unknown> | null) => await overlaySiteConfig(ws, frozen) as Laid;

    it("what is set now wins over what the publish froze", async () => {
      const live = layer("live");
      await setSiteConfig(ws, { ...live.site, ...live.tokens, custom_css: "live custom_css", site_bg: "live site_bg" });
      expect(await laid({ ...layer("frozen"), extra: 1 })).toEqual({ ...live, extra: 1 });
    });

    it("a site switched back to being indexed is, whatever the publish froze", async () => {
      await setSiteConfig(ws, { allow_indexing: true });
      expect((await laid(layer("live"))).site.allow_indexing).toBe(true);
    });

    it("what is not set now stays as the publish froze it", async () => {
      expect(await laid(layer("frozen"))).toEqual(layer("frozen"));
    });

    it("with neither, the site is zh-TW, may be indexed and has nothing else", async () => {
      const out = await laid(null);
      expect(out.site).toEqual({
        brand: "", tagline: "", logo: "", nav: [], locale: "zh-TW", description: "", favicon: "", allow_indexing: true,
        analytics_provider: "", analytics_id: "", custom_domain: "",
      });
      expect([out.custom_css, out.site_bg]).toEqual(["", ""]);
    });

    it("a menu stored as text is read; one that cannot be read leaves the frozen menu", async () => {
      await setSiteConfig(ws, { nav: JSON.stringify([{ label: "typed" }]) });
      expect((await laid(layer("frozen"))).site.nav).toEqual([{ label: "typed" }]);
      await setSiteConfig(ws, { nav: "not a menu [" });
      expect((await laid(layer("frozen"))).site.nav).toEqual([{ label: "frozen" }]);
    });
  });

  it("says why a note marked 「發布」 would not appear, and nothing about one the person cannot read", async () => {
    const editor = await persistActor(ws, { id: "", name: "Editor", role: "editor", type: "human" });
    const open = await space(true, [owner, editor]), closed = await space(false, [owner, editor]), theirs = await space(true);
    const ids = {
      page: await note(open), kept: await note(open, { flag: "false" }), hidden: await note(open, { hidden: true }),
      trashed: await note(open, { deleted: true }), closed: await note(closed), unreadable: await note(theirs), unknown: randomUUID(),
      tag: await note(open),
    };
    await seedQ(`UPDATE content_nodes SET node_type = 'class_tag' WHERE id = $1`, [ids.tag]);
    const blocked = await blockedFromSite(ws, editor, Object.values(ids));
    expect(Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, blocked.get(id) ?? "can appear"]))).toEqual({
      page: "can appear", kept: "can appear", hidden: "hidden", trashed: "not_a_page", closed: "space_not_published",
      unreadable: "not_a_page", unknown: "not_a_page", tag: "not_a_page",
    });
  });

  it("lists what is left off with the space it is in, and tells nobody in particular nothing", async () => {
    await publishDefaultSpace(ws);
    const home = await defaultSpace(), other = await space(true);
    const inDefault = await note(home, { flag: "false" }), elsewhere = await note(other, { flag: "false" });
    const listed = await leftOutNotes(ws, owner);
    expect(listed.map((n) => [n.node_id, n.reason, n.space?.is_default])).toEqual([[inDefault, "kept_off", true], [elsewhere, "kept_off", false]]);
    expect(await leftOutNotes(ws, null)).toEqual([]);
    expect(await readablePictureSources(ws, null, new Set())).toEqual([]);
  });

  it("gives every page its own address: the default space's note keeps it, the others count on until one is free", async () => {
    const [mine, second] = [await note(await defaultSpace()), await note(await space(true))];
    const suffixed = `x-${second.slice(0, 6)}`;
    const rows = [
      { id: second, slug: "x" }, { id: mine, slug: "x" },
      { id: randomUUID(), slug: suffixed }, { id: randomUUID(), slug: `${suffixed}-2` }, { id: randomUUID(), slug: "y" },
    ];
    await uniquePublishedSlugs(rows);
    expect(rows.map((r) => r.slug)).toEqual([`${suffixed}-3`, "x", suffixed, `${suffixed}-2`, "y"]);
  });

  it("two clashing groups never end up at one address", async () => {
    // Both groups' first newcomer would take `x-<id6>`: the second has to see that the first took it.
    const shared = "abcdef";
    const rows = [
      { id: `11111111-0000-4000-8000-000000000001`, slug: "x" }, { id: `${shared}11-0000-4000-8000-000000000002`, slug: "x" },
      { id: `22222222-0000-4000-8000-000000000003`, slug: "x" }, { id: `${shared}22-0000-4000-8000-000000000004`, slug: "x" },
    ];
    await uniquePublishedSlugs(rows);
    expect(rows.map((r) => r.slug)).toEqual(["x", `x-${shared}`, "x-222222", `x-${shared}-2`]);
  });
});
