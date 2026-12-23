// The box model on the published pages (docs/architecture/proposals/site-boxes-2026-11-01.md): what each
// widget draws from the published notes, when it draws nothing, and
// golden output for the four home page styles × the four temperaments × light and dark.
import { renderToString } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { loadAllEnhancers } from "@onden/markdown";
import {
  BOX_IDS, HOME_PRESET_IDS, STYLE_PRESET_NAMES, WIDGETS, applyHomePreset, colorVars, defaultBoxes, picksOf, styleVars,
  type BoxId, type BoxPick, type HomePresetId, type SiteBoxes, type SiteStyle,
} from "@onden/site";
import { ArticleFrame, HomeBody, RecentFrame, SiteFoot, SiteHeader, TagFrame } from "./SiteFrames";
import { readSiteData, type SiteData } from "./siteModel";
import { Box } from "./SiteWidgets";
import { boxContext } from "./SiteFrames";
import { articleContent, siteFacts, tagFacts } from "./siteWidgetData";
import type { PublishedNode } from "../templates/publishedCore";

beforeAll(async () => { await loadAllEnhancers(); });

const node = (id: string, title: string, markdown: string, extra: Partial<PublishedNode> = {}): PublishedNode => ({
  id, node_type: "content", title, slug: id, markdown, created_at: "2026-02-03T04:00:00Z", updated_at: "2026-03-01T04:00:00Z", ...extra,
});

const nodes: PublishedNode[] = [
  node("home", "首頁", "# 首頁\n\n我在這裡種花也寫字。第二句。\n\n第二段。"),
  node("guide", "園藝入門", "# 園藝入門\n\n開始前先看註腳[^a]。\n\n## 土壤\n\n看 [[堆肥]]。\n\n## 澆水\n\n內文\n\n## 光線\n\n結尾[^b]\n\n[^a]: 第一個註腳。\n[^b]: 第二個註腳。", {
    tags: ["文章", "花園", "常青"], parent_id: "series", order_key: "a2", updated_at: "2025-12-20T04:00:00Z", created_at: "2025-12-01T04:00:00Z",
  }),
  node("compost", "堆肥", "# 堆肥\n\n落葉與廚餘，見 [[園藝入門]]。", { tags: ["花園", "精選", "幼苗"], parent_id: "series", order_key: "a3", updated_at: "2026-03-05T04:00:00Z" }),
  node("seed", "播種", "# 播種\n\n春天。", { tags: ["文章"], parent_id: "series", order_key: "a1", updated_at: "2026-01-10T04:00:00Z" }),
  node("series", "系列", "# 系列\n\n一組筆記。", { order_key: "a1", updated_at: "2026-01-02T04:00:00Z" }),
  node("tag-garden", "花園", "# 花園\n\n與植物有關的筆記。"),
];
const row = (id: string, date: string) => {
  const n = nodes.find((x) => x.id === id)!;
  return { id, title: n.title, slug: n.slug, date, fields: {}, image: "", excerpt: `${n.title}的摘要` };
};

function snapshot(over: { boxes?: Partial<SiteBoxes>; nodes?: PublishedNode[]; tagPages?: boolean; style?: Partial<SiteStyle>; home?: string | null } = {}) {
  return {
    title: "我的花園",
    home_node_id: over.home === undefined ? "home" : over.home,
    payload: {
      nodes: over.nodes ?? nodes,
      edges: [{ source_node_id: "compost", target_node_id: "guide", edge_type: "knowledge_link" as const }],
      presentation: {
        site: { brand: "我的花園", tagline: "慢慢長", locale: "zh-TW" },
        time_zone: "Asia/Taipei",
        design: {
          v: 3, rev: "r1", studio_draft: true, preset: "simple", date_tags: ["文章"], reading: { cover: true, preview: true }, legacy_home: null,
          style: { preset: "quiet", accent: "#3f7d6e", scheme: "system", ...over.style },
          css: "",
          boxes: { ...defaultBoxes(), ...over.boxes },
          resolved: {},
          tag_pages: over.tagPages === false ? {} : { "tag-garden": { name: "花園", slug: "garden", viewKind: "list", rows: [row("guide", "2025-12-01"), row("compost", "2026-02-03")] } },
          tag_names: { "tag-garden": "花園" },
        },
      },
    },
  };
}
const data = (over?: Parameters<typeof snapshot>[0]): SiteData => readSiteData(snapshot(over));
const article = (d: SiteData, id = "guide") => renderToString(<ArticleFrame data={d} node={d.nodes.find((n) => n.id === id)!} />);
/** The home page's own boxes: the note tree beside them lists every note, so it is left out. */
const home = (d: SiteData) => { const out = renderToString(<HomeBody data={d} />); return out.slice(out.indexOf('<div class="s-home ')); };

/** The article itself, without the columns beside it. */
const body = (html: string) => html.slice(html.indexOf("<article"));

describe("the pages of the site", () => {
  it("lists under the note tree only the tags that have a page, each counting the notes on it", () => {
    const list = (html: string) => new DOMParser().parseFromString(html, "text/html").querySelector(".s-space-tags");
    const tags = list(article(data()))!;
    expect(Array.from(tags.querySelectorAll("a"), (a) => [a.getAttribute("href"), a.textContent])).toEqual([["/site/tag/garden/", "#花園2"]]);
    expect(tags.textContent).not.toContain("常青"); // a tag without a page is named nowhere in the column
    expect(list(article(data({ tagPages: false })))).toBeNull();
    const d = data();
    const page = renderToString(<TagFrame data={d} tagId="tag-garden" page={d.design.tag_pages["tag-garden"]!} />);
    expect(list(page)!.querySelector('[aria-current="page"]')?.getAttribute("href")).toBe("/site/tag/garden/");
  });

  it("limits indentation without dropping a deeply nested article from the static tree", () => {
    const chain = Array.from({ length: 1000 }, (_, i) =>
      node(`lesson-${i}`, `課堂筆記第${i}篇`, "內文", { parent_id: i ? `lesson-${i - 1}` : null }));
    const input = snapshot({ nodes: chain, home: null, tagPages: false });
    const out = article(readSiteData(input), "lesson-999");
    const tree = out.match(/<nav class="s-tree".*?<\/nav>/s)?.[0] ?? "";
    expect(tree.match(/<a /g)).toHaveLength(chain.length);
    expect(tree.match(/<details open/g)).toHaveLength(8);
    expect(tree).toContain('href="/site/lesson-999" aria-current="page"');
    expect(Array.from(tree.matchAll(/href="\/site\/([^"]+)"/g), m => m[1])).toEqual(chain.map(n => n.slug));
  });

  it("opens only the current branch, leaving each parent independently readable", () => {
    const d = data({ nodes: [...nodes, node("soil", "土壤", "分類", { parent_id: "guide" }), node("leaf", "落葉", "秋天", { parent_id: "compost" })] });
    const tree = (html: string) => html.match(/<nav class="s-tree".*?<\/nav>/s)?.[0] ?? "";
    const branch = tree(article(d, "soil"));
    expect(branch.match(/<details open=""/g)).toHaveLength(2);
    expect(branch).toContain('<details data-branch="compost"><summary aria-label="堆肥"');
    expect(branch).toContain('href="/site/guide"');
    expect(branch.match(/aria-current="page"/g)).toHaveLength(1);
    expect(tree(article(d, "guide")).match(/<details open=""/g)).toHaveLength(2);
    expect(tree(home(d))).not.toContain("<details open");
  });

  it("keeps home, topics and the full recent list in one public space", () => {
    const input = snapshot();
    const d = readSiteData(input);
    const out = renderToString(<HomeBody data={d} />);
    const recent = renderToString(<RecentFrame data={d} />);
    for (const page of [out, recent]) {
      expect(page.match(/class="s-tree"/g)).toHaveLength(1);
      expect(page).toContain('aria-controls="s-space-notes"');
      expect(page).not.toContain("s-space-contents");
      expect(page).not.toContain('aria-current="page"');
      expect(page).not.toContain("<script");
    }
    expect(out).toMatch(/<h1[^>]*><a[^>]+href="\/site\/home"[^>]*>首頁<\/a><\/h1>/);
    expect(out).toContain('href="/site/tag/garden/"');
    expect(out).toContain("2 篇");
    const list = recent.slice(recent.indexOf('data-frame="recent"'));
    expect(list).toContain('href="/site/guide"');
    expect(list).not.toContain('href="/site/home"');
    expect(list).not.toContain('href="/site/tag-garden"');
  });

  it("respects the author's home boxes and a withdrawn introduction", () => {
    const input = snapshot({ boxes: { "home.hero": null, "home.list": [{ widget: "all", variant: "recent10" }] } });
    const out = home(readSiteData(input));
    expect(out).toContain("s-w--recent10");
    expect(out).not.toContain("s-intro");
    expect(out).not.toContain("s-topics");
    const withdrawn = snapshot({ nodes: nodes.filter(n => n.id !== "home"), tagPages: false });
    const page = home(readSiteData(withdrawn));
    expect(page).not.toContain('href="/site/home"');
    expect(page).not.toContain("我在這裡種花");
    expect(page).not.toContain("/site/tag/");
  });

  it("draws one layout whatever a stored design says about `space`, keeping what it stored", () => {
    const stored = [undefined, false, true].map((space) => {
      const input = snapshot({ boxes: { "note.left": { widget: "tree", variant: "tree" }, "note.right": null } });
      Object.assign(input.payload.presentation.design.reading, space === undefined ? {} : { space });
      return readSiteData(input);
    });
    const [first, ...rest] = stored.map((d) => [article(d), home(d), renderToString(<SiteHeader data={d} />)]);
    for (const other of rest) expect(other).toEqual(first);
    expect(first![0]).toContain('data-space-reader=""');
    expect(first![0]).toContain('class="s-tree"');
    expect(first![0]).toContain('class="s-toc"');
    // Nothing a stored design holds is lost on the way through validation.
    expect(stored[2]!.design.reading).toMatchObject({ space: true });
    expect(stored[1]!.design.reading).toMatchObject({ space: false });
    expect(stored[0]!.design.reading).not.toHaveProperty("space");
    expect(stored[0]!.design.boxes["note.left"]).toEqual({ widget: "tree", variant: "tree" });
    expect(stored[0]!.design.boxes["note.right"]).toBeNull();
  });

  it("opens an edition published before the layout choice existed, side boxes and all", () => {
    const input = snapshot({ boxes: { "note.left": { widget: "toc", variant: "list" }, "note.right": { widget: "sidenotes", variant: "margin" } } });
    const out = article(readSiteData(input));
    expect(out).toContain("s-article__body");
    expect(out).toContain("第一個註腳。");
    expect(out).not.toContain("s-sidenotes");
  });

  it("links the default note header to a public tag and keeps the tree on its page", () => {
    const input = snapshot();
    const d = readSiteData(input);
    const out = article(d);
    expect(body(out).match(/href="\/site\/tag\/garden\/"/g)).toHaveLength(1);
    expect(out).toContain("s-reading");
    expect(out).not.toContain(">常青<");
    const page = d.design.tag_pages["tag-garden"]!;
    const tag = renderToString(<TagFrame data={d} tagId="tag-garden" page={page} />);
    expect(tag).toContain("data-space-reader");
    expect(tag).toContain('aria-controls="s-space-notes"');
    expect(tag).not.toContain("s-space-contents");
    expect(tag).toContain("與植物有關的筆記。");
    const list = tag.slice(tag.indexOf('data-box="tag.list"'));
    expect(list).toContain('href="/site/guide"');
    expect(list).toContain('href="/site/compost"');
    expect(list).not.toContain('href="/site/seed"');
    expect(tag.match(/<nav class="s-tree".*?<\/nav>/s)?.[0]).not.toContain('aria-current="page"');
  });

  it("only adds links to a list that includes the article, respecting hidden boxes", () => {
    for (const boxes of [{ "note.meta": null }, { "tag.list": null }]) {
      const input = snapshot({ boxes });
      expect(article(readSiteData(input))).not.toContain("s-article__tags");
    }
    const input = snapshot();
    const d = readSiteData(input);
    d.design.tag_pages["tag-garden"]!.rows = [row("compost", "2026-02-03")];
    expect(article(d)).not.toContain("s-article__tags");
    expect(article(d, "compost")).toContain('href="/site/tag/garden/"');
    const noTags = snapshot({ tagPages: false });
    expect(article(readSiteData(noTags))).not.toContain("s-article__tags");
  });

  it("uses the live tag address for old editions and omits a retired destination", () => {
    const input = snapshot();
    const edition = readSiteData(input);
    const live = data();
    const old = () => body(renderToString(<ArticleFrame data={edition} node={edition.nodes[1]!} liveDesign={live.design} />));
    live.design.tag_pages["tag-garden"]!.slug = "new-garden";
    expect(old()).toContain('href="/site/tag/new-garden/"');
    expect(old()).not.toContain('href="/site/tag/garden/"');
    delete live.design.tag_pages["tag-garden"];
    expect(old()).not.toContain("s-article__tags");
  });

  it("leaves the tree out when no note has a child: it would repeat the home page's list", () => {
    const flat = [node("guide", "今日", "今天"), node("next", "下一天", "明天")];
    const out = article(readSiteData(snapshot({ nodes: flat, tagPages: false })));
    expect(out).not.toContain('class="s-tree"');
    expect(out).not.toContain("s-space-notes"); // nothing else to show, so no column
    expect(out).not.toContain('class="s-toc"');
  });

  it("keeps the tags in the left column of a site with no hierarchy, under one label", () => {
    const flat = [node("guide", "今日", "今天", { tags: ["花園"] }), node("next", "下一天", "明天", { tags: ["花園"] })];
    const column = new DOMParser().parseFromString(article(readSiteData(snapshot({ nodes: flat }))), "text/html").querySelector(".s-space-notes")!;
    expect(column.querySelector(".s-tree")).toBeNull();
    expect(column.querySelector("h2")?.textContent).toBe("主題");
    expect(column.querySelector("h3")).toBeNull();
    expect(column.querySelectorAll(".s-space-tags a")).toHaveLength(1);
  });
});

describe("the default site reads like a notes garden", () => {
  const d = data();
  const out = home(d);

  it("home: the self-introduction first, then recent updates, topics and all articles by year", () => {
    expect(out).toContain("我在這裡種花也寫字。");
    const order = ["s-w--intro", "s-w--recent", "s-w--topics", "s-w--all"].map((m) => out.indexOf(m));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(out).toContain("最近更新");
    expect(out).toContain(">3月5日</time>"); // newest first, the latest year left out
    expect(out).toContain(">2025年12月20日</time>"); // an earlier year is told
    expect(out.indexOf("堆肥")).toBeLessThan(out.indexOf("園藝入門"));
    expect(out).toContain('class="s-year__label">2025</h3>'); // by year
    expect(out).toContain('href="/site/tag/garden/"'); // topics link to the tag page
    expect(out).toContain("2 篇");
  });

  it("the home note is not listed as an article, and neither is a tag's own note", () => {
    const recent = out.slice(out.indexOf("s-w--recent"), out.indexOf("s-w--topics"));
    expect(recent).not.toContain("首頁");
    expect(recent).not.toContain('href="/site/tag-garden"');
  });

  it("article: meta is the date and reading time, the tree and contents beside the text, footnotes under it, backlinks with their sentence and neighbours at the end", () => {
    const a = article(d);
    expect(a).toContain('class="s-tree"');
    expect(a).toContain('class="s-toc"');
    expect(a).toContain("第一個註腳。");
    expect(a).toContain('class="s-backlinks"');
    expect(a).toContain("s-backlinks__context");
    expect(a).toContain('rel="prev"');
    expect(a).toContain("約 1 分鐘讀完");
    expect(body(a).match(/href="\/site\/tag\/garden\/"/g)).toHaveLength(1); // the shortcut back to the tag's list
  });

  it("tag page: the description, the notes by year, and a feed for only this tag", () => {
    const t = renderToString(<TagFrame data={d} tagId="tag-garden" page={d.design.tag_pages["tag-garden"]!} />);
    expect(t).toContain("與植物有關的筆記。");
    expect(t).toContain('class="s-year__label">2026</h3>');
    expect(t).toContain('href="/site/tag/garden/feed.xml"');
  });

  it("foot: copyright, RSS and the light/dark button; header: the site name and the search", () => {
    const foot = renderToString(<SiteFoot data={d} />);
    expect(foot).toContain("© 2026 我的花園");
    expect(foot).toContain('href="/site/feed.xml"');
    expect(foot).toContain("data-s-scheme");
    const head = renderToString(<SiteHeader data={d} />);
    expect(head).toContain("我的花園");
    expect(head).toContain("data-s-search");
  });
});

describe("a widget with nothing to show draws nothing", () => {
  const widgetBox = (id: BoxId, pick: BoxPick, over?: Parameters<typeof snapshot>[0]) => data({ ...over, boxes: { [id]: id === "home.list" ? [pick] : pick } as Partial<SiteBoxes> });

  it("the self-introduction needs a home note or a 關於 note with prose", () => {
    const none = widgetBox("home.hero", { widget: "intro", variant: "paragraph" }, { home: null, nodes: nodes.filter((n) => n.id !== "home") });
    expect(home(none)).not.toContain("s-w--intro");
    const about = node("about", "關於", "# 關於\n\n我是誰。");
    expect(home(widgetBox("home.hero", { widget: "intro", variant: "paragraph" }, { home: null, nodes: [...nodes.filter((n) => n.id !== "home"), about] }))).toContain("我是誰。");
    const bare = node("home", "首頁", "# 首頁");
    expect(home(widgetBox("home.hero", { widget: "intro", variant: "paragraph" }, { nodes: [bare, ...nodes.slice(1)] }))).not.toContain("s-w--intro");
  });

  it("topics need tag pages; featured needs notes tagged 精選; recent and all need articles", () => {
    expect(home(widgetBox("home.list", { widget: "topics", variant: "list" }, { tagPages: false }))).not.toContain("s-topics");
    expect(home(widgetBox("home.list", { widget: "featured", variant: "list" }))).toContain("堆肥");
    const unfeatured = nodes.map((n) => ({ ...n, tags: (n.tags ?? []).filter((t) => t !== "精選") }));
    expect(home(widgetBox("home.list", { widget: "featured", variant: "list" }, { nodes: unfeatured }))).not.toContain("s-w--featured");
    const alone = [nodes[0]!, nodes[5]!];
    expect(home(widgetBox("home.list", { widget: "recent", variant: "list" }, { nodes: alone }))).not.toContain("s-w--recent");
  });

  it("a box whose widgets all have nothing to show is not drawn at all", () => {
    const bare = data({ boxes: { "home.hero": null, "home.list": [{ widget: "featured", variant: "list" }] }, nodes: nodes.map((n) => ({ ...n, tags: [] })) });
    expect(home(bare)).not.toContain("s-box");
  });

  it("contents need three headings; backlinks need links in", () => {
    const d = data();
    const few = node("few", "短文", "# 短文\n\n## 一\n\n## 二\n\n內文");
    const three = node("three", "三節", "# 三節\n\n## 一\n\n## 二\n\n## 三\n\n內文");
    const all = { ...d, nodes: [...d.nodes, few, three] };
    expect(article(all, "few")).not.toContain("s-toc");
    expect(article(all, "three")).toContain("s-toc");
    expect(article(all, "seed")).not.toContain("s-backlinks");
    expect(articleContent(all, all.nodes.find((n) => n.id === "three")!).toc).toHaveLength(3);
  });

  it("the light/dark button shows only when the site follows the reader's system", () => {
    expect(renderToString(<SiteFoot data={data({ style: { scheme: "light" } })} />)).not.toContain("data-s-scheme");
    expect(renderToString(<SiteFoot data={data()} />)).toContain("data-s-scheme");
  });

  it("an empty header or foot box draws no header or foot", () => {
    const d = data({ boxes: { header: null, foot: [] } });
    expect(renderToString(<SiteHeader data={d} />)).toBe("");
    expect(renderToString(<SiteFoot data={d} />)).toBe("");
  });

  it("the website screen keeps the box and says why, instead of drawing nothing", () => {
    const d = data({ boxes: { "home.hero": null, "home.list": [{ widget: "featured", variant: "list" }] }, nodes: nodes.map((n) => ({ ...n, tags: [] })) });
    const shown = renderToString(<Box id="home.list" ctx={boxContext(d, {}, { emptyLabel: "留空" })} />);
    expect(shown).toContain("s-w--missing");
    expect(shown).toContain("需要標了「精選」的已發布筆記");
    expect(renderToString(<Box id="home.hero" ctx={boxContext(d, {}, { emptyLabel: "留空" })} />)).toContain("留空");
  });
});

describe("widgets", () => {
  it("meta looks: 日期・閱讀時間, 日期・標籤, 全部, 成熟度・日期; a note without a date tag says 更新於", () => {
    const meta = (variant: string, id = "guide") => article(data({ boxes: { "note.meta": { widget: "meta", variant } } }), id);
    expect(meta("date-reading")).toContain("2025-12-01");
    expect(meta("date-reading")).toContain("約 1 分鐘讀完");
    expect(meta("date-tags")).toContain("s-article__tags");
    expect(meta("date-tags")).not.toContain("s-reading");
    expect(meta("all")).toContain("s-article__tags");
    expect(meta("all")).toContain("s-reading");
    expect(meta("maturity-date")).toContain('data-level="3"');
    expect(meta("date-reading", "compost")).toContain("更新於 2026年3月5日");
  });

  it("all articles: by year, the last 10, with the growth stage", () => {
    const list = (variant: string) => home(data({ boxes: { "home.hero": null, "home.list": [{ widget: "all", variant }] } }));
    expect(list("byYear")).toContain("s-year__label");
    const many = Array.from({ length: 14 }, (_, i) => node(`n${i}`, `筆記${i}`, `# 筆記${i}\n\n字`, { updated_at: `2026-03-${String(10 + i).padStart(2, "0")}T00:00:00Z` }));
    const ten = home(data({ nodes: [...nodes, ...many], boxes: { "home.hero": null, "home.list": [{ widget: "all", variant: "recent10" }] } }));
    const [shown, rest = ""] = ten.split("<details");
    expect((shown.match(/href="\/site\/n\d+"/g) ?? [])).toHaveLength(10);
    expect((rest.match(/href="\/site\/n\d+"/g) ?? [])).toHaveLength(4); // the other four are one tap away, not missing
    const stage = list("maturity");
    expect(stage).toContain('data-level="3"'); // 常青
    expect(stage).toContain('data-level="1"'); // 幼苗
  });

  it("the latest article is the newest by creation date", () => {
    const fresh = node("fresh", "新的一篇", "# 新的一篇\n\n剛寫好。", { created_at: "2026-05-01T00:00:00Z" });
    const out = home(data({ nodes: [...nodes, fresh], boxes: { "home.hero": null, "home.list": [{ widget: "latest", variant: "card" }] } }));
    expect(out).toContain("新的一篇");
    expect(out).toContain("剛寫好。");
  });

  it("backlinks can leave out the quoted sentence", () => {
    expect(article(data({ boxes: { "note.end": [{ widget: "backlinks", variant: "titles" }] } }))).not.toContain("s-backlinks__context");
  });

  it("subscribe links the site's feed; the tag page's feed link is that tag's own", () => {
    expect(home(data({ boxes: { "home.hero": { widget: "subscribe", variant: "rss" } } }))).toContain('href="/site/feed.xml"');
  });

  it("the footnote section of the text speaks the site's language, not English", () => {
    const zh = article(data());
    expect(zh).toContain("註腳");
    expect(zh).not.toContain("Footnotes");
    const en = readSiteData({ ...snapshot(), payload: { ...snapshot().payload, presentation: { ...snapshot().payload.presentation, site: { brand: "G", locale: "en" } } } });
    expect(article(en)).toContain("Footnotes");
  });
});

describe("folding on a narrow screen", () => {
  it("folds with CSS and native disclosures only, no script", () => {
    const a = article(data());
    expect(a).toContain("s-space-fold");
    expect(a.replace(/<script type="application\/json"[\s\S]*?<\/script>/g, "")).not.toContain("<script"); // only the link-preview data
  });
});

describe("every home page style, every temperament, light and dark", () => {
  const colors = ["--s-bg", "--s-text", "--s-link", "--s-muted", "--s-border"] as const;

  it.each(HOME_PRESET_IDS)("home page style %s draws", (id: HomePresetId) => {
    const d = data({ boxes: applyHomePreset(defaultBoxes(), id) });
    expect(home(d)).toMatchSnapshot();
  });

  it.each(STYLE_PRESET_NAMES)("temperament %s: type and colours, light and dark", (preset) => {
    const style: SiteStyle = { preset, accent: "#3f7d6e", scheme: "system" };
    const vars = styleVars(style, { mode: "light" });
    const golden = {
      font: vars["--s-font-b"], measure: vars["--s-measure"], base: vars["--s-base"],
      light: Object.fromEntries(colors.map((c) => [c, colorVars(style, "light")[c]])),
      dark: Object.fromEntries(colors.map((c) => [c, colorVars(style, "dark")[c]])),
    };
    expect(golden).toMatchSnapshot();
  });

  it("each of the four styles is complete: every box is a known one and every widget in them draws on this site", () => {
    for (const id of HOME_PRESET_IDS) {
      const boxes = applyHomePreset(defaultBoxes(), id);
      const d = data({ boxes });
      const facts = siteFacts(d);
      for (const box of BOX_IDS) for (const p of picksOf(boxes, box)) {
        const w = WIDGETS.get(p.widget)!;
        if (box.startsWith("home")) expect(w.ready ? w.ready(facts) : true, `${id}: ${p.widget}`).toBe(true);
      }
      expect(tagFacts(d, "tag-garden").tagDescription).toBe(true);
    }
  });
});
