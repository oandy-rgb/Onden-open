import { useEffect, useState } from "react";
import type { ContentNode } from "../lib/api";
import { dialogEntryOf, moduleEntry, MODULE_SCREENS, noteCommandModule, viewShownAs, type ModuleTarget, type NoteCommand } from "../modules";
import { useStableCallback } from "./useStableCallback";
import { setModuleAddress } from "../lib/moduleAddress";
import { onFeatureRequest } from "../lib/featureRequest";

type Options = {
  node: ContentNode | null;
  openModule: (id: string, target?: ModuleTarget) => void;
  refresh: () => Promise<void>;
  openNote: (id: string) => void;
};

/** Resolve the complete destination before either pane records a visit.
 * Opening the screen first and filling in its address later adds a second Back step. */
export function modulePageFor(id: string, target?: ModuleTarget) {
  return { kind: "page" as const, mode: viewShownAs(id), moduleAddress: target && MODULE_SCREENS.get(id)?.addressOf?.(target) };
}

/**
 * Opening modules from the workspace shell. Importing one is Settings ›
 * Modules' alone (the module library).
 *
 * Module screens (modules/index MODULE_SCREENS) are full pages, i.e. modes. A
 * target deep-links one: an article or source in the reader, the cards under
 * one note in Review. Opening without a target leaves the page's address as it is: the split view sets a pane's address
 * itself and then opens the page. Leaving any module screen clears the address (useUrlSync), so a later open starts clean.
 */
export function useModulePage(setMode: (mode: string) => void) {
  const [moduleTarget, setModuleTarget] = useState<ModuleTarget | null>(null);
  // True while the open screen wants the whole viewport (an article on a
  // phone): the app chrome (topbar + bottom nav) steps aside.
  const [moduleImmersive, setModuleImmersive] = useState(false);
  const openModule = useStableCallback((id: string, target?: ModuleTarget) => {
    const page = modulePageFor(id, target);
    // Back/Forward may already have restored the address for a targetless open.
    if (page.moduleAddress !== undefined) setModuleAddress(page.moduleAddress);
    setModuleTarget(target ?? null);
    setMode(page.mode);
  });
  return { moduleTarget, moduleImmersive, setModuleImmersive, openModule };
}

/** Shell actions belong to the active pane. Keep its callbacks together so a
 * dialog or a delayed command opens its result where it was launched. */
export function useWorkspaceModules({ node, openModule, openNote, refresh }: Options) {
  /** Open what an imported module adds (the top bar and the phone's 「更多」). */
  const openFeature = useStableCallback((id: string, target?: ModuleTarget) => {
    const entry = moduleEntry(id);
    if (!entry) return;
    if (target) openModule(entry.view, target);
    else openModule(entry.view);
  });
  // Settings › Modules asks to open a function's page (lib/featureRequest).
  useEffect(() => onFeatureRequest(openFeature), [openFeature]);
  // A module's action on the note in the editor (note menu and palette).
  const runNoteCommand = useStableCallback((command: NoteCommand) => {
    const moduleId = noteCommandModule(command);
    if (!node || !moduleId) return;
    void command.run({ node, open: (target) => openModule(moduleId, target), openNode: openNote, refresh });
  });

  // A module's add dialog (SKILL.md) from the palette; the tag page opens it directly.
  const openDialogEntry = useStableCallback((moduleId: string) => dialogEntryOf(moduleId)?.open({ onOpenNode: openNote }));

  return { openModule, openFeature, runNoteCommand, openDialogEntry };
}
