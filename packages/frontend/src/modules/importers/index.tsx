// Importers — a built-in module (docs/agents/decisions-modules.md): the
// folder import has a module's boundary and registry entry, but it is always
// available, so it has no `library` card, no switch and no "off" state, and
// Settings › Modules does not list it. The backend twin is
// backend/src/modules/importers (POST /api/import/obsidian).
//
// Its one setting stays where people look for it, Your Data › Import and export.

import type { BuiltInModule } from "../types";
import { lazyWithReload } from "../../lib/lazyWithReload";

// Loaded when Your Data is shown; only the registration is in the boot chunk.
const FolderImportSetting = lazyWithReload(() => import("./FolderImportSetting"));
const StickerLibrarySetting = lazyWithReload(() => import("./StickerLibrarySetting"));
/** The preview of a `.excalidrawlib` file, for the sticker panel (through modules/index). */
export const StickerLibraryDialog = lazyWithReload(() => import("./StickerLibraryDialog"), { floats: true });

export const importersModule: BuiltInModule = {
  id: "importers",
  settings: [{
    id: "data.import_markdown_folder",
    tab: "data",
    section: "Import and export",
    label: "",
    keywords: ["import a folder", "import", "Markdown", "Obsidian", "folder", "CSV", "匯入", "資料夾", "匯入資料夾", "subfolders", "collections", "notes you haven't changed", "子資料夾", "集合", "沒在 Onden 改過"],
    type: "custom",
    component: FolderImportSetting,
  }, {
    id: "data.import_sticker_library",
    tab: "data",
    section: "Import and export",
    label: "",
    keywords: ["import", "sticker", "library", "Excalidraw", "excalidrawlib", "匯入", "貼紙"],
    type: "custom",
    component: StickerLibrarySetting,
  }],
};
