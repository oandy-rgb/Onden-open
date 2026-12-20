import type { SiteConfig, Tag } from "../api";
import type { OnlineSubmit } from "./onlineWrite";
import type { DataCtx } from "./types";

/** Turn a module on or off (module library). An online decision like tag
 *  functions: nothing changes on this device until the server accepts it,
 *  then the store and the local mirror take the server's list. Turning on a
 *  module with a module tag also makes sure the tag exists (`tagName`, in
 *  the interface language); until the catalog syncs, the store holds a
 *  provisional row for it so the library and tag pages show it at once. */
export async function setWorkspaceModuleImported(ctx: DataCtx, send: OnlineSubmit, module: string, imported: boolean, tagName?: string): Promise<{ modules: string[]; moduleTagId: string | null }> {
  // The one online operation: a retry of the same decision reuses its key
  // (a new key per call used to make a retry after a lost reply unsafe), and
  // a failure is reported there.
  const body = JSON.stringify({ module, imported, ...(tagName ? { tag_name: tagName } : {}) });
  const reply = await send<{ modules: string[]; modules_to_confirm?: string[]; module_tag_id?: string }>("/api/workspace/modules", body, "PATCH");
  // A replayed decision carries no body; it already applied, so the list is
  // ours with this module in or out (its module tag arrives with the sync).
  const current = ctx.data.workspace.modules ?? [];
  const pending = ctx.data.workspace.modules_to_confirm ?? [];
  const result = "deduped" in reply
    ? { modules: imported ? [...new Set([...current, module])] : current.filter((id) => id !== module),
        modules_to_confirm: imported ? pending.filter((id) => id !== module) : pending }
    : reply;
  const moduleTagId = result.module_tag_id ?? null;
  ctx.setData((state) => {
    const tags = state.tags ?? [];
    const known = moduleTagId === null || tags.some((tag) => tag.id === moduleTagId);
    const provisional: Tag | null = known ? null : {
      id: moduleTagId!, name: tagName || module, color: "", schema_id: moduleTagId,
      schema_fields: [], schema_behaviour: {}, schema_module: module, schema_extends: [], effective_modules: [module],
    };
    return { ...state, workspace: { ...state.workspace, modules: result.modules, modules_to_confirm: result.modules_to_confirm ?? state.workspace.modules_to_confirm },
      ...(provisional ? { tags: [...tags, provisional] } : {}) };
  });
  return { modules: result.modules, moduleTagId };
}

/** Choose the space RSS subscriptions live in (Settings › Modules › RSS,
 *  訂閱放在; "" = each person's own space). An online decision like the
 *  module list: the server writes the setting and moves the owner's
 *  subscriptions in one transaction, and only then does this device show the
 *  new value. Answers how many subscriptions moved (0 for a replayed answer). */
export async function setRssSourceSpace(ctx: DataCtx, send: OnlineSubmit, spaceId: string): Promise<{ moved: number; skippedDuplicate: number }> {
  const reply = await send<{ space_id: string; moved: number; skipped_duplicate: number }>("/api/rss/source-space", JSON.stringify({ space_id: spaceId }), "PUT");
  ctx.setData((state) => {
    const { rss_source_space: _previous, ...rest } = (state.site_config ?? {}) as SiteConfig;
    return { ...state, site_config: spaceId ? { ...rest, rss_source_space: spaceId } : rest };
  });
  return "deduped" in reply ? { moved: 0, skippedDuplicate: 0 } : { moved: reply.moved, skippedDuplicate: reply.skipped_duplicate ?? 0 };
}

export type ClockChange = { timeZone?: string | null; dayStartHour?: number };

/** Set the zone the workspace's days are cut in and/or the hour a day starts
 *  at (owner only; Settings › Time). `timeZone: null` goes back to the server
 *  default. An online decision like the module list: nothing changes on this
 *  device until the server accepts it, then the store and the local mirror take
 *  what it holds. Other devices get it through the sync delta. Answers what
 *  the setting was before, for 「改回」. */
export async function setTime(ctx: DataCtx, send: OnlineSubmit, change: ClockChange): Promise<{ previous: { timeZone: string | null; dayStartHour: number } }> {
  const previous = { timeZone: ctx.data.workspace.time_zone ?? null, dayStartHour: ctx.data.workspace.day_start_hour ?? 0 };
  const body = JSON.stringify({
    ...(change.timeZone === undefined ? {} : { time_zone: change.timeZone }),
    ...(change.dayStartHour === undefined ? {} : { day_start_hour: change.dayStartHour }),
  });
  const reply = await send<{ time_zone: string | null; day_start_hour: number }>("/api/workspace/time", body, "PATCH");
  // A replayed decision carries no body; it already applied as asked.
  const next = "deduped" in reply
    ? { time_zone: change.timeZone === undefined ? previous.timeZone : change.timeZone, day_start_hour: change.dayStartHour ?? previous.dayStartHour }
    : reply;
  ctx.setData((state) => ({ ...state, workspace: { ...state.workspace, time_zone: next.time_zone, day_start_hour: next.day_start_hour } }));
  return { previous };
}
