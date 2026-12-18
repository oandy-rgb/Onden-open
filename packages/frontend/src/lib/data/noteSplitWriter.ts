// 「拆成幾則」 (docs/architecture/proposals/split-large-note-2026-12-05.md): ask the server what a split makes and
// what is in the way, and do the split — one write, which the server makes one restorable event. Unlike moving
// one part into a child note, the split may wait offline: it goes into the write queue (submitWrite, under one
// idempotency key) behind the note's earlier saves, and the server checks it against the text it was made from
// when it arrives. An edit of the note queued behind it means it is not sent (queuedSplit.ts). The undo is the
// block-child writer's (one restore of the event, cascade).

import { api, ApiError } from "../api";
import { webCryptoSha256 } from "../hex";
import type { NoteSplitBy, NoteSplitKeep, SplitBlockers } from "@onden/markdown/note-split";
import { submitWrite } from "./writeQueue";
import { reportWriteFailure, requestFailureMessage } from "./writeErrors";
import { t } from "../i18n";
import type { DataCtx } from "./types";

export type SplitChoice = { by: NoteSplitBy; keep: NoteSplitKeep };

export type SplitPreviewAnswer =
  | { kind: "preview"; parts: Array<{ title: string; lines: number }>; blockers: SplitBlockers }
  /** Not checked: no connection now. The split can still be queued; the server checks when it arrives. */
  | { kind: "offline" }
  /** The note is not the text this preview was made from (it was saved meanwhile): look again. */
  | { kind: "changed" }
  | { kind: "failed"; message: string };

export type SplitOutcome =
  | { kind: "done"; childIds: string[]; eventId: string; noteMarkdown: string }
  /** Kept in this device's queue: sent when the server is reachable. Not split yet. */
  | { kind: "queued" }
  | { kind: "blocked"; blockers: SplitBlockers }
  | { kind: "changed" }
  /** Refused or failed; the writer told the person. */
  | { kind: "refused" };

type Answer = { note: { markdown: string }; child_ids: string[]; event_id: string };

/** The refusal's blockers, and only those: the rest of the error answer (its code) is not part of SplitBlockers. */
function blockersOf(error: unknown): SplitBlockers | null {
  if (!(error instanceof ApiError) || error.code !== "split_blocked") return null;
  const { links, own_links, paragraphs, pages } = error.body as SplitBlockers;
  return { links, own_links, paragraphs, pages };
}

export function makeNoteSplitWriter(ctx: DataCtx) {
  async function request(body: string, choice: SplitChoice, dryRun: boolean) {
    const digest = webCryptoSha256();
    if (!digest) throw new Error("SHA-256 is not available");
    return JSON.stringify({
      by: choice.by, keep: choice.keep, body_hash: await digest(body),
      numbered_title: t("Part {n}"), ...(dryRun ? { dry_run: true } : {}),
    });
  }

  return {
    /** What splitting `body` (the note's text as saved) `choice`'s way makes, and what is in the way. Nothing is written. */
    async preview(noteId: string, body: string, choice: SplitChoice): Promise<SplitPreviewAnswer> {
      if (!ctx.online) return { kind: "offline" };
      try {
        const answer = await api<{ parts: Array<{ title: string; lines: number }>; blockers: SplitBlockers }>(
          `/api/nodes/${noteId}/split`, { method: "POST", body: await request(body, choice, true), headers: { "Content-Type": "application/json" } });
        return { kind: "preview", ...answer };
      } catch (error) {
        if (error instanceof ApiError && error.code === "note_changed") return { kind: "changed" };
        return { kind: "failed", message: requestFailureMessage(error, t("Could not check this note. Try again.")) };
      }
    },

    /** Split the note. `body` is the text the person previewed, already saved (drafts.beginRewrite). */
    async split(noteId: string, body: string, choice: SplitChoice): Promise<SplitOutcome> {
      let payload: string;
      try { payload = await request(body, choice, false); }
      catch (error) { reportWriteFailure(error, ctx.addToast); return { kind: "refused" }; }
      try {
        const result = await submitWrite<Answer>({ method: "POST", path: `/api/nodes/${noteId}/split`, body: payload, online: ctx.online });
        if (result.status === "queued") return { kind: "queued" };
        const answer = result.value;
        ctx.setData((state) => ({ ...state, nodes: state.nodes.map((n) => (n.id === noteId ? { ...n, markdown: answer.note.markdown } : n)) }));
        // The children arrive with the refreshed projection.
        await ctx.refresh().catch(() => ctx.addToast(t("The change is saved. Refresh to load the latest details."), "info"));
        return { kind: "done", childIds: answer.child_ids, eventId: answer.event_id, noteMarkdown: answer.note.markdown };
      } catch (error) {
        const blockers = blockersOf(error);
        if (blockers) return { kind: "blocked", blockers };
        if (error instanceof ApiError && error.code === "note_changed") return { kind: "changed" };
        reportWriteFailure(error, ctx.addToast);
        return { kind: "refused" };
      }
    },
  };
}
