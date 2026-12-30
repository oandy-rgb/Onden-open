import { useState } from "react";
import { ChevronLeft, Plus } from "lucide-react";

import { useDismiss } from "../../hooks/useEscapeKey";
import { useAiEnabled } from "../../hooks/useModuleFilter";
import { useT } from "../../lib/i18n";
import { useIsOwner } from "../../lib/capabilities";
import { useSpaces } from "../../lib/spaces";
import type { SettingContext } from "../../lib/settingsTypes";
import { Button, Modal } from "../../components/ui";
import AiConnection from "./AiConnection";
import AiEditor from "./AiEditor";
import AiName from "./AiName";
import AiRow from "./AiRow";
import ChangeConnectionFlow from "./ChangeConnectionFlow";
import ConnectionCodeSteps from "./ConnectionCodeSteps";
import { KeyCard } from "./KeyCard";
import ThisComputerAnswering from "./ThisComputerAnswering";
import FirstUse from "./FirstUse";
import NewAiFlow from "./NewAiFlow";
import { deleteKey } from "./actions";
import { sortedRoles } from "./model";
import type { StepTargets } from "./Situation";
import { useAiPage } from "./useAiPage";
import "./ai.css";
import "./strings";

type Dialog = { kind: "ai" } | { kind: "change"; id: string };
/** Which AI's page is open, and where in it: the page, its name, or its connection. */
type View = { id: string; page: "ai"; spacesAsked: number } | { id: string; page: "name" } | { id: string; page: "connection"; answering: boolean };

// Settings › AI (owner only; docs/agents/decisions-ai-collaboration.md「設定 › AI」). One row per AI, which opens its
// page; its name and its connection are one step further in. API keys, which several AIs may share, are listed after them when there are any. One AI or many, the page is
// the same. Nothing here opens a space's 「AI 可以讀」 switch.
export default function AiSettings({ ctx }: { ctx: SettingContext }) {
  const t = useT();
  const isOwner = useIsOwner();
  const aiOn = useAiEnabled();
  const { data, failed, reload } = useAiPage(ctx.online && isOwner);
  const { spaces } = useSpaces(ctx.online);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [fresh, setFresh] = useState<{ aiName: string; plaintext: string } | null>(null);
  const up = () => setView((now) => now && now.page !== "ai" ? { id: now.id, page: "ai", spacesAsked: 0 } : null);
  // Back and Esc step out of an AI's pages before they reach the dialog the settings are in. One registration per
  // level: a close request is answered once, so a single one held across "connection → AI page" would be spent
  // and the second Back would fall through to the settings dialog instead of the AI list.
  useDismiss(() => { setView(null); }, view !== null);
  useDismiss(up, view !== null && view.page !== "ai");
  const sharedSpaces = spaces.filter((s) => s.kind === "shared");

  if (!isOwner) return <p className="setting-note">{t("Only the owner can set up AI.")}</p>;
  if (!ctx.online) return <p className="setting-note">{t("Connect to manage AI.")}</p>;
  if (!data) {
    return failed
      ? <div><p className="setting-note" role="alert">{t("Could not load the AI settings.")}</p><Button variant="secondary" size="sm" className="ai-touch" onClick={() => void reload()}>{t("Try again")}</Button></div>
      : <p className="setting-note">{t("Loading…")}</p>;
  }

  const reloadIfDone = async (write: Promise<boolean>) => { if (await write) await reload(); };
  const close = () => setDialog(null);
  const roles = sortedRoles(data.roles);
  const empty = roles.length === 0 && data.keys.length === 0;

  const changing = dialog?.kind === "change" ? roles.find((r) => r.actor_id === dialog.id) : undefined;
  const shown = view ? roles.find((r) => r.actor_id === view.id) : undefined;
  const targetsOf = (id: string): StepTargets => ({
    onChangeConnection: () => setDialog({ kind: "change", id }),
    onSpaces: () => setView((now) => ({ id, page: "ai", spacesAsked: now?.page === "ai" ? now.spacesAsked + 1 : 1 })),
    onConnection: (answering) => setView({ id, page: "connection", answering }),
    onFresh: setFresh,
    onChanged: reload,
  });

  return (
    <div className="ai-settings">
      {fresh && (
        <ConnectionCodeSteps fresh={{ aiName: fresh.aiName, plaintext: fresh.plaintext }} onDone={() => setFresh(null)} />
      )}

      {view && shown ? (
        <>
          <Button variant="ghost" size="sm" className="ai-touch ai-back" onClick={up}
            aria-label={t("Back to {title}", { title: view.page === "ai" ? "AI" : shown.name })}>
            <ChevronLeft size={16} aria-hidden="true" /> {view.page === "ai" ? "AI" : shown.name}
          </Button>
          {view.page === "ai" ? (
            <AiEditor key={view.id} role={shown} data={data} spaces={sharedSpaces} aiOn={aiOn} online={ctx.online} targets={targetsOf(view.id)}
              spacesAsked={view.spacesAsked} onName={() => setView({ id: view.id, page: "name" })} onRemoved={() => setView(null)} />
          ) : view.page === "name" ? (
            <AiName key={view.id} role={shown} online={ctx.online} onChanged={reload} />
          ) : (
            <AiConnection key={view.id} role={shown} data={data} online={ctx.online} answering={view.answering} targets={targetsOf(view.id)} />
          )}
        </>
      ) : empty ? <FirstUse data={data} online={ctx.online} aiOn={aiOn} onDone={() => void reload()} onFresh={setFresh} /> : (
        <>
          {roles.length === 0 ? <p className="setting-note">{t("No AI yet.")}</p> : (
            <ul className="ai-list">
              {roles.map((role) => (
                <AiRow key={role.actor_id} role={role} data={data} aiOn={aiOn} online={ctx.online} targets={targetsOf(role.actor_id)}
                  onOpen={() => setView({ id: role.actor_id, page: "ai", spacesAsked: 0 })} />
              ))}
            </ul>
          )}
          {data.keys.length > 0 && (
            <section className="ai-area" aria-label={t("API keys")}>
              <h3 className="settings-section-title phone-small-label">{t("API keys")}</h3>
              <ul className="ai-list">
                {data.keys.map((k) => <KeyCard key={k.id} keyConnection={k} data={data} online={ctx.online} onDelete={() => void reloadIfDone(deleteKey(k))} />)}
              </ul>
            </section>
          )}
          <div className="ai-add"><Button variant="secondary" className="ai-touch" onClick={() => setDialog({ kind: "ai" })}><Plus size={16} aria-hidden="true" /> {t("Add an AI")}</Button></div>
          <ThisComputerAnswering data={data} aiOn={aiOn} online={ctx.online} onChanged={() => void reload()}
            onAddToSpace={(id) => targetsOf(id).onSpaces()} />
        </>
      )}

      {dialog?.kind === "ai" && (
        <Modal label={t("Add an AI")} className="confirm-dialog-backdrop" onClose={close}>
          <div className="confirm-dialog ui-surface--modal ai-dialog">
            <h2 className="confirm-dialog-title">{t("Add an AI")}</h2>
            <NewAiFlow data={data} online={ctx.online} aiOn={aiOn} onDone={() => void reload()} onFresh={setFresh} onCancel={close} />
          </div>
        </Modal>
      )}
      {dialog?.kind === "change" && changing && (
        <Modal label={t("Change connection of {name}", { name: changing.name })} className="confirm-dialog-backdrop" onClose={close}>
          <div className="confirm-dialog ui-surface--modal ai-dialog">
            <h2 className="confirm-dialog-title">{t("Change connection of {name}", { name: changing.name })}</h2>
            <ChangeConnectionFlow role={changing} data={data} online={ctx.online} aiOn={aiOn} onDone={() => void reload()} onFresh={setFresh} onCancel={close} />
          </div>
        </Modal>
      )}
    </div>
  );
}
