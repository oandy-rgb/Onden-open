import { useCallback, useContext } from "react";
import { PanePageContext, setModuleAddress } from "../lib/moduleAddress";

/** Set where the open module page is (lib/moduleAddress), in the window or in the second pane that holds it. */
export function useSetModuleAddress(): (next: string | null) => void {
  const pane = useContext(PanePageContext);
  return useCallback((next) => {
    if (pane) pane.change({ ...pane.page, moduleAddress: next ?? undefined });
    else setModuleAddress(next);
  }, [pane]);
}
