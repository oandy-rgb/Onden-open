// pages_push outbox effect: deploy the static copy of the site.
//
// Pushes the same files the zip download holds — the stored static copy
// (siteBundle.ts: every page as the SSR HTML the live site serves, plus its
// CSS, fonts, bundled media and search index) — to the configured external
// static host, with the host's address applied (retargetStaticSite). Runs from the outbox
// reconciler, so it is durable + retried; the small payload ({snapshotId}) is
// re-resolved at drain time, making it idempotent.

import { pushToGitHubPages, type BundleFile } from "./githubPages.js";
import { loadServedSite } from "./servedSite.js";
import { siteState } from "./takenDown.js";
import { bundleFileSizes, readBundleFiles, ensureSiteBundle } from "./siteBundle.js";
import { retargetStaticSite } from "./staticSite.js";
import { cnameFile, staticSiteUrl } from "./cname.js";
import { limitStaticFiles, mediaIdOf, oversizeMediaIds } from "./fileLimit.js";
import { log } from "../../../logger.js";

export async function performPagesPush(payload: { snapshotId: string; workspaceId: string }): Promise<void> {
  // The same site every other surface serves (servedSite.loadServedSite): the
  // LATEST snapshot minus takedowns, read at drain time. One pending push per
  // workspace takes a burst of publishes and takedowns, so the push carries
  // whatever is current when it runs, not the snapshot that enqueued it.
  const site = await loadServedSite(payload.workspaceId);
  // A site taken down as a whole reads as never published: its empty copy is pushed over the old pages.
  if (site.id == null && (await siteState(payload.workspaceId)) !== "down") throw new Error(`pages_push: snapshot ${payload.snapshotId} not found`);

  // No external host configured: nothing to push (the stored copy is made by
  // the site_bundle effect either way).
  const siteUrl = await staticSiteUrl(payload.workspaceId);
  if (!siteUrl) return;

  let files: BundleFile[];
  let liveOrigin: string;
  try {
    const bundle = await ensureSiteBundle({ workspaceId: payload.workspaceId });
    // A file over the static host's limit stays on the original site (fileLimit.ts): sent, it would fail the whole push,
    // takedowns with it. The size is looked at before any file is read, so a big one never sits in memory.
    const tooBig = oversizeMediaIds(await bundleFileSizes(bundle));
    const readFiles = await readBundleFiles(bundle, (path) => tooBig.has(mediaIdOf(path)));
    files = limitStaticFiles(
      retargetStaticSite({ files: readFiles, facts: bundle.facts }, siteUrl),
      bundle.facts.liveOrigin, tooBig,
    );
    liveOrigin = bundle.facts.liveOrigin;
  } catch (e) {
    // The renderer being down is a deployment problem; the outbox retries
    // (and eventually buries the job) with this message.
    throw new Error(`pages_push: ${e instanceof Error ? e.message : String(e)} — check SITE_SSR_URL`, { cause: e });
  }

  // In-UI custom domain: emit a CNAME from the LIVE siteConfig so the binding
  // PERSISTS across pushes (the user sets it once, in-app, never in GitHub).
  // Absent/invalid → no CNAME file, so a configured domain is simply dropped.
  const cname = await cnameFile(payload.workspaceId);
  if (cname) files.push(cname);

  // null = no external host configured → no-op (consistent with the backup
  // effects); not a failure to retry.
  await pushToGitHubPages(files, (rest, refused) => {
    log.warn("pages-push", "the host refused media files as too large; they are left off and linked", { count: refused.size });
    return limitStaticFiles(rest, liveOrigin, refused);
  });
}
