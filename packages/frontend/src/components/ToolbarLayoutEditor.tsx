import { useT } from "../lib/i18n";
import {
  isDefaultToolbar, moveTool, placeTool, resetToolbar, resolveToolbar, setToolShown, toolLabel,
  type ToolbarSurface, type ToolDef,
} from "../lib/toolbarLayout";
import { useToolbarLayout } from "../lib/toolbarLayoutStore";
import { BarLists } from "./NavLayoutEditor";
import { TOOL_ICONS } from "./toolbarIcons";
import "./NavLayoutEditor.css";

// Settings › 工具列: for each toolbar, which buttons it shows and in what order
// (lib/toolbarLayout), edited like the navigation bar (NavLayoutEditor BarLists).
// A button taken off is not gone: it waits in 「更多」. Every change is saved at
// once, to the account.

const SURFACES: Array<{ surface: ToolbarSurface; title: string }> = [
  { surface: "bar", title: "Phone and tablet format bar" },
  { surface: "selection", title: "Selection toolbar" },
];

function ToolbarSurfaceEditor({ surface, title }: { surface: ToolbarSurface; title: string }) {
  const t = useT();
  const { value: stored, save } = useToolbarLayout();
  const { shown, more } = resolveToolbar(stored, surface);
  const change = (next: ReturnType<typeof setToolShown>) => { if (next !== stored) save(next); };
  const row = (tool: ToolDef) => ({ id: tool.id, name: t(toolLabel(tool)), Icon: TOOL_ICONS[tool.id]! });
  return (
    <BarLists testId={`toolbar-${surface}`} title={t(title)} label={t(title)}
      shown={shown.map((tool, index) => ({ ...row(tool), dropRow: index }))} endDropRow={shown.length}
      more={more.map(row)}
      canMove={(id, delta) => moveTool(stored, surface, id, delta) !== stored}
      onMove={(id, delta) => change(moveTool(stored, surface, id, delta))}
      onDrop={(id, index) => change(placeTool(stored, surface, id, index))}
      onRemove={(id) => change(setToolShown(stored, surface, id, false))}
      onAdd={(id) => change(setToolShown(stored, surface, id, true))}
      removeLabel={(name) => t("Remove “{name}” from the toolbar", { name })}
      addLabel={(name) => t("Add “{name}” to the toolbar", { name })}
      isDefault={isDefaultToolbar(stored, surface)} onReset={() => change(resetToolbar(stored, surface))} />
  );
}

/** Both toolbars' layouts, one card each. */
export function ToolbarLayoutEditor() {
  return (
    <div className="nav-editor" data-testid="toolbar-settings">
      {SURFACES.map((spec) => <ToolbarSurfaceEditor key={spec.surface} {...spec} />)}
    </div>
  );
}
