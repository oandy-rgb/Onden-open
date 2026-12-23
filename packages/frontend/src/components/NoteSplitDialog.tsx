import { useEffect, useMemo, useState } from "react";
import {
  movedParts, noteSplitChoices, noteSplitParts, splitBlocked, suggestedNoteSplit, type NoteSplitBy, type NoteSplitKeep,
} from "@onden/markdown/note-split";
import type { ContentNode } from "../lib/api";
import { addToast, useOnline } from "../lib/appStore";
import { blockChildWriter, drafts, noteSplitWriter, reads, type SplitPreviewAnswer } from "../lib/data";
import { tn, useT } from "../lib/i18n";
import { displayTitle } from "../lib/noteLabel";
import { Modal, Pressable, Segmented } from "./ui";
import "./ConfirmDialog.css";
import "./NoteSplitDialog.css";

// 「拆分…」's preview (docs/architecture/proposals/split-large-note-2026-12-05.md): where the cuts fall (the same
// pure rule the server cuts by, @onden/markdown noteSplit.ts, so the list is drawn at once), what stays in the
// note, and what would break — asked of the server, which refuses the split while anything points into a place of
// the note. Confirming is one write (lib/data noteSplitWriter): saved, or kept in this device's queue offline.

type ByKey = "h1" | "h2" | "lines";
const keyOf = (by: NoteSplitBy): ByKey => (by.kind === "lines" ? "lines" : by.level === 1 ? "h1" : "h2");

type Rewrite = NonNullable<Awaited<ReturnType<typeof drafts.beginRewrite>>>;

export default function NoteSplitDialog({ node, onClose }: { node: Pick<ContentNode, "id" | "title">; onClose: () => void }) {
  const t = useT();
  const online = useOnline();
  // The note's text as saved: its pending edit goes first, so the server cuts the text this preview shows.
  const [reloadSeq, setReloadSeq] = useState(0);
  const loadKey = `${node.id}:${reloadSeq}`;
  const [loaded, setLoaded] = useState<{ key: string; rewrite: Rewrite | null; failed: boolean } | null>(null);
  const [by, setBy] = useState<NoteSplitBy | null>(null);
  const [keep, setKeep] = useState<NoteSplitKeep>("toc");
  const [checkState, setCheckState] = useState<{ key: string; answer: SplitPreviewAnswer } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => setReloadSeq((n) => n + 1);
  useEffect(() => {
    let current = true;
    void drafts.beginRewrite(node as ContentNode).then((r) => {
      if (!current) return;
      if (!r) { setLoaded({ key: loadKey, rewrite: null, failed: true }); return; }
      setLoaded({ key: loadKey, rewrite: r, failed: false });
      setBy((currentBy) => currentBy ?? suggestedNoteSplit(r.body));
    });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened dialog or explicit "Look again"
  }, [loadKey]);

  const rewrite = loaded?.key === loadKey ? loaded.rewrite : null;
  const loadFailed = loaded?.key === loadKey && loaded.failed;
  const body = rewrite?.body ?? "";
  const choices = useMemo(() => (rewrite ? noteSplitChoices(body) : []), [rewrite, body]);
  const parts = useMemo(() => (rewrite && by ? noteSplitParts(body, by) : []), [rewrite, body, by]);
  const moving = movedParts(parts, keep);
  const titled = parts.map((p, i) => p.title || t("Part {n}", { n: i + 1 }));
  const previewKey = rewrite && by && parts.length >= 2 ? `${loadKey}:${keyOf(by)}:${keep}:${online ? 1 : 0}` : "";

  // What is in the way: asked again for each way of cutting (the note's own links depend on where the cuts fall).
  useEffect(() => {
    if (!rewrite || !by || !previewKey) return;
    let current = true;
    void reads.workspace.waitingForJoin()
      .then((waiting) => (waiting ? null : noteSplitWriter.preview(node.id, rewrite.body, { by, keep })))
      .then((answer) => { if (current && answer) setCheckState({ key: previewKey, answer }); });
    return () => { current = false; };
  }, [node.id, rewrite, by, keep, previewKey]);

  const check = previewKey && checkState?.key === previewKey ? checkState.answer : null;

  const blockers = check?.kind === "preview" ? check.blockers : null;
  const blocked = blockers !== null && splitBlocked(blockers);
  const canSplit = !!rewrite && !!by && parts.length >= 2 && moving.length > 0 && !busy && !blocked
    && check !== null && check.kind !== "changed" && check.kind !== "failed";

  async function confirm() {
    if (!rewrite || !by) return;
    setBusy(true);
    const outcome = await noteSplitWriter.split(node.id, rewrite.body, { by, keep });
    setBusy(false);
    if (outcome.kind === "done") {
      rewrite.adopt(outcome.noteMarkdown);
      addToast(tn("Split into {n} note.", "Split into {n} notes.", outcome.childIds.length, { n: outcome.childIds.length }), "success", {
        label: t("Undo"),
        // One restore of the split's event: the note's text back, the new notes to the trash.
        onClick: () => {
          let restored = false;
          void drafts.restore(node.id, async () => {
            const back = await blockChildWriter.undo(node.id, outcome.eventId);
            restored = back !== null;
            return back ?? undefined;
          }).then((ran) => { if (ran && restored) addToast(t("Undone"), "success"); });
        },
      });
      onClose();
    } else if (outcome.kind === "queued") {
      addToast(t("Kept on this device: the note is split when the server is reachable. Leave it unchanged until then, or it is not split."), "info");
      onClose();
    } else if (outcome.kind === "blocked") {
      setCheckState({ key: previewKey, answer: { kind: "preview", parts: check?.kind === "preview" ? check.parts : [], blockers: outcome.blockers } });
    } else if (outcome.kind === "changed") {
      setCheckState({ key: previewKey, answer: { kind: "changed" } });
    }
  }

  const options = choices.map((c) => ({
    value: keyOf(c.by),
    label: c.by.kind === "lines" ? t("Every {n} lines", { n: c.by.size }) : t(c.by.level === 2 ? "By ## headings" : "By # headings"),
  }));

  return (
    <Modal label={t("Split this note")} className="confirm-dialog-backdrop" busy={busy} onClose={onClose}>
      <div className="confirm-dialog ui-surface--modal note-split-dialog">
        <p className="confirm-dialog-title">{t("Split “{title}” into child notes", { title: displayTitle(node.title) })}</p>
        {loadFailed ? (
          <p className="confirm-dialog-message">{t("The note's last edit was not saved, so it can't be split now.")}</p>
        ) : !rewrite || !by ? (
          <p className="confirm-dialog-message">{t("Reading the note…")}</p>
        ) : choices.length === 0 ? (
          <p className="confirm-dialog-message">{t("This note has no headings and too few lines to split.")}</p>
        ) : (
          <>
            {options.length > 1 && (
              <Segmented label={t("How to split")} value={keyOf(by)} options={options}
                onChange={(key) => setBy(choices.find((c) => keyOf(c.by) === key)!.by)} />
            )}
            <Segmented label={t("What stays in this note")} value={keep} onChange={setKeep} options={[
              { value: "toc", label: t("Only a list of links") },
              { value: "first", label: t("The first part and the list") },
            ]} />
            <p className="note-split-summary">
              {tn("Makes {n} child note under this one.", "Makes {n} child notes under this one.", moving.length, { n: moving.length })}
            </p>
            <ol className="note-split-parts" aria-label={t("Parts")}>
              {parts.map((p, i) => (
                <li key={p.from} className={keep === "first" && i === 0 ? "note-split-part note-split-part-kept" : "note-split-part"}>
                  <span className="note-split-part-row">
                    <span className="note-split-part-title">{titled[i]}</span>
                    <span className="note-split-part-lines">
                      {keep === "first" && i === 0 ? t("stays here") : tn("{n} line", "{n} lines", p.lines, { n: p.lines })}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
            <SplitCheck check={check} />
          </>
        )}
        <div className="confirm-dialog-actions">
          <Pressable className="schema-lens-action" onClick={onClose} disabled={busy}>{t("Cancel")}</Pressable>
          {check?.kind === "changed" && <Pressable className="schema-lens-action" onClick={load}>{t("Look again")}</Pressable>}
          <Pressable className="schema-lens-action note-split-confirm" disabled={!canSplit} onClick={() => void confirm()}>
            {busy ? t("Splitting…") : tn("Split into {n} note", "Split into {n} notes", moving.length, { n: moving.length })}
          </Pressable>
        </div>
      </div>
    </Modal>
  );
}

/** What the server said about this way of cutting: nothing in the way, what is, or why it could not ask. */
function SplitCheck({ check }: { check: SplitPreviewAnswer | null }) {
  const t = useT();
  if (check === null) return <p className="note-split-check">{t("Checking links to this note…")}</p>;
  if (check.kind === "offline") return <p className="note-split-check">{t("Offline: links are checked when the split is sent. If something points into this note then, it is not split.")}</p>;
  if (check.kind === "changed") return <p className="note-split-check note-split-check-warn">{t("The note changed since this preview. Look again.")}</p>;
  if (check.kind === "failed") return <p className="note-split-check note-split-check-warn">{check.message}</p>;
  const b = check.blockers;
  if (!splitBlocked(b)) return <p className="note-split-check">{t("Nothing points into a part of this note: links to the note as a whole still open it.")}</p>;
  const names = b.links.notes.filter((_, i) => i < 5).map((n) => `“${displayTitle(n.title)}”`).join(t(", "));
  const more = b.links.notes.length > 5 ? t(" and {n} more", { n: b.links.notes.length - 5 }) : "";
  const unseen = b.links.hidden_count > 0 ? ` ${t("({n} more you can't see)", { n: b.links.hidden_count })}` : "";
  return (
    <div className="note-split-check note-split-check-warn" role="alert">
      <p>{t("Not split for now, so no link ends up pointing at nothing:")}</p>
      <ul>
        {b.links.notes.length + b.links.hidden_count > 0 && <li>{t("Links from other notes to a heading or paragraph here: {notes}", { notes: `${names}${more}${unseen}` })}</li>}
        {b.own_links > 0 && <li>{tn("{n} link in this note points to another part of it.", "{n} links in this note point to other parts of it.", b.own_links, { n: b.own_links })}</li>}
        {b.paragraphs > 0 && <li>{tn("{n} paragraph has its own tags, task or review card.", "{n} paragraphs have their own tags, tasks or review cards.", b.paragraphs, { n: b.paragraphs })}</li>}
        {b.pages && <li>{t("This note keeps pages, a drawing or slides beside its text.")}</li>}
      </ul>
    </div>
  );
}
