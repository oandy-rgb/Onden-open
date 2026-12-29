// Installing a tag pack. Apart from lib/moduleLibrary.ts so that the first screen, which installs the
// starter packs, does not carry the rest of the module library in its boot JS.
import { addToast, getWorkspaceModules } from "./appStore";
import { t } from "./i18n";
import { MODULES, moduleFilterFor } from "../modules";
import { onlineOperation } from "./data";

type TagPackInstallResult = {
  id?: string; name?: string; missing_modules?: string[];
  /** Modules the pack declares that this Onden ships but are off here: the
   *  tag works fully once they are on (Settings › Modules). */
  modules_to_import?: string[];
};

/** Install a TagPack (POST /api/tags/import) as one online operation: a retry
 *  reuses its key, and a failure is reported there, once, then rejects. A
 *  replayed install answers without a body (the tag arrives with the sync).
 *  A pack that declares modules (the Review starter declares review) depends
 *  on them; installing it never turns one on, it says which to turn on in
 *  Settings › Modules. */
export async function installTagPack(pack: unknown, online?: boolean): Promise<TagPackInstallResult> {
  const body = typeof pack === "string" ? pack : JSON.stringify(pack);
  const reply = await onlineOperation("tag-packs", t("Connect to install a tag pack."),
    (submit) => submit<TagPackInstallResult>("/api/tags/import", body), online);
  const result: TagPackInstallResult = "deduped" in reply ? {} : reply;
  const isImported = moduleFilterFor(getWorkspaceModules());
  const toImport = MODULES.filter((m) => packModules(body).includes(m.id) && !isImported(m.id));
  if (toImport.length > 0) {
    addToast(t("This tag needs {modules}. Turn it on in Settings › Modules.", {
      modules: toImport.map((m) => `「${t(m.library.title)}」`).join("、"),
    }), "info");
  }
  return { ...result, modules_to_import: toImport.map((m) => m.id) };
}

/** The module ids a pack declares (`modules: ["review"]`). */
function packModules(body: string): string[] {
  try {
    const modules = (JSON.parse(body) as { modules?: unknown }).modules;
    return Array.isArray(modules) ? modules.filter((m): m is string => typeof m === "string") : [];
  } catch { return []; }
}
