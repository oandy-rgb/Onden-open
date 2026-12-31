// The stickers that come with the app (lib/builtinStickers), fetched the first time they are wanted: their drawings are only in that chunk.
import { useEffect, useState } from "react";

type Builtins = typeof import("../lib/builtinStickers");

export function useBuiltinStickers(wanted: boolean): { module: Builtins | null; failed: boolean } {
  const [module, setModule] = useState<Builtins | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!wanted || module) return;
    let live = true;
    import("../lib/builtinStickers").then((m) => { if (live) setModule(m); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [wanted, module]);
  return { module, failed };
}
