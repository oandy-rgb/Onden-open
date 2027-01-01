import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { NoteMarginRow } from "../../components/NoteMarginRow";
import { hasChildNote, useOnline } from "../../lib/appStore";
import { reads } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { useSpaces } from "../../lib/spaces";
import type { NoteHeaderActionProps } from "../types";
import { siteStanding } from "./publishBlocker";

const listeners = new Set<() => void>();
/** The site was just published from here: the row asks again (the note itself did not change). */
export const sitePublished = () => { for (const listener of listeners) listener(); };

/** 「已發布到網站」 in 「有關」, only once the site really serves the note (asked, so nothing while offline). */
export default function PublishedRow({ node }: NoteHeaderActionProps) {
  const t = useT();
  const online = useOnline();
  const { spaces } = useSpaces(online);
  const onSite = siteStanding(node, spaces, hasChildNote(node.id)).on;
  const [published, setPublished] = useState<string | null>(null);
  const [publishes, setPublishes] = useState(0);
  useEffect(() => {
    const again = () => setPublishes((n) => n + 1);
    listeners.add(again);
    return () => { listeners.delete(again); };
  }, []);
  useEffect(() => {
    if (!onSite || !online) return;
    let current = true;
    reads.modules.website.noteSiteStatus(node.id).then(
      (r) => { if (current) setPublished(r.state === "current" || r.state === "outdated" ? node.id : null); },
      () => {/* not known: say nothing */},
    );
    return () => { current = false; };
  }, [onSite, online, node.id, node.updated_at, publishes]);
  return onSite && online && published === node.id ? <NoteMarginRow Icon={Globe} name={t("Website")} text={t("Published to the website")} /> : null;
}
