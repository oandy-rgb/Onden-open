// The server-rendered bodies of the published pages: the home page, the article
// frame and the tag frame, plus the header and the foot. Every page is laid out
// like the app's note page: the note tree, the text, the article's contents.
// What sits above and below the text is a set of boxes (@onden/site boxes.ts)
// filled with widgets (SiteWidgets.tsx); the old
// free-form Puck home page is drawn only while the design says so
// (`usesLegacyHome`). Plain React with no hooks and no `client:` directive:
// Astro renders it to HTML.
import type { ReactNode } from "react";
import { Render } from "@puckeditor/core/rsc";
import { noteSummary } from "@onden/markdown";
import { createPuckConfig, type SiteNote, type SiteRenderMeta } from "@onden/site/react";
import { TOC_MIN_HEADINGS, cleanListDate, picksOf, usesLegacyHome, withImplicitStacks, type SiteTagPage } from "@onden/site";
import { formatSiteDay, makeT, resolveMediaSrc, resolveNavItem, type PublishedNode } from "../templates";
import { dateTimeId } from "../../lib/localDate";
import { siteName } from "../../lib/siteName";
import { editionPath, graphPath, recentPath } from "../../lib/siteStatic";
import { sitePathFor } from "@onden/markdown";
import { makeSiteMarkdown } from "./siteMarkdown";
import { Img, Link, Pressable, TextField } from "../ui";
import "../../styles/previewTable.css";
import "../noteText.css";
import "./siteFrame.css";
import "./siteReading.css";
import {
  folderTrail, hasBody, isoDay, noteTree, notesUnder, notePath, PATH_SEPARATOR, pagePreviews, previewsScriptText, previewTargetsOf, backlinksOf, type SiteData,
} from "./siteModel";
import { articlesOf, byUpdated, articleContent, articleFacts, siteFacts, tagFacts, topicsOf, listDay } from "./siteWidgetData";
import { Connections, SiteGraph } from "./SiteGraph";
import { SpaceNavigation } from "./SpaceNavigation";
import { Box, Contents, NoteRows, NoteTreeList, SiteTagList, type BoxContext } from "./SiteWidgets";

const puckConfig = createPuckConfig();

const localeOf = (data: SiteData): string | undefined => (typeof data.site.locale === "string" ? data.site.locale : undefined);

/** What the home components read (`puck.metadata`) and what every widget reads to draw
 *  text: the published notes by id, the rows fixed at publish, tag names, and the two page-level functions. */
export function siteRenderMeta(data: SiteData): SiteRenderMeta {
  const renderMarkdown = makeSiteMarkdown(data.nodes, { locale: localeOf(data), diagrams: data.diagrams });
  const notes: Record<string, SiteNote> = Object.fromEntries(data.nodes.map((n) => [n.id, n]));
  return {
    notes,
    resolved: data.design.resolved,
    tagNames: data.design.tag_names,
    renderMarkdown: (markdown) => renderMarkdown(markdown),
    hrefFor: (slug) => notePath(data.nodes, slug),
  };
}

type PageKind = { node?: PublishedNode; liveDesign?: SiteData["design"]; tag?: { id: string; page: SiteTagPage } };

/** The context the boxes of one page draw with. `editing` is the website screen's. */
export function boxContext(data: SiteData, page: PageKind = {}, editing?: BoxContext["editing"]): BoxContext {
  const article = page.node && articleContent(data, page.node);
  return {
    article,
    data,
    t: makeT(localeOf(data)),
    meta: siteRenderMeta(data),
    facts: page.node ? articleFacts(data, page.node) : page.tag ? tagFacts(data, page.tag.id) : siteFacts(data),
    ...page,
    ...(editing && { editing }),
  };
}

export function HomeBody({ data, editing }: { data: SiteData; editing?: BoxContext["editing"] }) {
  if (usesLegacyHome(data.design)) {
    return (
      <div className="s-home">
        <Render config={puckConfig} data={withImplicitStacks(data.design.legacy_home!) as never} metadata={siteRenderMeta(data)} />
      </div>
    );
  }
  const ctx = boxContext(data, {}, editing);
  return (
    <SpaceIndex ctx={ctx}>
      <div className="s-home s-home--boxes" data-frame="home">
        <Box id="home.hero" ctx={ctx} />
        <Box id="home.list" ctx={ctx} />
      </div>
    </SpaceIndex>
  );
}

// ── Header and foot ─────────────────────────────────────────────────────

/** The header box: the site name (or logo), the tagline, the navigation links and the search.
 *  Over the old free-form home page it is drawn as that page always had it. `preview` is the app's
 *  own drawing of the site, where no script runs to show the search button. */
export function SiteHeader({ data, editing, oldHomePage, preview }: { data: SiteData; editing?: BoxContext["editing"]; oldHomePage?: boolean; preview?: boolean }): ReactNode {
  const [pick] = picksOf(data.design.boxes, "header");
  if (!pick) return editing ? <header className="s-frame-header s-box--empty" data-box="header">{editing.emptyLabel}</header> : null;
  const site = data.site;
  const brand = siteName(site.brand, data.title);
  const t = makeT(localeOf(data));
  const links = (site.nav ?? []).flatMap((item) => {
    const { label, node } = resolveNavItem(item, data.nodes);
    const path = node ? sitePathFor(node.id, data.nodes) : null;
    return path && label ? [{ label, href: path }] : [];
  });
  links.push({ label: t("recentlyUpdated"), href: recentPath });
  if (!oldHomePage) links.push({ label: t("siteGraph"), href: graphPath });
  return (
    <header className={`s-frame-header s-frame-header--${pick.variant}`} data-box="header" data-widget="nav" data-variant={pick.variant} data-index={0}>
      <div className="s-frame-header__inner">
        <Link className="s-frame-brand" href="/site/">
          {typeof site.logo === "string" && site.logo !== ""
            ? <Img loading="eager" decoding="auto" className="s-frame-brand__logo" src={site.logo} alt={brand} />
            : <span className="s-frame-brand__name">{brand}</span>}
        </Link>
        {site.tagline && pick.variant !== "minimal" ? <p className="s-frame-tagline">{site.tagline}</p> : null}
        {pick.variant !== "minimal" ? (
          <nav className="s-frame-nav" aria-label={t("navigation")}>
            {links.map((item) => <Link key={item.href} href={item.href}>{item.label}</Link>)}
          </nav>
        ) : null}
        {/* Hidden until SiteSearch.astro's script runs: without script the button would do nothing. */}
        <Pressable className="s-search__open" data-s-search-open hidden={!preview || oldHomePage}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="m10.5 10.5 3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          <span className="s-search__open-label">{t("searchOpen")}</span>
          <kbd className="s-search__key" aria-hidden="true">Ctrl K</kbd>
        </Pressable>
        <div className="s-search" role="search" popover="auto" data-s-search aria-label={t("searchOpen")}
          data-no-results={t("noResults")} data-building={t("searchBuilding")} data-more={t("searchMore")}>
          <div className="s-search__bar">
            <TextField className="s-search__input" type="search" aria-label={t("searchOpen")} placeholder={t("search")} autoComplete="off" />
            <Pressable className="s-search__close" data-s-search-close aria-label={t("searchClose")}>×</Pressable>
          </div>
          <div className="s-search__results" />
        </div>
      </div>
    </header>
  );
}

/** The foot box: its widgets side by side. Not drawn when it is empty or nothing in it has anything to show. */
export function SiteFoot({ data, editing }: { data: SiteData; editing?: BoxContext["editing"] }): ReactNode {
  return <Box id="foot" ctx={boxContext(data, {}, editing)} as="footer" className="s-frame-footer" />;
}

export function NotFoundFrame({ data, children }: { data: SiteData; children?: ReactNode }) {
  return <SpaceIndex ctx={boxContext(data)}>{children}</SpaceIndex>;
}

export function GraphFrame({ data }: { data: SiteData }) {
  const ctx = boxContext(data);
  return <SpaceIndex ctx={ctx}><SiteGraph data={data} t={ctx.t} /></SpaceIndex>;
}

/** The full list uses the same public articles, ordering and rows as the home widget. */
export function RecentFrame({ data }: { data: SiteData }) {
  const ctx = boxContext(data);
  const notes = articlesOf(data).sort(byUpdated);
  return (
    <SpaceIndex ctx={ctx}>
      <div className="s-recent" data-frame="recent" data-pagefind-ignore="">
        <h1 className="s-recent__title">{ctx.t("recentlyUpdated")}</h1>
        {notes.length ? <NoteRows notes={notes} ctx={ctx} /> : <p>{ctx.t("noArticles")}</p>}
      </div>
    </SpaceIndex>
  );
}

// ── Article frame ───────────────────────────────────────────────────────

/** The notes under a folder-like note: its page when it has no text, the list after its text when it has. A note made to
 *  hold others (a course, a folder) is a page of its own on the site, not an empty article. */
function ChildNotes({ data, node, notes, titled }: { data: SiteData; node: PublishedNode; notes: PublishedNode[]; titled: boolean }): ReactNode {
  const t = makeT(localeOf(data));
  return (
    <section className="s-children" aria-label={t("childNotes")} data-pagefind-ignore="" data-folder={node.id}>
      {titled ? <h2 className="s-frame-label">{t("childNotes")}</h2> : null}
      <ul className="s-list s-list--notes s-children__list">
        {notes.map((child) => (
          <li key={child.id}>
            <span className="s-row__name"><Link href={notePath(data.nodes, child.slug)}>{child.title}</Link></span>
            {child.updated_at ? <time className="s-date">{listDay(data, child.updated_at)}</time> : null}
            {hasBody(child) ? <p className="s-row__summary">{noteSummary(child.markdown, { title: child.title, maxLen: 80 })}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The left column. Notes with no hierarchy at all would make the tree the home page's list
 *  over again, so it is left out; a site with neither a tree nor tags has no left column. */
function SpaceNotes({ ctx }: { ctx: BoxContext }) {
  const tree = noteTree(ctx.data.nodes).some((item) => item.children.length > 0);
  if (!tree && !topicsOf(ctx.data).length) return null;
  return (
    <SpaceNavigation side="notes" label={ctx.t(tree ? "allNotes" : "topics")}>
      {tree && <NoteTreeList ctx={ctx} />}
      <SiteTagList ctx={ctx} titled={tree} />
    </SpaceNavigation>
  );
}

/** The indexes have no current article or table of contents. The owner's
 *  widgets stay in order inside the same reading column as an article. */
function SpaceIndex({ ctx, children }: { ctx: BoxContext; children: ReactNode }) {
  return (
    <div className="s-article-layout" data-space-reader="" data-list-date={cleanListDate(ctx.data.design.list_date) ?? "same"}>
      {ctx.data.nodes.length > 0 && <SpaceNotes ctx={ctx} />}
      {children}
    </div>
  );
}

export function ArticleFrame({ data, node, editing, liveDesign }: {
  data: SiteData; node: PublishedNode; editing?: BoxContext["editing"]; liveDesign?: SiteData["design"];
}) {
  const { design, nodes } = data;
  const ctx = boxContext(data, { node, liveDesign }, editing);
  const renderMarkdown = makeSiteMarkdown(nodes, { locale: localeOf(data), diagrams: data.diagrams });
  const { image, body } = ctx.article!;
  const t = makeT(localeOf(data));
  const trail = folderTrail(node, nodes);
  const children = notesUnder(node, nodes);
  const hasText = hasBody(node);
  // The cards of the notes this page links to, and only those (no site-wide index).
  const previews = design.reading.preview
    ? pagePreviews(previewTargetsOf(node, nodes, backlinksOf(node, nodes, data.edges)), localeOf(data), data.timeZone, data.dayStartHour)
    : null;

  return (
    <div className="s-article-layout" data-frame="article" data-space-reader="" data-list-date={cleanListDate(data.design.list_date) ?? "same"}>
      <SpaceNotes ctx={ctx} />
      {ctx.article!.toc.length >= TOC_MIN_HEADINGS && (
        <SpaceNavigation side="contents" label={t("onThisPage")}><Contents ctx={ctx} /></SpaceNavigation>
      )}
      <article className="s-article" data-pagefind-body="">
        {/* The path as an element's text, not as an attribute value: Pagefind splits an attribute on commas and colons, a title may hold both. */}
        {trail.length > 0 ? <span data-pagefind-meta="path" data-pagefind-ignore="" hidden>{trail.map((a) => a.title).join(PATH_SEPARATOR)}</span> : null}
        {trail.length > 0 ? (
          <nav className="s-breadcrumb" aria-label={t("breadcrumb")} data-pagefind-ignore="">
            <ol>{trail.map((a) => <li key={a.id}><Link href={notePath(nodes, a.slug)}>{a.title}</Link></li>)}</ol>
          </nav>
        ) : null}
        {image ? <Img loading="eager" decoding="auto" className="s-article__cover" src={resolveMediaSrc(image)} alt="" /> : null}
        <header className="s-article__head">
          <h1 className="s-article__title">{node.title}</h1>
          <Box id="note.meta" ctx={ctx} className="s-article__meta-box" />
        </header>
        {hasText ? <div className="s-article__body obsidian-preview--md">{renderMarkdown(body, node.id)}</div> : null}
        {children.length > 0 ? <ChildNotes data={data} node={node} notes={children} titled={hasText} /> : null}
        {!hasText && children.length === 0 ? <p className="s-article__empty">{t("noText")}</p> : null}
        <Box id="note.end" ctx={ctx} className="s-article__end" />
        {!liveDesign && <Connections data={data} node={node} t={t} />}
        {node.releases?.length ? (
          <details className="s-releases" data-pagefind-ignore="">
            <summary>{t("releases")}</summary>
            <ol>{node.releases.map(({ at, id }) => {
              const date = <time dateTime={at}>{formatSiteDay(isoDay(at, data.timeZone, 0), localeOf(data))} {dateTimeId(new Date(at), data.timeZone).slice(11)}</time>;
              return <li key={id ?? "current"}>{id ? <Link href={editionPath(id, node.slug)}>{date}</Link> : date}</li>;
            })}</ol>
          </details>
        ) : null}
      </article>
      {previews && Object.keys(previews.notes).length > 0 ? (
        <script type="application/json" id="s-previews" dangerouslySetInnerHTML={{ __html: previewsScriptText(previews) }} />
      ) : null}
    </div>
  );
}

// ── Tag frame ───────────────────────────────────────────────────────────

/** A tag page: its name, then its boxes — the description, the notes, and what follows the list. */
export function TagFrame({ data, tagId, page, editing }: { data: SiteData; tagId: string; page: SiteTagPage; editing?: BoxContext["editing"] }): ReactNode {
  const ctx = boxContext(data, { tag: { id: tagId, page } }, editing);
  return (
    <SpaceIndex ctx={ctx}>
      <div className="s-tag" data-frame="tag">
        <header className="s-tag__head">
          <h1 className="s-tag__title">{page.name}</h1>
          <Box id="tag.desc" ctx={ctx} />
        </header>
        <Box id="tag.list" ctx={ctx} />
        <Box id="tag.end" ctx={ctx} />
      </div>
    </SpaceIndex>
  );
}
