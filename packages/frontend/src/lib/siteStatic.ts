// The static copy of the site (zip download, GitHub Pages): the backend asks
// this server for each page and saves the HTML it gets
// (backend modules/website/publishing/staticSite.ts). The page list lives here so the
// live pages and the copy cannot drift. The pages are the same in both: nothing
// is marked "static".

import type { SiteSnapshot } from "./siteFeed";

// Two segments leave every one-segment article slug available.
export const graphPath = "/site/links/graph/";
export const recentPath = "/site/updates/recent/";
export const editionPath = (id: string, slug: string) => `/site/history/${id}/${slug}/`;

/** Every page of the site, as paths (`/site/`, `/site/<slug>/`,
 *  `/site/tag/<slug>/`) — the notes and tag pages the pages themselves serve. */
export function sitePagePaths(snapshot: Pick<SiteSnapshot, "nodes" | "tagSlugs" | "space">): string[] {
  // Keep articles of one edition together. The renderer needs only one old
  // snapshot in memory, even when a note has nineteen previous releases.
  const history = new Map<string, string[]>();
  for (const node of snapshot.nodes) {
    for (const { id } of node.releases ?? []) {
      if (!id) continue;
      const group = history.get(id) ?? [];
      group.push(editionPath(id, node.slug));
      history.set(id, group);
    }
  }
  return [
    "/site/", recentPath, ...(snapshot.space ? [graphPath] : []),
    ...snapshot.nodes.map((n) => `/site/${n.slug}/`),
    ...[...history.values()].flat(),
    ...snapshot.tagSlugs.map((slug) => `/site/tag/${slug}/`),
  ];
}
