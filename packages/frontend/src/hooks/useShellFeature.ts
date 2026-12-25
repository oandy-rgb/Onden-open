import { useModulesSwitchedOn } from "../lib/appStore";
import { shellFeatureOnIn, type ShellFeature } from "../lib/shellFeatures";

// Apart from useModuleFilter so a module's own screens can ask whether their
// feature is on without importing the module registry (which imports them).

/** Whether a shell feature (lib/shellFeatures) is on in this workspace. */
export function useShellFeature(feature: ShellFeature): boolean {
  const modules = useModulesSwitchedOn();
  return shellFeatureOnIn(modules, feature);
}

/** Whether tasks (任務) are on. When not, the Tasks page, quick-add and the
 *  journal's task list are hidden; tasks are kept (modules/tasks). */
export function useTasksEnabled(): boolean {
  return useShellFeature("tasks");
}

/** Whether AI is on. When not, every AI entry is hidden (the info panel's AI tab,
 *  @-mentions, 「交給 AI」, suggestions, roles and keys); its data is kept (modules/ai). */
export function useAiEnabled(): boolean {
  return useShellFeature("ai");
}

/** Whether explainer blocks can be run. Off unless the workspace's list says on: a list not loaded yet (or a server
 *  without the module) must not offer to run a program. */
export function useExplainerEnabled(): boolean {
  const modules = useModulesSwitchedOn();
  return Array.isArray(modules) && shellFeatureOnIn(modules, "explainer");
}
