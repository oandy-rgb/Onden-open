// Every library module's confirmation text, gathered from the `manifest.ts` beside its registration. Reached only through
// modules/index loadModuleDeclarations, by the confirm dialog (components/ModuleImportConfirm), so none of it is in the
// boot JS. A library module without one fails test/moduleManifests.test.ts.

import type { ModuleDeclaration } from "./types";

const FILES = import.meta.glob<ModuleDeclaration>("./*/manifest.ts", { eager: true, import: "default" });

/** What the module says before it is turned on; the directory is named by the module's id. */
export const moduleDeclaration = (moduleId: string): ModuleDeclaration | undefined => FILES[`./${moduleId}/manifest.ts`];
