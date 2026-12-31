// 「變更」: the month calendar picks one day, and the list under it shows only that day: a heading,
// the AI runs, the edited notes (the day's journal note first) and, under them, 「那天的樣子」. An
// older day loads the older pages first.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { tn, useT } from "../../lib/i18n";
import { addDays, todayId } from "../../lib/localDate";
import { openNoteHistory } from "../../lib/history";
import WorkspaceHistoryMonth, { useHistoryMonth } from "./WorkspaceHistoryMonth";
import WorkspaceHistoryNoteRow from "./WorkspaceHistoryNoteRow";
import WorkspaceHistoryRunCard from "./WorkspaceHistoryRunCard";
import WorkspaceHistoryNotePane from "./WorkspaceHistoryNotePane";
import WorkspaceHistorySystemTidy from "./WorkspaceHistorySystemTidy";
import WorkspaceHistoryRewindCard from "./WorkspaceHistoryRewindCard";
import RewindPreview from "./RewindPreview";
import { cutForDayEnd, cutWhen, monthDayOf, type Cut } from "./rewindCut";
import { NARROW, type DetailSlot } from "./detailSlot";
import { useHistorySpace } from "./historySpace";
import { failed } from "./useLoad";
import { useHistoryFeed } from "./useHistoryFeed";
import { Button, LoadError, Pressable } from "../ui";
import type { RewindResult } from "@onden/contract";

type Props = {
  online: boolean;
  onOpenNote: (noteId: string) => void;
  /** Open one note's own history on the given day (the end of that day). */
  onOpenNoteHistory?: (noteId: string, day: string) => void;
  onOpenInbox: () => void;
  onNotice: (message: string) => void;
  /** Two columns: a row shows its note's history on the right instead of in a dialog. */
  detail?: DetailSlot;
};

type Selection = { noteId: string; day: string };
const rowKey = (s: Selection) => `${s.noteId}|${s.day}`;

function CutLine({ cut }: { cut: Cut }) {
  const t = useT();
  return <div className="wh-cut-line" role="separator" aria-label={t("Restoring to here")}><span>{t("Restoring to here")} · {cutWhen(cut)}</span></div>;
}


export default function WorkspaceHistoryChanges({ online, onOpenNote, onOpenNoteHistory, onOpenInbox, onNotice, detail = NARROW }: Props) {
  const t = useT();
  const today = todayId();
  const root = useRef<HTMLDivElement>(null);
  const { spaceId } = useHistorySpace();
  const feed = useHistoryFeed(today, spaceId);
  // The day being looked back to (「那天的樣子」), if any: the preview shows it, the list marks what lies after it.
  const [cut, setCut] = useState<Cut | null>(null);

  // What the person pressed; until then the newest day with edits.
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? feed.days[0]?.date ?? today;
  const calendar = useHistoryMonth(selected, spaceId);
  const { activity } = calendar;
  const day = feed.days.find((d) => d.date === selected) ?? null;
  // A cut is the end of a day, so a whole day is either after it or not.
  const afterCut = cut !== null && selected > cut.day;

  // An older day is not in the first page: read pages until it is covered.
  const { loadThrough } = feed;
  const covered = feed.covers(selected);
  useEffect(() => {
    if (feed.status === "ready" && !covered) void loadThrough(selected);
  }, [feed.status, covered, selected, loadThrough]);

  // 「顯示更多」: the day whose next page is being read, and the day whose last try failed.
  const [moreNotes, setMoreNotes] = useState<string | null>(null);
  const [moreNotesFailed, setMoreNotesFailed] = useState<string | null>(null);
  const showMoreNotes = async (date: string) => {
    setMoreNotes(date);
    setMoreNotesFailed(null);
    const ok = await feed.loadMoreNotes(date);
    setMoreNotes(null);
    if (!ok) setMoreNotesFailed(date);
  };

  // The rows of the selected day, top to bottom: what the arrow keys walk and the first is the default pick.
  const rows = useMemo<Selection[]>(() => (day?.notes ?? []).map((n) => ({ noteId: n.id, day: day!.date })), [day]);
  // Kept once chosen (the first row, until another is picked), so a reload that puts a new row on top
  // does not swap the history under a person who is in the middle of a restore. Another day starts
  // over at its own first row.
  const [chosen, setChosen] = useState<Selection | null>(null);
  // Another space: the open note may not be in it, so start over at the first row.
  useEffect(() => { setChosen(null); }, [spaceId]);
  const first = rows[0] ?? null;
  const keptChoice = chosen !== null && chosen.day === selected ? chosen : null;
  // An updater, not `first` itself: a row picked before this effect ran (the list is on screen a moment
  // earlier) is already queued and must win over this render's stale "nothing chosen yet".
  useEffect(() => {
    if (detail.wide && first && !keptChoice) setChosen((now) => (now !== null && now.day === first.day ? now : first));
  }, [detail.wide, first, keptChoice]);
  const current = detail.wide ? (keptChoice ?? first) : null;

  const openHistory = (noteId: string, day: string) => {
    if (detail.wide) { setChosen({ noteId, day }); return; }
    if (onOpenNoteHistory) return onOpenNoteHistory(noteId, day);
    openNoteHistory(noteId, undefined, day);
    onOpenNote(noteId);
  };

  const dayHeading = (date: string) => date === today ? `${t("Today")} ${monthDayOf(date)}` : date === addDays(today, -1) ? `${t("Yesterday")} ${monthDayOf(date)}` : monthDayOf(date);

  const loadFailed = failed(activity) || (feed.status === "error" && !feed.unavailable);
  const retryAll = () => { calendar.reload(); feed.reload(); };

  const rewound = (result: RewindResult | undefined) => {
    setCut(null);
    if (!result) { retryAll(); return; }
    const n = result.restored.length + result.undeleted.length + result.deleted.length;
    const parts = [n > 0 ? t("Restored {n} notes", { n }) : t("Nothing needed to change")];
    if (result.unwritable.length > 0) parts.push(t("{n} notes you can't edit were left alone", { n: result.unwritable.length }));
    const other = result.stale.length + result.skipped.length;
    if (other > 0) parts.push(t("{n} notes were left as they are", { n: other }));
    onNotice(parts.join(" · "));
    retryAll();
  };

  // Up and down walk the rows (the pick follows); Enter opens the note itself.
  const onListKeyDown = (event: KeyboardEvent) => {
    if (!detail.wide) return;
    const el = (event.target as HTMLElement).closest<HTMLElement>("[data-row]");
    if (!el) return;
    const at = rows.findIndex((r) => rowKey(r) === el.dataset.row);
    if (at < 0) return;
    if (event.key === "Enter") { event.preventDefault(); onOpenNote(rows[at]!.noteId); return; }
    const next = event.key === "ArrowDown" ? rows[at + 1] : event.key === "ArrowUp" ? rows[at - 1] : undefined;
    if (!next) return;
    event.preventDefault();
    setChosen(next);
    root.current?.querySelector<HTMLElement>(`[data-row="${rowKey(next)}"]`)?.focus();
  };

  return (
    <div ref={root} className="wh-changes" onKeyDown={onListKeyDown}>
      {cut && !detail.wide && <RewindPreview cut={cut} online={online} dialog onClose={() => setCut(null)} onRewound={rewound} />}
      {detail.host && createPortal(
        cut ? <RewindPreview cut={cut} online={online} dialog={false} onClose={() => setCut(null)} onRewound={rewound} />
        : current ? (
          <WorkspaceHistoryNotePane
            noteId={current.noteId}
            day={current.day}
            online={online}
            onOpenNote={onOpenNote}
            onChanged={retryAll}
          />
        ) : <p className="wh-empty wh-detail-empty">{t("Pick a change to see what changed here")}</p>,
        detail.host,
      )}
      {loadFailed && (
        <LoadError failed={t("Couldn't load the history.")} online={online} onRetry={retryAll} />
      )}

      {cut && (
        <p className="wh-cut-banner" role="status">
          {t("Looking back to {when}. Changes after it are dimmed: a restore would undo them.", { when: cutWhen(cut) })}{" "}
          <Pressable type="button" className="wh-link" onClick={() => setCut(null)}>{t("Close preview")}</Pressable>
        </p>
      )}

      <WorkspaceHistoryMonth selected={selected} today={today} calendar={calendar} onPick={setPicked} />

      {feed.status === "loading" && <p className="wh-empty">{t("Loading…")}</p>}

      {day && (
        <section key={day.date} className="wh-day-group" data-day={day.date}>
          <h3 className="wh-day-title phone-section-heading">
            {dayHeading(day.date)}{" "}
            <span className="wh-day-count">· {day.notes_total > 0 ? tn("{n} note · {edits} edits", "{n} notes · {edits} edits", day.notes_total, { edits: day.edits_total }) : t("{n} edits", { n: day.edits_total })}</span>
          </h3>
          {cut?.day === day.date && <CutLine cut={cut} />}
          {(day.rewinds ?? []).map((rewind) => (
            <WorkspaceHistoryRewindCard
              key={rewind.rewind_id}
              rewind={rewind}
              online={online}
              afterCut={afterCut}
              onOpenInbox={onOpenInbox}
              onNotice={onNotice}
              onChanged={retryAll}
            />
          ))}
          {(day.system_tidies ?? []).map((tidy) => (
            <WorkspaceHistorySystemTidy
              key={`${tidy.batch}:${tidy.at}`}
              tidy={tidy}
              onOpenNote={(noteId) => openHistory(noteId, day.date)}
              selectedNoteId={current !== null && current.day === day.date ? current.noteId : null}
            />
          ))}
          {day.agent_runs.map((run) => (
            <WorkspaceHistoryRunCard
              key={run.run_id}
              run={run}
              online={online}
              afterCut={afterCut}
              onOpenNoteHistory={(noteId) => openHistory(noteId, day.date)}
              selectedNoteId={current !== null && current.day === day.date ? current.noteId : null}
              onOpenInbox={onOpenInbox}
              onNotice={onNotice}
              onChanged={retryAll}
            />
          ))}
          {day.notes.length > 0 && (
            <ul className="wh-notes">
              {day.notes.map((n) => {
                const key = rowKey({ noteId: n.id, day: day.date });
                return (
                  <WorkspaceHistoryNoteRow
                    key={n.id}
                    note={n} online={online} rowId={key} selected={current !== null && rowKey(current) === key}
                    afterCut={afterCut}
                    onOpen={() => openHistory(n.id, day.date)}
                  />
                );
              })}
              {day.notes_total > day.notes.length && (
                <li className="wh-more-item">
                  <Pressable type="button" className="wh-link" disabled={!online || moreNotes === day.date} onClick={() => void showMoreNotes(day.date)}>
                    {t("Show more ({n} left)", { n: day.notes_total - day.notes.length })}
                  </Pressable>
                  {moreNotesFailed === day.date && <span className="wh-empty"> {t("Couldn't load the history.")}</span>}
                </li>
              )}
            </ul>
          )}
          {day.date !== today && (
            <Button variant="secondary" className="wh-touch wh-day-look" onClick={() => setCut(cutForDayEnd(day.date, day.end_at))}>{t("How it looked that day")}</Button>
          )}
        </section>
      )}

      {!day && (feed.status === "ready" || feed.unavailable) && (
        covered ? (
          <p className="wh-empty">{feed.days.length === 0 && !feed.hasMore ? t("No changes yet.") : t("No edits on this day.")}</p>
        ) : feed.moreStatus === "error" ? (
          <LoadError failed={t("Couldn't load the history.")} online={online} onRetry={() => void loadThrough(selected)} />
        ) : <p className="wh-empty">{t("Loading…")}</p>
      )}
    </div>
  );
}
