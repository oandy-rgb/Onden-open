import type { LucideIcon } from "lucide-react";
import { VIEW_MODULES, type ViewModuleSpec } from "../../modules";
import type { ViewChanges } from "../../lib/data";

// What LayoutChooser offers and how its answer is stored, apart from the chooser itself: the view
// tabs' 「＋」 (viewTabs/useAddView) reads these at boot, while the chooser loads with the panel.

export type LayoutParam = NonNullable<ViewModuleSpec["param"]>;
/** `present`: the page already has a tab of this kind, so choosing it goes there instead of adding. */
export type LayoutChoice = { layout: string; title: string; Icon: LucideIcon; param?: LayoutParam; present?: boolean };

/** Every view layout the workspace has, as choices (the module's library title and icon). */
export function layoutChoices(): LayoutChoice[] {
  return VIEW_MODULES.map((mod) => ({ layout: mod.id, title: mod.library.title, Icon: mod.library.Icon, param: mod.view.param }));
}

/** What to add when the page has no field of the kind a view is placed by,
 *  in plain words; null when the view needs none (the table, the cards). */
export function missingFieldHint(param: LayoutParam, ownerKind: "tag" | "node"): string | null {
  if (param.optional) return null;
  if (param.key === "date_field") {
    return "There is no date field yet. Use Created date or Last edited date, or add a Date field first.";
  }
  return ownerKind === "tag"
    ? "A board needs a field to split into columns. Add a Select field (for example “Status”) to this tag, then come back."
    : "A board needs a field to split into columns. Give the sub-notes a tag that has a Select field (for example “Status”), then come back.";
}

/** The changes that place a view by `field` (the board's columns live on
 *  `group_by`, the others in `layout_config`); an empty field is 「automatic」.
 *  The field is also added to `visible_fields` when it is not there, so the
 *  view shows it as a column (the server fills a placement field either way —
 *  collectionViewQuery placementFields). Every place that sets one — the board,
 *  the calendar, the group picker in ViewBuilder — goes through here. */
export function placementChanges(
  param: Pick<LayoutParam, "key">,
  field: string,
  current: { layout_config?: Record<string, unknown> | null; visible_fields: readonly string[] },
): Pick<ViewChanges, "group_by" | "layout_config" | "visible_fields"> {
  const changes: Pick<ViewChanges, "group_by" | "layout_config" | "visible_fields"> = {};
  if (param.key === "group_by") changes.group_by = field || null;
  else {
    const config = { ...current.layout_config };
    if (field) config[param.key] = field;
    else delete config[param.key];
    changes.layout_config = config;
  }
  if (field && !current.visible_fields.includes(field)) changes.visible_fields = [...current.visible_fields, field];
  return changes;
}
