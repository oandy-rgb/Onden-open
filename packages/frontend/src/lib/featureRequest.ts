// Open a built-in function's page from anywhere (a Settings › Modules card's
// 「打開」, a space's name) — the shell owns navigation (hooks/useWorkspaceModules), so this is
// a request it hears, like lib/settingsRequest does for Settings.
import type { ModuleTarget } from "../modules";

const EVENT = "onden:open-feature";
type Request = { moduleId: string; target?: ModuleTarget };

export function requestOpenFeature(moduleId: string, target?: ModuleTarget): void {
  window.dispatchEvent(new CustomEvent<Request>(EVENT, { detail: { moduleId, target } }));
}

/** The shell's listener; returns the unsubscribe. */
export function onFeatureRequest(open: (moduleId: string, target?: ModuleTarget) => void): () => void {
  const handler = (event: Event) => {
    const { moduleId, target } = (event as CustomEvent<Request>).detail;
    if (target) open(moduleId, target);
    else open(moduleId);
  };
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
