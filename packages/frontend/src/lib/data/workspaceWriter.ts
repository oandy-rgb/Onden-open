import { api, type Bootstrap, type SiteConfig, type Workspace } from "../api";
import { upsertWorkspace } from "../localDb";
import { optimisticFields } from "./optimisticFields";
import { makeWriteLifecycle, reconcileFields } from "./writeLifecycle";
import type { DataCtx } from "./types";
import { makeOnlineOperation, type OnlineSubmit } from "./onlineWrite";
import type { ClockChange } from "./workspaceSettings";
import { t } from "../i18n";

/** Where the site's settings and design are saved and read. */
export const workspaceDesignPath = "/api/workspace/config";

export function makeWorkspaceWriter(ctx: DataCtx) {
  const submit = makeWriteLifecycle(ctx);
  const operation = makeOnlineOperation(ctx);
  const mirror = () => upsertWorkspace(ctx.data.workspace, { site_config: ctx.data.site_config, chrome: ctx.data.chrome });

  async function setHome(id: string | null) {
    const resource = `workspace:${ctx.data.workspace.id}`;
    const settle = optimisticFields<Workspace>(resource, ctx.data.workspace, { home_node_id: id });
    ctx.setData((state) => ({ ...state, workspace: { ...state.workspace, home_node_id: id } }));
    const finish = (accepted: boolean, server: Partial<Workspace> = {}) => {
      const { expected, replacement } = settle(accepted, server);
      ctx.setData((state) => ({ ...state, workspace: reconcileFields(state.workspace, expected, replacement) }));
    };
    return submit<Workspace>(resource, { method: "PATCH", path: "/api/workspace", body: JSON.stringify({ home_node_id: id }) }, {
      mirror, accepted: (result) => finish(true, result.status === "accepted" ? result.value : {}),
      rejected: () => finish(false), unconfirmed: () => { settle(true); },
    });
  }

  /** Save site settings and/or the chrome. `chromeBase`: the chrome revision
   *  the new chrome started from; the server refuses a stale one (409
   *  design_stale, D119), and the change is rolled back here. */
  async function saveDesign(input: { config?: SiteConfig; chrome?: Bootstrap["chrome"]; chromeBase?: string | null }, options: { keepalive?: boolean } = {}) {
    const resource = `workspace:${ctx.data.workspace.id}`;
    // Config PATCH is a merge. Journal individual keys so one failed setting
    // cannot undo a later edit to another setting (or the separate layout).
    const configSettle = optimisticFields<SiteConfig>(`${resource}:config`, ctx.data.site_config ?? {}, input.config ?? {});
    const chromeSettle = optimisticFields<Bootstrap>(resource, ctx.data, input.chrome === undefined ? {} : { chrome: input.chrome });
    ctx.setData((state) => ({ ...state,
      site_config: { ...state.site_config, ...input.config },
      ...(input.chrome === undefined ? {} : { chrome: input.chrome }),
    }));
    const finish = (accepted: boolean, server?: { config?: SiteConfig; chrome?: Bootstrap["chrome"] }) => {
      const config = configSettle(accepted, server?.config);
      const chrome = chromeSettle(accepted, server?.chrome === undefined ? {} : { chrome: server.chrome });
      ctx.setData((state) => ({ ...reconcileFields(state, chrome.expected, chrome.replacement),
        site_config: reconcileFields(state.site_config ?? {}, config.expected, config.replacement),
      }));
    };
    return submit<{ config: SiteConfig; chrome: Bootstrap["chrome"] }>(resource, {
      method: "PATCH", path: workspaceDesignPath, init: options,
      body: JSON.stringify({ config: input.config, chrome: input.chrome, ...(input.chromeBase === undefined ? {} : { chrome_base: input.chromeBase }) }),
    }, {
      mirror, accepted: (result) => finish(true, result.status === "accepted" ? result.value : undefined),
      rejected: () => finish(false), unconfirmed: () => { configSettle(true); chromeSettle(true); },
    });
  }

  /** Replace this device's chrome with the server's (after a design_stale
   *  refusal: another tab or device saved a newer design). Online only;
   *  throws when the server cannot be reached. */
  async function reloadDesign(): Promise<Bootstrap["chrome"]> {
    const current = await api<{ chrome: Bootstrap["chrome"] }>(workspaceDesignPath);
    const chrome = current.chrome ?? null;
    ctx.setData((state) => ({ ...state, chrome }));
    try { await mirror(); } catch { /* the next bootstrap/sync repairs the mirror */ }
    return chrome;
  }

  // Keep ordering, the offline notice and retry keys ahead of the import.
  // Even a second click while loading must wait for the first result.
  function setting<T>(key: string, message: string, online: boolean,
    apply: (settings: typeof import("./workspaceSettings"), send: OnlineSubmit) => Promise<T>) {
    return operation(`workspace:${ctx.data.workspace.id}:${key}`, message, async send => {
      const result = await apply(await import("./workspaceSettings"), send);
      try { await mirror(); } catch { /* the next bootstrap/sync repairs the mirror */ }
      return result;
    }, online);
  }

  function setModuleImported(module: string, imported: boolean, online: boolean, tagName?: string) {
    return setting("modules", t("Connect to change modules."), online,
      (settings, send) => settings.setWorkspaceModuleImported(ctx, send, module, imported, tagName));
  }

  function setRssSourceSpace(spaceId: string, online: boolean) {
    return setting("rss-source-space", t("Connect to change where subscriptions live."), online,
      (settings, send) => settings.setRssSourceSpace(ctx, send, spaceId));
  }

  function setTime(change: ClockChange, online: boolean) {
    return setting("time", t("Connect to change the time settings."), online,
      (settings, send) => settings.setTime(ctx, send, change));
  }

  return { setHome, saveDesign, reloadDesign, setModuleImported, setRssSourceSpace, setTime };
}
