import { useLayoutEffect, useRef } from "react";
import { isOnline } from "../lib/appStore";
import { HeldStrokes } from "../lib/gateStrokes";

/** The pen's half of what GateTypingBuffer does for typing (lib/gateStrokes). Rendered after the workspace: its
 *  release then runs once the workspace is no longer inert and its surfaces are attached. */
export default function GatePenBuffer({ active }: { active: boolean }) {
  const held = useRef<HeldStrokes | null>(null);
  held.current ??= new HeldStrokes();
  useLayoutEffect(() => {
    // The gate also lifts with no check at all when the server cannot be asked (offline): that is not a pass.
    if (!active) { held.current!.release(isOnline()); return; }
    return held.current!.listen();
  }, [active]);
  return null;
}
