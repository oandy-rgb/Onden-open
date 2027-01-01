// Space page (空間頁) — a built-in module (docs/agents/decisions-modules.md) with no backend twin: one page per space
// (`?view=spacepage&m=<space>`), opened from the space's name. It lists the features the space uses; each feature says
// for itself what its row shows and where it opens (`spaceFeature` on its registration, modules/index loadSpaceFeatures),
// and this module knows none of them by name.

import { Layers } from "lucide-react";
import { lazyWithReload } from "../../lib/lazyWithReload";
import type { BuiltInModule } from "../types";

export { openSpacePage } from "./openSpacePage";
/** The page's file, for the offline warm-up. */
export const loadSpacePage = () => import("./SpacePageScreen");

export const spacePageModule: BuiltInModule = {
  id: "spacepage",
  frontendOnly: true,
  screen: {
    label: "Space page", Icon: Layers, inNav: false,
    addressOf: (target) => target.page ?? "",
    Component: lazyWithReload(loadSpacePage, { floats: false }),
  },
};
