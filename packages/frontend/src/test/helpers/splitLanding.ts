import { onTestFinished } from "vitest";
import { splitDrag } from "../../lib/splitViewStore";

/** Give isolated drag sources the landing a mounted workspace would measure. */
export function showLanding(side: "left" | "right") {
  const element = document.createElement("div");
  element.getBoundingClientRect = () => new DOMRect(side === "left" ? 0 : 640, 0, 640, 800);
  splitDrag.landing(element);
  onTestFinished(() => splitDrag.landing(null));
}
