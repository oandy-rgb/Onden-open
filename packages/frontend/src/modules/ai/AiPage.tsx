import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Bot, Sparkles } from "lucide-react";
import type { AgentWork } from "@onden/contract";
import type { ModuleScreenProps } from "../types";
import { aiModule, importedModules } from "../index";
import { PhonePageHead } from "../../components/phone";
import PanelHeader from "../../components/PanelHeader";
import EmptyState from "../../components/EmptyState";
import { Button, Pressable, Tab, TabList } from "../../components/ui";
import { useModuleFilter } from "../../hooks/useModuleFilter";
import { useNowMs } from "../../hooks/useNowMs";
import { onlineOperation, reads } from "../../lib/data";
import { useLiveRefetch } from "../../lib/liveInvalidation";
import { registerDictionary, useT, t as translate } from "../../lib/i18n";
import { useModuleAddress } from "../../lib/moduleAddress";
import { useSetModuleAddress } from "../../hooks/useSetModuleAddress";
import { chatFailureText, stepLine, waitingLine } from "../../lib/noteChat";
import { pollWhileVisible } from "../../lib/noteChatDom";
import { isOpenSession } from "../../lib/agentMentions";
import { openNoteAi } from "../../lib/notePhoneAi";
import { revealBlockInNote } from "../../lib/noteReveal";
import { displayTitle } from "../../lib/noteLabel";
import { relTime, timeLabel } from "../../lib/timeLabels";
import { AI_PAGE_ZH_TW } from "./strings.zh-TW";
import "./AiPage.css";

registerDictionary("zh-TW", AI_PAGE_ZH_TW);

/** While something is being answered the list is read this often, as the note's AI panel reads its thread. */
const POLL_MS = 3_000;

/** The 「AI」 page: what the reader's AI is doing now and did today, across notes, and the tabs other modules add
 *  (`aiPageTab`: skills). */
export default function AiPage({ online, onOpenNode, onOpenView }: ModuleScreenProps) {
  const t = useT();
  const title = t(aiModule.screen!.label);
  const isImported = useModuleFilter();
  const added = importedModules(isImported).flatMap((mod) => (mod.aiPageTab ? [mod.aiPageTab] : [])).sort((a, b) => a.order - b.order);
  // The tab is the page's address (`m=skills`), so a note opened from it comes Back to it; a target from elsewhere
  // is that address already (the screen's addressOf).
  const picked = useModuleAddress();
  const setPicked = useSetModuleAddress();
  const extra = added.find((tab) => tab.id === picked);
  const current = extra ? extra.id : "work";
  const tabs = [{ id: "work", label: t("Work") }, ...added.map((tab) => ({ id: tab.id, label: t(tab.label) }))]
    .map((tab) => ({ ...tab, current: tab.id === current, onSelect: () => setPicked(tab.id) }));

  return (
    <>
      {tabs.length > 1 ? <PhonePageHead tabs={tabs} label={title} /> : <PhonePageHead title={title} />}
      <div className="ai-page phone-page-fade">
        {/* A computer's header and tabs; on a phone the head above stands in for them (AiPage.css). */}
        <PanelHeader icon={<Bot size={16} />} title={title} />
        {tabs.length > 1 && (
          <TabList className="ai-page-tabs" label={title}>
            {tabs.map((tab) => <Tab key={tab.id} className="ai-page-tab" selected={tab.current} onClick={tab.onSelect}>{tab.label}</Tab>)}
          </TabList>
        )}
        {extra
          ? <Suspense fallback={<p className="ai-page-quiet">{t("Loading…")}</p>}><extra.Component online={online} onOpenNode={onOpenNode} /></Suspense>
          : <Work online={online} onOpenNode={onOpenNode} onAsk={onOpenView && (() => onOpenView("notes"))} />}
      </div>
    </>
  );
}

/** The list, read again on the live stream's ticks, and every few seconds while something is open (a step the AI
 *  takes is no event). `rows` null: never read. */
function useWork(online: boolean) {
  const [rows, setRows] = useState<AgentWork[] | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  const reading = useRef(0);
  const load = useCallback(() => {
    const mine = ++asked.current;
    reading.current++;
    return reads.agentMentions.work().then(
      ({ sessions }) => { if (mine === asked.current) { setRows(sessions); setFailed(false); } },
      () => { if (mine === asked.current) setFailed(true); }) // what was shown stays
      .finally(() => { reading.current--; });
  }, []);
  useEffect(() => { if (online) void load(); }, [online, load]);
  useLiveRefetch("changed", load, { onVisible: true, onOnline: true });
  const open = !!rows?.some((row) => isOpenSession(row.status));
  // A slow answer is waited for: the next round would discard it, and a slow line would never show anything new.
  useEffect(() => (open && online ? pollWhileVisible(() => { if (reading.current === 0) void load(); }, POLL_MS) : undefined), [open, online, load]);
  return { rows, failed, load };
}

function Work({ online, onOpenNode, onAsk }: { online: boolean; onOpenNode: (id: string) => void; onAsk?: () => void }) {
  const t = useT();
  const now = useNowMs(10_000);
  const { rows, failed, load } = useWork(online);
  const [stopping, setStopping] = useState<string | null>(null);

  if (!rows) {
    return <EmptyState size="inline" title={!online ? t("Connect to see what your AI is doing.") : failed ? t("Couldn't load this list. Try again later.") : t("Loading…")} />;
  }
  if (rows.length === 0 && online) {
    return <EmptyState icon={<Bot size={24} strokeWidth={1.5} aria-hidden />} title={t("No AI is working now")} description={t("Ask from a note. What the AI is doing and what it finished today show here.")} ctaLabel={onAsk && t("Ask from a note")} onCta={onAsk} />;
  }

  const conversation = (row: AgentWork) => {
    if (row.kind === "panel_chat") openNoteAi(row.node_id); else if (row.block_id) revealBlockInNote(row.node_id, row.block_id); // a mention's conversation is under it
    onOpenNode(row.node_id);
  };
  const stop = async (id: string) => {
    setStopping(id);
    try {
      await onlineOperation(`agent-cancel:${id}`, translate("Stopping needs a connection."), (submit) => submit(`/api/agent-sessions/${id}/cancel`));
    } catch { /* told already; it keeps running */ }
    await load();
    setStopping(null);
  };
  /** What a row says under its title. `working`: the AI has it now. */
  const state = (row: AgentWork): { text?: string; working?: boolean } => {
    if (row.status === "failed") return { text: chatFailureText(row.fail_code) };
    if (!isOpenSession(row.status)) return {};
    if (row.status !== "running") return { text: waitingLine(row, now).text };
    return { text: row.step ? stepLine(row.step) : waitingLine(row, now).text, working: true };
  };
  const open = rows.filter((row) => isOpenSession(row.status));
  const done = rows.filter((row) => !isOpenSession(row.status));

  const line = (row: AgentWork) => {
    const running = isOpenSession(row.status);
    const details = [row.agent_name, running ? relTime(row.created_at, now) : row.finished_at && timeLabel(row.finished_at)].filter(Boolean).join(" · ");
    const pending = row.pending;
    const { text, working } = state(row);
    return (
      <li key={row.session_id} className="ai-work-row">
        <Pressable className="ai-work-main" onClick={() => conversation(row)}>
          <span className="ai-work-title phone-list-text">{displayTitle(row.title)}</span>
          {text && <span className="ai-work-state phone-small-label" data-state={working ? "working" : row.status}>{working && <Sparkles size={16} strokeWidth={1.5} aria-hidden="true" />}{text}</span>}
          <span className="ai-work-details phone-small-label">{details}</span>
        </Pressable>
        {running && (
          <Button size="sm" variant="ghost" className="ai-work-stop phone-control-text" disabled={!online || stopping === row.session_id} onClick={() => { void stop(row.session_id); }}>{t("Cancel")}</Button>
        )}
        {pending && (
          <Button size="sm" variant="ghost" className="ai-work-pending phone-control-text" onClick={() => onOpenNode(pending.node_id)}>{t("{n} changes wait for you", { n: pending.count })}</Button>
        )}
      </li>
    );
  };
  const section = (title: string, list: AgentWork[]) => list.length > 0 && (
    <section aria-label={title}>
      <h3 className="ai-page-heading phone-section-heading">{title}</h3>
      <ul className="ai-work-list">{list.map(line)}</ul>
    </section>
  );
  return (
    <>
      {!online && <p className="ai-page-quiet" role="status">{t("Offline. This may be out of date.")}</p>}
      {section(t("Answering now"), open)}
      {section(t("Done today"), done)}
    </>
  );
}
