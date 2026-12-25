import { shownTextOf } from "./shownBody.js";
import { q, requireTransaction } from "../db.js";
import type { ActorCtx } from "../types.js";
import { extractAttributes, extractFrontmatterAttributes } from "../utils.js";
import { slugify, isSystemAttr } from "@onden/markdown";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { assertAuthority } from "../spine/authority.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { runCascade } from "../spine/mutate.js";
import { recordAttributeChange } from "./attributeChange.js";
import { TAG_NODE_TYPE, isTag } from "@onden/markdown/contract";
import { freeSlug, slugFor, type SlugNode } from "../spine/noteSlugs.js";

import { liveNodeSql } from "../spine/nodeSql.js";
// Wikilink edges live in a leaf module (nodeHooks re-links on an `aliases`
// change, and nodes.ts reaches nodeHooks through attributeChange.ts).
export { relinkTarget, syncWikilinkEdges } from "./wikilinkEdges.js";

/** Which values of a text this derivation may write. Each rail asks with its own reader, so another text is read the way the derived one is. */
type MayWrite = (read: (text: string) => Record<string, string>) => (key: string, value: string) => boolean;

/** Only the values `text` gives too: what the note shows by now (syncQueuedNodeAttributes). */
const givenBy = (text: string): MayWrite => (read) => {
  const there = read(text);
  return (key, value) => there[key] === value;
};

/** Only the values `text` does not give: what a save added to the text stored before it (services/bodySideEffects.ts, a save by a session's token). */
export const notGivenBy = (text: string): MayWrite => (read) => {
  const there = read(text);
  return (key, value) => there[key] !== value;
};

/** Post-commit derivation is a new authorized write. Recheck after the queue
 * wait, then commit both attribute rails and their events together. The low-level
 * reconcilers below also serve create flows already inside their root mutation.
 * `may`: which of `markdown`'s values are this writer's to derive; without it, all of them. */
export function syncAuthorizedNodeAttributes(
  workspaceId: string, nodeId: string, markdown: string,
  authenticated: ActorCtx, causeEventId?: string, may?: MayWrite,
): Promise<void> {
  return withEventTransaction(workspaceId, async () => {
    const actor = await resolveCurrentActor(authenticated, workspaceId);
    await assertAuthority(actor, { kind: "node", nodeId, op: "write_node" });
    await syncAttributesAndDispatch(workspaceId, nodeId, markdown, actor, causeEventId, may);
    await syncFrontmatterAttributes(workspaceId, nodeId, markdown, actor, causeEventId, may);
  });
}

/** The derivation a save queued to run after its commit, as the actor that saved. `saved` is the text that save stored. By the time the queue
 * reaches it the note may have been written again, by someone else or by a session, whose saves derive in their own transaction, ahead of the queue
 * (services/bodySideEffects.ts). Then this save's actor derives only the values its own text gave and the text the note shows NOW
 * still gives: a value the newer text moved or dropped is not this save's to write any more (the older text would put the old value back over the
 * newer one), and a value only the newer text has was never this actor's text, so it is never written under this actor's name. The newer text's
 * own writer derives those (its queued task or its own transaction; a text that came by sync brings the attributes its writer's node derived).
 * A value both texts give is written as this save's actor, re-checked as always; one already stored is no change and no event. With the note
 * unchanged this is exactly syncAuthorizedNodeAttributes. */
export function syncQueuedNodeAttributes(
  workspaceId: string, nodeId: string, saved: string, authenticated: ActorCtx, triggerEventId: string,
): Promise<void> {
  return withEventTransaction(workspaceId, async () => {
    const now = await shownTextOf(workspaceId, nodeId); // what the note shows now: the text a derivation reads
    await syncAuthorizedNodeAttributes(workspaceId, nodeId, saved, authenticated, triggerEventId, now === null || now === saved ? undefined : givenBy(now));
  });
}

// Read-then-pick: inherently racy under concurrent creates of the same title
// (both callers can see "free"). The backstop is the DB — migration 064's
// partial unique index (migration 099: per space) rejects the loser with 23505,
// and create paths wrap their INSERT in retryOnSlugConflict below so the race
// resolves to a retry instead of a 500.
//
// Slugs are unique per space (migration 099): pass where the note lives —
// `spaceId` (null = a tag definition), or `parentId` (the note goes under it),
// or `excludeId` alone for a rename (that note's own space). With none of them
// the check spans the workspace (still unique, but a collision can reveal a
// note in a space the caller cannot see).
export type SlugScope = { excludeId?: string; spaceId?: string | null; parentId?: string | null };

export async function uniqueSlug(workspaceId: string, base: string, scope: string | SlugScope = {}): Promise<string> {
  const opts: SlugScope = typeof scope === "string" ? { excludeId: scope } : scope;
  let spaceId: string | null | undefined = opts.spaceId;
  if (spaceId === undefined && opts.parentId) {
    const parent = (await q<{ space_id: string | null; node_type: string }>(
      `SELECT space_id::text, node_type FROM content_nodes WHERE id = $1`, [opts.parentId])).rows[0];
    if (parent && !isTag(parent)) spaceId = parent.space_id;
  }
  if (spaceId === undefined && opts.excludeId) {
    const self = (await q<{ space_id: string | null }>(`SELECT space_id::text FROM content_nodes WHERE id = $1`, [opts.excludeId])).rows[0];
    if (self) spaceId = self.space_id;
  }
  return freeSlug(workspaceId, base, { excludeId: opts.excludeId, spaceId });
}

/** Tag-node slug (MB3): 'tag-' + the Unicode-preserving slugify, suffixed
 *  unique like every note create. The old inline SQL regexp was ASCII-only —
 *  every pure-CJK tag name collapsed to 'tag--', so the SECOND Chinese tag
 *  hit the (workspace,slug) unique index and surfaced as a 500 (and same-name
 *  segments under different parents collided on 'tag-<name>' the same way). */
export async function uniqueTagSlug(workspaceId: string, name: string, excludeId?: string): Promise<string> {
  return uniqueSlug(workspaceId, slugFor({ node_type: TAG_NODE_TYPE }, name), { excludeId, spaceId: null });
}

// The slug a title gives a node, and the next free one (D55: the one rule), are in spine/noteSlugs.ts: a node that takes a restore or a move by change bundle
// works the slug out by the same functions (batch 4a, own-node-transport §2.12.6).
export { slugFor, type SlugNode } from "../spine/noteSlugs.js";

/** The free slug node `node.id` gets when it carries `title`: slugFor, unique
 *  in the node's space (its own current slug does not count as taken). For a
 *  write that sets the slug in its own UPDATE (nodeUpdate, tagIdentity,
 *  markLive, the event-history undo). */
export async function slugForTitle(workspaceId: string, node: SlugNode & { id: string }, title: string): Promise<string> {
  return uniqueSlug(workspaceId, slugFor(node, title), node.id);
}

/** True iff e is the Postgres unique-violation (23505) on the slug index
 *  (content_nodes_space_slug_uq, migration 099) — i.e. "lost the
 *  uniqueSlug race", not some other constraint. */
export function isSlugConflict(e: unknown): boolean {
  const err = e as { code?: string; constraint?: string } | null;
  return err?.code === "23505" && err?.constraint === "content_nodes_space_slug_uq";
}

/** Re-run a create that lost the slug race. fn must (a) recompute its slug —
 *  call uniqueSlug INSIDE fn, never before it — and (b) contain the whole
 *  INSERT transaction: Postgres aborts the tx on 23505, so nothing of the
 *  failed attempt survives to resume. Two retries is plenty — each retry
 *  re-reads the now-committed winner and picks the next free suffix; losing
 *  three times in a row means something other than a race is wrong. */
export async function retryOnSlugConflict<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      if (retries-- <= 0 || !isSlugConflict(e)) throw e;
    }
  }
}

/** Syncs inline `#key=value` attributes from markdown into node_attributes.
 *
 *  Parses the markdown, diffs against existing rows, and for each *changed*
 *  attribute:
 *    1. writes the new value (source='derived')
 *
 *  Non-destructive: attributes not present in the new markdown are preserved.
 *  Markdown represents *additions*, not an authoritative state of every
 *  attribute on the node — explicit attributes (set via the /attributes
 *  endpoint) and older dispatcher-derived ones survive content edits. */
/** Record text-derived values (one rail: inline or frontmatter) through
 *  services/attributeChange.ts, each as its own ATTRIBUTE_SET under the
 *  precedence rule (sync-protocol §5). The
 *  writer must be able to write the note: rooted as a cascade on that check,
 *  so it joins a create's or edit's cascade or opens one after commit. */
async function recordDerivedAttributes(
  workspaceId: string, nodeId: string, values: Record<string, string>,
  source: "markdown" | "frontmatter", actor: ActorCtx, causeEventId?: string,
): Promise<{ changed: Array<{ key: string; old: string | null; new: string }> }> {
  const changed: Array<{ key: string; old: string | null; new: string }> = [];
  await runCascade({ actor, workspaceId, authority: { kind: "node", nodeId, op: "write_node" }, causeEventId }, async () => {
    for (const [key, value] of Object.entries(values)) {
      const result = await recordAttributeChange({
        workspaceId, nodeId, key, actor,
        next: { value, source }, rule: "priority",
        authority: { kind: "cascade" },
        uiContext: `node.${source}.derive`,
      });
      if (result.written) changed.push({ key, old: result.previous?.value ?? null, new: value });
    }
  });
  return { changed };
}

// Which attributes a note's text gives it, decided here and nowhere else: the two rails below, and bodyAttributes over both.
// Reserved keys (domain-owned indices) are never a text's to write.
const userKeys = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).filter(([key]) => !isSystemAttr(key)));
const inlineValues = (markdown: string) => userKeys(extractAttributes(markdown));
const frontmatterValues = (markdown: string) => userKeys(extractFrontmatterAttributes(markdown) ?? {});

/** Every attribute `markdown` gives, with the rail it came by; frontmatter wins over an inline value of the same key (spine/attributeSource.ts). */
export function bodyAttributes(markdown: string): Map<string, { value: string; source: "markdown" | "frontmatter" }> {
  const rail = (values: Record<string, string>, source: "markdown" | "frontmatter") => Object.entries(values).map(([key, value]) => [key, { value, source }] as const);
  return new Map([...rail(inlineValues(markdown), "markdown"), ...rail(frontmatterValues(markdown), "frontmatter")]);
}

/** One rail's derivation: what `read` finds in `markdown`, narrowed by `may` (without it, all of it), written as `source`. */
const deriveRail = (read: (markdown: string) => Record<string, string>, source: "markdown" | "frontmatter") => async (
  workspaceId: string,
  nodeId: string,
  markdown: string,
  actor: ActorCtx,
  causeEventId?: string,
  may?: MayWrite,
): Promise<{ changed: Array<{ key: string; old: string | null; new: string }> }> => {
  const allowed = may?.(read);
  const next = Object.fromEntries(Object.entries(read(markdown)).filter(([key, value]) => allowed === undefined || allowed(key, value)));
  if (Object.keys(next).length === 0) return { changed: [] };
  return recordDerivedAttributes(workspaceId, nodeId, next, source, actor, causeEventId);
};

export const syncAttributesAndDispatch = deriveRail(inlineValues, "markdown");

// W2 P5: extract YAML frontmatter (top-of-doc `---` block) into
// node_attributes with source='frontmatter'. Parallel to the body-inline
// extraction above — different source distinguishes file-level YAML from
// paragraph-level `key:: value`, so future edits to either surface only
// touch their slice.
//
// Reference: Obsidian model treats frontmatter (file-level) and inline
// attrs (block-level) as parallel but distinct sources — Onden mirrors.
//
// Last-write semantics on the SAME key across sources: whichever sync runs
// LAST wins on disk. Currently we call this AFTER syncAttributesAndDispatch
// in the route handler, so frontmatter takes precedence over body-inline
// for keys present in both (matches Obsidian, where frontmatter is the
// authoritative file-level surface).
export const syncFrontmatterAttributes = deriveRail(frontmatterValues, "frontmatter");
