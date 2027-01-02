// The inbox page (收件匣): first what waits for a decision (DecideSection), then the
// captures nobody has filed yet, newest first. Each
// can be kept as it is (only the inbox tag comes off; undo puts it back), moved
// under a note (that files it too), given a
// tag (the note's own tag row, ＋ Tag), turned into a task, or deleted. Nothing here asks a question the person
// did not start; an empty inbox is the good state.

import { useState } from "react";
import { Check, FolderInput, Inbox, ListChecks, Plus, Trash2 } from "lucide-react";
import { ellipsize, plainInline, stripLineMarker } from "@onden/markdown";
import { readerMarkdown } from "@onden/markdown/reader";
import type { ContentNode } from "../../lib/api";
import { addToast, getNode, useTagRows, useAllNodes, useOverviewNodes } from "../../lib/appStore";
import { nodeActions, tagWriter } from "../../lib/data";
import { usePersonalSpaceId } from "../../lib/spaces";
import { getLocale, useT } from "../../lib/i18n";
import { dayAndClock } from "../../lib/localDate";
import { agoLabel } from "../../lib/timeLabels";
import { useIsMobile } from "../../hooks/useIsMobile";
import { PhonePageHead } from "../../components/phone";
import { useTasksEnabled } from "../../hooks/useModuleFilter";
import { Button, Pressable } from "../../components/ui";
import MoveToDialog from "../../components/MoveToDialog";
import TitleTagRow from "../../components/TitleTagRow";
import type { ModuleScreenProps } from "../types";
import { createQuickTaskUnder, quickTaskFromReading, unscheduledTask } from "../taskParts";
import { inboxTagId, pendingCaptures } from "./inbox";
import { openQuickCapture } from "./openQuickCapture";
import { displayTitle } from "../../lib/noteLabel";
import { nodeTagIds } from "../../lib/nodeTags";
import DecideSection from "./DecideSection";
import "./InboxScreen.css";
import EmptyState from "../../components/EmptyState";
import { taskFromLine } from "./captureText";

/** The words under the title: the body without its first line (that is the title), kept short. */
function excerpt(node: ContentNode): string {
  const rest = readerMarkdown(node.markdown ?? "").trim().split("\n").slice(1).map(stripLineMarker).map((line) => plainInline(line)).join(" ").replace(/\s+/g, " ").trim();
  return ellipsize(rest, 140);
}

/** Where a note is filed, as the person arranged it: its parent, space and tags. Null once it is gone. */
function placeOf(id: string): { parent: string | null; space: string | null | undefined; tags: string } | null {
  const node = getNode(id);
  return node && !node.deleted_at ? { parent: node.parent_id ?? null, space: node.space_id, tags: nodeTagIds(node).sort().join() } : null;
}
// A space the server has not named yet (a note made offline) is no move.
const samePlace = (a: ReturnType<typeof placeOf>, b: ReturnType<typeof placeOf>) =>
  !!a && !!b && a.parent === b.parent && a.tags === b.tags && (!a.space || !b.space || a.space === b.space);

export default function InboxScreen({ onOpenNode, inTab = false }: ModuleScreenProps) {
  return <Inboxed onOpenNode={onOpenNode} inTab={inTab} />;
}

/** `spaceId`: only that space's captures, drawn inside its space page (no head of its own, nothing to decide there). */
export function Inboxed({ onOpenNode, inTab = false, spaceId }: { onOpenNode: (id: string) => void; inTab?: boolean; spaceId?: string }) {
  const t = useT();
  const phone = useIsMobile();
  const nodes = useAllNodes();
  const overviewNodes = useOverviewNodes();
  const tags = useTagRows() ?? [];
  const tasksOn = useTasksEnabled();
  const tagId = inboxTagId(tags);
  const all = pendingCaptures(nodes, tags);
  const personal = usePersonalSpaceId();
  const titled = !inTab && !spaceId;
  /** Quick capture writes into the person's own inbox, so another space's page starts its captures itself. */
  const shared = !!spaceId && spaceId !== personal;
  const waiting = spaceId ? all.filter((node) => node.space_id === spaceId) : all;
  const [moving, setMoving] = useState<ContentNode | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  /** Runs one change to a capture; the writers report their own failures. */
  async function run(node: ContentNode, job: () => Promise<unknown>) {
    if (busy.has(node.id)) return;
    setBusy((ids) => new Set(ids).add(node.id));
    try { await job(); } catch { /* reported by the writer */ } finally {
      setBusy((ids) => new Set([...ids].filter((id) => id !== node.id)));
    }
  }

  /** Filed: taken out of the inbox (the creation time stays, and so does the capture flag). */
  const file = (node: ContentNode) => tagId ? tagWriter.remove(node.id, tagId) : Promise.resolve();

  // Kept where it is: filing with no move, so it can be put back. Undo takes back only that: once the note has been
  // moved, tagged or deleted since, the inbox tag would hide it from the tree again, so nothing is changed.
  async function keep(node: ContentNode) {
    if (!tagId) return;
    await file(node);
    const kept = placeOf(node.id);
    const undo = () => {
      if (!samePlace(kept, placeOf(node.id))) return addToast(t("The note was changed since, so this was not undone."), "info");
      void tagWriter.apply(node.id, tagId).catch(() => { /* reported by the writer */ });
    };
    addToast(t("Kept “{title}” here", { title: displayTitle(node.title) }), "success", { label: t("Undo"), onClick: undo });
  }

  // A task on the capture's own note: the words are read as quick-add reads them, and
  // the capture is filed — it stays a note, now with a task in it.
  async function makeTask(node: ContentNode) {
    const first = (node.markdown || node.title).trim().split("\n", 1)[0] ?? "";
    const reading = taskFromLine(first, { ...dayAndClock(), locale: getLocale() });
    const unread = reading.doubtful[0]?.text;
    await createQuickTaskUnder(node.id, unread ? unscheduledTask(first) : quickTaskFromReading({ ...reading, title: reading.title || displayTitle(node.title) }));
    if (unread) addToast(t("Didn't understand this part: “{piece}”. The task has no date.", { piece: unread }), "info");
    await file(node);
  }

  return (
    <>
    {titled && <PhonePageHead title={t("Inbox")} />}
    <section className="capture-inbox phone-page-fade" aria-labelledby={!titled || phone ? undefined : "capture-inbox-title"} aria-label={!titled || phone ? t("Inbox") : undefined}>
      {titled && (
        <header className="capture-inbox-header">
          {/* A phone names the page in its head. */}
          {!phone && <h1 id="capture-inbox-title" className="capture-inbox-title">{t("Inbox")}</h1>}
          <p className="capture-inbox-sub">{t("Things you jotted down that are not filed yet.")}</p>
        </header>
      )}

      {!spaceId && <DecideSection onOpenNode={onOpenNode} />}
      {shared && waiting.length > 0 && (
        <Button size="sm" onClick={() => openQuickCapture(spaceId)}><Plus size={16} aria-hidden="true" /> {t("Quick capture")}</Button>
      )}

      {waiting.length === 0 ? (
        <EmptyState icon={<Inbox size={24} strokeWidth={1.5} aria-hidden="true" />} title={t("Nothing waiting. What you jot down without a place lands here.")}
          ctaLabel={t("Quick capture")} onCta={() => openQuickCapture(spaceId)} />
      ) : (
        <ul className="capture-inbox-list">
          {waiting.map((node) => {
            const title = displayTitle(node.title);
            const rowBusy = busy.has(node.id);
            return (
              <li key={node.id} className="capture-inbox-item">
                <Pressable type="button" className="capture-inbox-text" onClick={() => onOpenNode(node.id)}>
                  <span className="capture-inbox-item-title phone-list-text">{title}</span>
                  {excerpt(node) && <span className="capture-inbox-excerpt">{excerpt(node)}</span>}
                  <span className="capture-inbox-when phone-small-label">{agoLabel(node.created_at)}</span>
                </Pressable>
                <div className="capture-inbox-actions phone-control-text">
                  <Button size="sm" disabled={rowBusy} onClick={() => void run(node, () => keep(node))} aria-label={t("Keep “{title}” here", { title })}>
                    <Check size={16} aria-hidden="true" /> {t("Keep here")}
                  </Button>
                  <Button size="sm" disabled={rowBusy} onClick={() => setMoving(node)} aria-label={t("Move “{title}” to…", { title })}>
                    <FolderInput size={16} aria-hidden="true" /> {t("Move to…")}
                  </Button>
                  {tasksOn && (
                    <Button size="sm" disabled={rowBusy} onClick={() => void run(node, () => makeTask(node))} aria-label={t("Make “{title}” a task", { title })}>
                      <ListChecks size={16} aria-hidden="true" /> {t("Make a task")}
                    </Button>
                  )}
                  <Button size="sm" disabled={rowBusy} onClick={() => void run(node, () => nodeActions.delete(node.id))} aria-label={t("Delete “{title}”", { title })}>
                    <Trash2 size={16} aria-hidden="true" /> {t("Delete")}
                  </Button>
                </div>
                {/* Tags are added here, with the note's own tag row (＋ Tag). The inbox's
                    own tag is not shown on it: taking it off is what filing does. */}
                <TitleTagRow node={node} tags={tags.filter((tag) => tag.id !== tagId)} onToggleTag={() => {}} />
              </li>
            );
          })}
        </ul>
      )}

      {moving && (
        <MoveToDialog node={moving} nodes={overviewNodes} onClose={() => setMoving(null)}
          onPick={(parentId) => void run(moving, async () => {
            // Under a note, or the top level: either way it is now an ordinary note.
            await nodeActions.assignToGroup(moving.id, parentId);
            await file(moving);
          })} />
      )}
    </section>
    </>
  );
}
