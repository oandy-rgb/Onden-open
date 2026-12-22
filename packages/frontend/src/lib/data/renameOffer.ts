// 「N 篇筆記用 [[舊名]] 連到這裡」: after a rename, offer to keep the old name as
// an alias (the note's `aliases` attribute, the one store link resolution
// reads). The alias is added only when the person presses; the other notes'
// text is never edited. Kept in memory: a reload drops a pending offer.

import { linkNameKey, slugify } from "@onden/markdown";
import type { ContentNode } from "../api";
import type { DataCtx } from "./types";
import type { BeforeRename } from "./renameStart";
import { addToast, dismissToast } from "../appStore";
import { linksLostByRename } from "../backlinks";
import { noteLinks, noteNeighborhood } from "../noteNeighborhood";
import { canEditIn } from "../capabilities";
import { registerModuleState } from "../moduleState";
import { isPlaceholderTitle } from "../noteLabel";
import { nodeOf } from "../nodeIndex";
import { nodeNeedsBody } from "../api";
import { t, tn } from "../i18n";
import { makePropertyWriter } from "./propertyWriter";
import { writeAckMessage } from "./writeQueue";
import { dataSync } from "./sync";

const ALIASES = "aliases";
/** Old names and old linkers of each renamed note, over several renames (A→B→C keeps A and B). */
const pending = new Map<string, { titles: Set<string>; linkers: Set<string> }>();
const toastId = (id: string) => `rename-links:${id}`;
registerModuleState({ name: "renameOffers", scope: "workspace", clear: () => pending.clear() });

/** The stored value as a list, elements untouched; null when it cannot be read (then it is left alone). */
function storedAliases(value: string | undefined): unknown[] | null {
  if (!value) return [];
  if (!value.startsWith("[")) return [value];
  try {
    const list = JSON.parse(value) as unknown;
    return Array.isArray(list) ? list : null;
  } catch { return null; }
}

/** An alias that is the note's own title does nothing (renamed back after the old name was added): drop it. */
async function dropOwnTitleAlias(ctx: DataCtx, node: ContentNode): Promise<void> {
  const list = storedAliases(node.attrs?.[ALIASES]);
  const kept = list?.filter((alias) => linkNameKey(String(alias)) !== linkNameKey(node.title));
  if (!list || !kept || kept.length === list.length) return;
  const writer = makePropertyWriter(ctx);
  await (kept.length ? writer.set(node.id, ALIASES, JSON.stringify(kept)) : writer.remove(node.id, ALIASES));
}

/** What the old names are still needed for, as things are now. */
async function lost(ctx: Pick<DataCtx, "data">, id: string): Promise<{ count: number; names: string[] }> {
  const none = { count: 0, names: [] };
  const offer = pending.get(id);
  const node = nodeOf(ctx.data, id);
  if (!offer || !node || !canEditIn(ctx.data, node) || storedAliases(node.attrs?.[ALIASES]) === null) return none;
  // A large workspace holds some bodies back: fetch those of the notes that linked here.
  const sources = new Map<string, ContentNode>();
  for (const linker of offer.linkers) {
    if (!nodeNeedsBody(nodeOf(ctx.data, linker))) continue;
    await dataSync.hydrateNode(linker).catch(() => {});
    const row = nodeOf(ctx.data, linker);
    if (row) sources.set(linker, row);
  }
  for (const row of ctx.data.nodes) if (!sources.has(row.id)) sources.set(row.id, row);
  const current = nodeOf(ctx.data, id);
  if (!current) return none;
  // A queued rename still carries the old slug here; the server makes it from the new title.
  const stale = [...offer.titles].some((title) => current.slug === slugify(title));
  const target = stale ? { ...current, slug: slugify(current.title) } : current;
  return linksLostByRename(target, [...offer.titles], sources.values(), ctx.data.nodes);
}

export async function settleRename(ctx: DataCtx, id: string, before: BeforeRename): Promise<void> {
  const node = nodeOf(ctx.data, id);
  if (!node || !canEditIn(ctx.data, node)) return;
  await dropOwnTitleAlias(ctx, node).catch(() => {});
  const offer = pending.get(id) ?? { titles: new Set<string>(), linkers: new Set<string>() };
  if (before.title.trim() && !isPlaceholderTitle(before.title)) offer.titles.add(before.title.trim());
  // The backlinks the app listed under the note, before the rename.
  for (const linker of noteLinks(noteNeighborhood(node, ctx.data.nodes, before.edges).relations).backlinks) offer.linkers.add(linker.id);
  if (!offer.titles.size) return;
  pending.set(id, offer);
  const { count, names } = await lost(ctx, id);
  dismissToast(toastId(id));
  if (!count) return;
  const links = names.map((name) => `[[${name}]]`).join(" ");
  addToast(
    tn("{n} note links here as {links}", "{n} notes link here as {links}", count, { links }),
    "info",
    { label: t("Add old name as alias"), onClick: () => { dismissToast(toastId(id)); void addAliases(ctx, id).catch(() => {}); } },
    { id: toastId(id), sticky: true },
  );
}

/** The press: worked out again, since the note may have changed since the offer. */
async function addAliases(ctx: DataCtx, id: string): Promise<void> {
  const { names } = await lost(ctx, id);
  const list = storedAliases(nodeOf(ctx.data, id)?.attrs?.[ALIASES]);
  if (!names.length || !list) {
    addToast(t("Nothing to add: no link needs the old name now."), "info");
    return;
  }
  const result = await makePropertyWriter(ctx).set(id, ALIASES, JSON.stringify([...list, ...names]));
  pending.delete(id);
  addToast(writeAckMessage(result, t("Old name added as an alias"), t("Alias saved locally")));
}
