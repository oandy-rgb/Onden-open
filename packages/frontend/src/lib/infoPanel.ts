// The notes page's info panel (tabs 「有關」「AI」): which tab opens.

export type InfoTab = "related" | "ai";

/** Tabs that are now inside 「有關」: a device that saved one opens 「有關」. */
const NOW_RELATED = ["related", "functions", "tags", "relations"];

export function pickedInfoTab(raw: unknown): InfoTab | null {
  if (raw === "ai") return "ai";
  return NOW_RELATED.includes(raw as string) ? "related" : null;
}

/** The tab to show: the person's own last pick, else 「有關」. */
export function initialInfoTab(picked: InfoTab | null, aiOn = true): InfoTab {
  return picked === "ai" && aiOn ? "ai" : "related";
}
