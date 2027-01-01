import type { ModuleDefinition } from "../types.js";
import { q, withSavepoint } from "../../db.js";
import { takedownNotRecorded } from "../../spine/nodeHooks.js";
import type { ActorCtx } from "../../types.js";
import type { AgentTool } from "../../services/agentTools/index.js";
import { PUBLISHED_KEY } from "../../services/systemAttributes.js";
import publishRouter from "./routes.js";
import { pagesPushEffect, siteBundleEffect, siteRebuildEffect, requestSiteRebuild } from "./effects.js";
import { scrubStoredSnapshot, siteShowsMedia, singleNoteExport } from "./publishing/index.js";
import { emptiedOnSite, publicEdition, takesPagesDown, takesVisibilityDown } from "./publishing/takenDown.js";
import { liveNodeSql, tagNodeSql } from "../../spine/nodeSql.js";

/** Whether any of these nodes may be something the site serves: a note in a
 *  space that publishes or one marked 「發布」 (publishing/publishedSet.ts), a
 *  tag (it has a page of its own when shown), or a drawing whose picture the
 *  latest snapshot carries (trashing it takes the picture down). A note its own 「不發布」 or its
 *  source keeps off (a feed's saved article, unless marked 「發布」) is not: hiding
 *  or trashing it changes nothing the site shows. A blank note is NOT told apart
 *  here: its notes underneath may be trashed with it, and a missed takedown costs
 *  more than one extra push. Read in the writing transaction, so it sees the change. */
async function touchesSite(workspaceId: string, nodeIds: string[]): Promise<boolean> {
  const r = await q(
    `WITH lending AS MATERIALIZED (
       SELECT coalesce(p.payload->'picture_sources', '[]'::jsonb) AS sources FROM publish_snapshots p
        WHERE p.workspace_id = $3
        ORDER BY p.created_at DESC, p.id DESC LIMIT 1)
     SELECT 1 FROM content_nodes n LEFT JOIN spaces s ON s.id = n.space_id
       LEFT JOIN node_attributes flag ON flag.node_id = n.id AND flag.key = $2
      WHERE n.id = ANY($1::uuid[])
        AND (flag.value = 'true'
             OR (s.capabilities->>'publish' = 'true' AND flag.value IS DISTINCT FROM 'false' AND n.source_type <> 'rss')
             OR ${tagNodeSql("n")}
             -- a drawing whose picture the latest snapshot carries where a published note embeds it: its small
             -- picture_sources list (publishing/drawingEmbeds.ts pictureSourceList), read once for the whole query
             OR EXISTS (SELECT 1 FROM lending WHERE lending.sources @> jsonb_build_array(jsonb_build_object('source_node_id', n.id::text))))
      LIMIT 1`,
    [nodeIds, PUBLISHED_KEY, workspaceId],
  );
  return (r.rowCount ?? 0) > 0;
}

// The follow-up that may not be lost (owner 2026-12-31): a change that takes
// public content off the site, replaces it or leaves less of it fails as a whole
// when the site's rebuild and takedown record cannot be stored, so nobody is told
// it worked while the page stays public. Every other follow-up keeps the
// contained rule (spine/nodeHooks.ts): the write stands, a warning.

/** Request the rebuild `needed` asks for. When that fails and the change took
 *  content down (`takesDown`, asked once the attempt is rolled back, so it reads
 *  the change as written), the write fails. It is let through only when it is
 *  known that there is no public site (never published, or taken down) or that
 *  nothing went down. */
async function rebuildSite(
  workspaceId: string, actor: ActorCtx, takesDown: () => Promise<boolean>, needed: () => Promise<boolean> = async () => true,
): Promise<void> {
  try {
    await withSavepoint(async () => { if (await needed()) await requestSiteRebuild(workspaceId, actor); });
  } catch (error) {
    let spared = false;
    try {
      spared = await publicEdition(workspaceId) === null || !(await takesDown());
    } catch {
      // Not answerable (the database may still be failing): taken as a takedown.
    }
    throw spared ? error : takedownNotRecorded(error);
  }
}

// The published website: the publish, site and export routes; the
// deploy effects (site_bundle, pages_push, site_rebuild); and the re-push when a note's 「發布／不發布」 changes, a published note
// is trashed or brought back, or a space move or publish switch changes which
// notes may be public, so the static copy drops a taken-down note now
// as /api/site already does. Nothing is ADDED before the next Publish: every
// surface serves the latest snapshot minus takedowns (servedSite.ts). The pages
// themselves are the frontend's; the static copy (modules/website/publishing/staticSite.ts)
// saves what it serves.
export const websiteModule: ModuleDefinition = {
  id: "website",
  registerRoutes: (app) => { app.route("/api", publishRouter); },
  outboxEffects: [pagesPushEffect, siteBundleEffect, siteRebuildEffect],
  publicSite: { showsMedia: siteShowsMedia, singleNoteExport },
  // Writes answer 409 while the module is off, except the two that only take a
  // page down. Reads are never gated, so a live site keeps being served.
  routePrefixes: ["/api/publish", "/api/preview", "/api/site", "/api/snapshots"],
  openWhileOff: /^\/api\/(site\/take-down|snapshots\/[^/]+\/remove)$/,
  // The hooks below only request a re-push of the latest snapshot minus takedowns
  // (republishSite adds nothing), so they also run with the module off: taking
  // content down must never depend on the switch.
  nodeHooksWhenOff: true,
  // ... and for a change taken from another node: a note unpublished, hidden or trashed there must leave this node's static copy too (a leak otherwise).
  nodeHooksOnReceive: true,
  // Each hook runs inside the writing transaction and only requests a
  // rebuild (an outbox intent that runs after commit, spine/nodeHooks.ts).
  nodeHooks: {
    // A note deleted for good leaves no title in any stored snapshot.
    snapshotPurged: scrubStoredSnapshot,
    // Emptying a note the site shows takes it off the live site by the blank rule (publishedSet.ts); the static
    // copy must be pushed again, or it keeps the old page.
    contentCommitted: async ({ workspaceId, nodeId, markdown, actor }) => {
      if (actor && markdown !== undefined && await emptiedOnSite(workspaceId, nodeId, markdown)) await rebuildSite(workspaceId, actor, async () => true);
    },
    // A note opted in or out changes what the site serves.
    attributeCommitted: { keys: [PUBLISHED_KEY], run: async ({ workspaceId, actor }) => {
      await rebuildSite(workspaceId, actor, () => takesPagesDown(workspaceId));
    } },
    // A served note hidden or shown, a tag shown or hidden. Down: something hidden, or a tag chip gone.
    visibilityCommitted: async ({ workspaceId, actor, nodeIds }) => {
      const touched = () => touchesSite(workspaceId, nodeIds);
      await rebuildSite(workspaceId, actor,
        async () => await touched() && await takesVisibilityDown(workspaceId, nodeIds), touched);
    },
    // The address of the static copy follows the custom domain (cname.ts): set or cleared, the copy is pushed again
    // so the CNAME, canonical links and the publish log's link agree. The pages are the same ones: nothing goes down.
    siteConfigCommitted: async ({ workspaceId, actor, changedKeys }) => {
      if (changedKeys.includes("custom_domain")) await requestSiteRebuild(workspaceId, actor);
    },
    // `purged`: the snapshot is already without the deleted notes, the static copy is not.
    spaceAudienceCommitted: async ({ workspaceId, actor, purged }) => {
      await rebuildSite(workspaceId, actor, async () => purged === true || await takesPagesDown(workspaceId));
    },
    // A served note or a tag trashed or brought back (brought back adds nothing before the next Publish).
    lifecycleCommitted: async ({ workspaceId, actor, nodeIds, change }) => {
      const touched = () => touchesSite(workspaceId, nodeIds);
      await rebuildSite(workspaceId, actor, async () => change === "trashed" && touched(), touched);
    },
  },
  // In use once the site was published or a note is marked for publishing.
  // Publishes to the web: on only after the owner agrees once.
  library: { confirmOnce: true, inUse: async (workspaceId) => (await q(
    `SELECT 1 WHERE EXISTS (SELECT 1 FROM publish_snapshots WHERE workspace_id = $1)
                 OR EXISTS (SELECT 1 FROM node_attributes a JOIN content_nodes n ON n.id = a.node_id AND ${liveNodeSql("n")}
                             WHERE n.workspace_id = $1 AND a.key = $2 AND a.value = 'true')`, [workspaceId, PUBLISHED_KEY],
  )).rowCount! > 0 },
};
