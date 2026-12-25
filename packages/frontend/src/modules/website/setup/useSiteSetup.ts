// State of the website screen: the v3 design (boxes, style, css) with its autosave, and what the
// two website screens share (useSiteWork: notes, settings, publish). The design is the workspace
// chrome, saved whole through websiteWriter.saveSiteDesign with the same autosave, `rev` /
// design_stale handling and offline copy as the old home studio.
import { useEffect, useMemo, useState } from "react";
import { validateDesign, type SiteDesign } from "@onden/site";
import type { Bootstrap } from "../../../lib/api";
import { nodeTagIds } from "../../../lib/nodeTags";
import type { SiteData } from "../../../components/siteFrame";
import { publishedAppLook } from "../../../lib/appLook";
import { useDesignDraft } from "../studio/designAutosave";
import { sameSiteDesign } from "../studio/designModel";
import { useSiteWork } from "../studio/useHomeStudio";
import { homePublishBody } from "../usePublishReview";
import { sampleNoteId, sampleTagId, siteDataOfPreview } from "./previewSite";

type Options = { data: Bootstrap; online: boolean; refresh: () => Promise<void> };

/** How long the notes and settings rest before the preview is asked again. */
const candidatePause = 600;

export function useSiteSetup({ data, online, refresh }: Options) {
  const work = useSiteWork({ data, online, refresh });
  const { writer, autosave, notes } = work;

  const { design, change } = useDesignDraft<SiteDesign>({
    chrome: data.chrome, autosave,
    read: (chrome) => validateDesign(chrome).design,
    same: sameSiteDesign,
    save: (next, revisions, options) => writer.saveSiteDesign(next, revisions, options),
    reload: writer.reloadDesign,
  });

  // ── The site as the server would publish it now ──
  // Asked again (after a pause) when what readers could see may have changed: which notes are on the
  // site, their text and tags, the site settings. The design is not asked: it is laid over this answer.
  const settings = work.settings.value;
  const publishedKey = useMemo(() => {
    const on = new Set(notes.filter((n) => n.published).map((n) => n.id));
    return JSON.stringify([
      data.nodes.filter((n) => on.has(n.id)).map((n) => [n.id, n.updated_at, nodeTagIds(n)]),
      (data.tags ?? []).map((tag) => [tag.id, tag.name]), data.edges.length, settings, publishedAppLook(),
    ]);
  }, [notes, data.nodes, data.tags, data.edges.length, settings]);
  const [candidate, setCandidate] = useState<{ site: SiteData | null; status: "loading" | "ready" | "failed" }>({ site: null, status: "loading" });
  useEffect(() => {
    if (!online) return;
    let current = true;
    const timer = setTimeout(() => {
      writer.previewPublish(homePublishBody(settings)).then(
        (preview) => { if (current) setCandidate({ site: siteDataOfPreview(preview), status: "ready" }); },
        // Keep the last answer on screen; the screen says the preview could not be refreshed.
        () => { if (current) setCandidate((last) => ({ site: last.site, status: "failed" })); },
      );
    }, candidatePause);
    return () => { current = false; clearTimeout(timer); };
    // `publishedKey` stands for everything read above; `settings` is inside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishedKey, online, writer]);
  const base = candidate.site;
  const sampleNote = useMemo(() => (base ? sampleNoteId(base) : null), [base]);
  const sampleTag = useMemo(() => (base ? sampleTagId(base) : null), [base]);

  return { ...work, design, change, base, previewStatus: candidate.status, sampleNote, sampleTag };
}

export type SiteSetupState = ReturnType<typeof useSiteSetup>;
