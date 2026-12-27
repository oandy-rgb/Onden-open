// The stickers that come with the app (lib/builtinStickers), fetched the first time they are wanted: their drawings are only in that chunk.
import { useEffect, useState } from "react";

type Builtins = typeof import("../lib/builtinStickers");

export function useBuiltinStickers(wanted: boolean): { module: Builtins | null; failed: boolean } {
  const [module, setModule] = useState<Builtins | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!wanted || module) return;
    let live = true;
    // Resolves empty when the file is missing and the page may reload for it (lib/lazyWithReload installChunkReloadHandler).
    import("../lib/builtinStickers").then((m: Builtins | undefined) => { if (live) { if (m) setModule(m); else setFailed(true); } }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [wanted, module]);
  return { module, failed };
}
