// Semantic search module (frontend) — the module library's card for semantic
// search (語意搜尋). Its backend embeds notes with a local model and files
// related-note suggestions as `suggested` edges, which a board draws animated
// for the person to keep or dismiss. One of three built-in functions that wait
// for the owner's one-time yes (user, 2026-10-18: 「語意搜尋要關」, then
// 2026-10-24: built-in functions are on by default, except where it costs
// money): the model is heavy, so it is off until the yes, and the shell asks
// the registry whether link suggestions are on (`suggestsLinks`,
// useLinkSuggestionsShown) and hides them when not.
import { Search } from "lucide-react";
import { lazyWithReload } from "../../lib/lazyWithReload";
import type { FrontendModule } from "../types";

const SemanticIndexWidget = lazyWithReload(() => import("./SemanticIndexWidget"));

export const semanticModule: FrontendModule = {
  id: "semantic",
  suggestsLinks: true,
  // The one note search adds notes near the query's meaning after its exact matches (lib/data/noteSearch).
  shellFeature: "meaning-search",
  settings: [{
    id: "modules.semantic_index",
    tab: "modules",
    label: "Notes ready for search by meaning",
    keywords: ["semantic", "meaning", "index", "ready", "語意", "意思", "筆記", "準備"],
    type: "custom",
    component: SemanticIndexWidget,
  }],
  library: {
    title: "Semantic search",
    description: "Find notes by meaning when you search, not just matching words, and suggest links between related notes on a board. Needs the local embedding model on the server, which is heavy to run. Asks once before it starts.",
    Icon: Search,
    group: { id: "search", order: 1 },
    blurb: "Find notes by meaning, not just words",
  },
};
