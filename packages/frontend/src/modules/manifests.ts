// Every library module's words, gathered from the `manifest.ts` beside its registration. Read only by what loads on use:
// the confirm dialog (components/ModuleImportConfirm, through modules/index loadModuleDeclarations), the settings list and a
// module's settings page, so none of it is in the boot JS. A library module without one fails test/moduleManifests.test.ts.

import type { ModuleDeclaration } from "./types";

const FILES = import.meta.glob<ModuleDeclaration>("./*/manifest.ts", { eager: true, import: "default" });

/** What the module says about itself; the directory is named by the module's id. */
export const moduleDeclaration = (moduleId: string): ModuleDeclaration | undefined => FILES[`./${moduleId}/manifest.ts`];
