import { useState } from "react";
import { Plus } from "lucide-react";

import { useAiEnabled } from "../../hooks/useModuleFilter";
import { useT } from "../../lib/i18n";
import { useIsOwner } from "../../lib/capabilities";
import { useSpaces } from "../../lib/spaces";
import type { SettingContext } from "../../lib/settingsTypes";
import { Button, Modal } from "../../components/ui";
import AiCard from "./AiCard";
import AiEditor from "./AiEditor";
import ChangeConnectionFlow from "./ChangeConnectionFlow";
import ConnectionCodeSteps from "./ConnectionCodeSteps";
import { KeyCard } from "./KeyCard";
import ThisComputerAnswering from "./ThisComputerAnswering";
import FirstUse from "./FirstUse";
import NewAiFlow from "./NewAiFlow";
import { deleteKey } from "./actions";
import { abilitiesOf, connectionOf, roleState, sortedRoles } from "./model";
import { useAiPage } from "./useAiPage";
import "./ai.css";
import "./strings";

type Dialog = { kind: "ai" } | { kind: "change"; id: string } | { kind: "edit"; id: string };

// Settings › AI (owner only; docs/agents/decisions-ai-collaboration.md「設定 › AI」). One card per AI, whatever it runs
// on; API keys, which several AIs may share, are listed after them when there are any. One AI or many, the page is
// the same. Nothing here opens a space's 「AI 可以讀」 switch.
export default function AiSettings({ ctx }: { ctx: SettingContext }) {
  const t = useT();
  const isOwner = useIsOwner();
  const aiOn = useAiEnabled();
  const { data, failed, reload } = useAiPage(ctx.online && isOwner);
  const { spaces } = useSpaces(ctx.online);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [fresh, setFresh] = useState<{ aiName: string; plaintext: string } | null>(null);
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

  const editing = dialog?.kind === "edit" || dialog?.kind === "change" ? roles.find((r) => r.actor_id === dialog.id) : undefined;
  const editingConnection = editing ? connectionOf(editing, data) : null;

  return (
    <div className="ai-settings">
      {fresh && (
        <ConnectionCodeSteps fresh={{ aiName: fresh.aiName, plaintext: fresh.plaintext }} onDone={() => setFresh(null)} />
      )}

      {empty ? <FirstUse data={data} online={ctx.online} aiOn={aiOn} onDone={() => void reload()} onFresh={setFresh} /> : (
        <>
          {roles.length === 0 ? <p className="setting-note">{t("No AI yet.")}</p> : (
            <ul className="ai-list">
              {roles.map((role) => (
                <AiCard key={role.actor_id} role={role} data={data} aiOn={aiOn} online={ctx.online} onFresh={setFresh} onChanged={() => void reload()}
                  onEdit={() => setDialog({ kind: "edit", id: role.actor_id })} onChangeConnection={() => setDialog({ kind: "change", id: role.actor_id })} />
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
            onAddToSpace={(id) => setDialog({ kind: "edit", id })} />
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
      {dialog?.kind === "change" && editing && (
        <Modal label={t("Change connection of {name}", { name: editing.name })} className="confirm-dialog-backdrop" onClose={close}>
          <div className="confirm-dialog ui-surface--modal ai-dialog">
            <h2 className="confirm-dialog-title">{t("Change connection of {name}", { name: editing.name })}</h2>
            <ChangeConnectionFlow role={editing} data={data} online={ctx.online} aiOn={aiOn} onDone={() => void reload()} onFresh={setFresh} onCancel={close} />
          </div>
        </Modal>
      )}
      {dialog?.kind === "edit" && editing && editingConnection && (
        <Modal label={t("Edit {name}", { name: editing.name })} className="confirm-dialog-backdrop" onClose={close}>
          <div className="confirm-dialog ui-surface--modal ai-dialog ai-dialog--wide">
            <h2 className="confirm-dialog-title">{t("Edit {name}", { name: editing.name })}</h2>
            <AiEditor role={editing} state={roleState(editing, editingConnection)} abilities={abilitiesOf(editing, data)} hasCode={data.codes.some((c) => c.actorId === editing.actor_id)} spaces={sharedSpaces} online={ctx.online}
              onChangeConnection={() => setDialog({ kind: "change", id: editing.actor_id })} onChanged={reload} onClose={close} />
            <div className="ai-flow-actions"><Button variant="primary" className="ai-touch" onClick={close}>{t("Done")}</Button></div>
          </div>
        </Modal>
      )}
    </div>
  );
}
