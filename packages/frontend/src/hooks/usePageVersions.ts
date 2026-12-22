import { useEffect, useState } from "react";
import type { ContentNode } from "../lib/api";
import { useOnline } from "../lib/appStore";
import { reads, type NoteVersion } from "../lib/data";

export function usePageVersions(node: ContentNode | null | undefined) {
  const online = useOnline();
  const [history, setHistory] = useState<{ nodeId: string; versions: NoteVersion[] } | null>(null);
  const id = node?.id;
  useEffect(() => {
    if (!id || !online) return;
    let cancelled = false;
    void reads.notes.versions(id)
      .then(versions => { if (!cancelled) setHistory({ nodeId: id, versions }); })
      .catch(() => { if (!cancelled) setHistory(null); });
    return () => { cancelled = true; };
  }, [id, node?.updated_at, online]);
  return online && history?.nodeId === id ? history?.versions ?? [] : [];
}
