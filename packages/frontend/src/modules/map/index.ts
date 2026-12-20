// The map (issue #2511): a function that gathers the places scattered over the whole workspace onto one page. Only
// what the module library and the shell need is here; the page, MapLibre and the PMTiles reader load when the page
// is first opened (MapScreen). Off until the owner turns it on (backend `library.confirmOnce`).
import { Map as MapIcon } from "lucide-react";
import { lazyWithReload } from "../../lib/lazyWithReload";
import type { FrontendModule } from "../types";

export const mapModule: FrontendModule = {
  id: "map",
  library: {
    title: "Map",
    description: "All the places your notes keep, on one map.",
    Icon: MapIcon,
    group: { id: "search", order: 2 },
    blurb: "Your notes on a map",
    confirm: "Draws your notes' places on the map this server gives. Places are never published, and an AI does not get them by default.",
    manifest: {
      adds: [{ kind: "page", text: "A Map page." }],
      notes: "Reads places; writes nothing.",
      network: "Base map from this server only.",
    },
  },
  screen: { label: "Map", Icon: MapIcon, Component: lazyWithReload(() => import("./MapScreen")) },
  openCommand: { id: "a-map", label: "Go to Map", keywords: ["place", "地點"], group: "Navigate", hint: "place" },
};
