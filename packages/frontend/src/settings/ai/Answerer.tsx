import { useId, useState } from "react";

import { addToast } from "../../lib/appStore";
import { aiRoleWriter, writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { Button, TextField } from "../../components/ui";
import type { AiRoleInfo } from "./aiRoleInfo";
import { AI_NAME_MAX } from "./model";
import "./strings";

/** Who answers for this AI, in one line (owner decision 2026-12-10: this line only; no per-answer badge, no first-use
 *  dialog). Managed: the answerer program launched the AI tool itself and it can only use Onden's tools (which computer,
 *  which tool). External: an AI Onden cannot launch or watch, whose other abilities Onden does not control, and which is
 *  sent the questions and the notes they involve. The answerer says which on every poll (services/aiRoles.ts
 *  AnswererReport): INFORMATIONAL, NOT A SECURITY CONTROL — whoever holds the connection code can say anything. Nothing
 *  until an answerer has said. */
export function AnswererLine({ role }: { role: AiRoleInfo }) {
  const t = useT();
  const answerer = role.answerer;
  if (!answerer) return null;
  if (answerer.mode === "external") {
    return <p className="ai-card-line" data-answerer="external">{t("External AI: Onden can't control what else it can do, and questions and the notes they involve are sent to {name}", { name: answerer.service_name || t("that service") })}</p>;
  }
  const where = answerer.host && answerer.tool ? t("{host}, {tool}", { host: answerer.host, tool: answerer.tool }) : answerer.host || answerer.tool;
  return <p className="ai-card-line" data-answerer="managed">{where ? t("Watched: it can only use Onden's tools ({where})", { where }) : t("Watched: it can only use Onden's tools")}</p>;
}

/** The owner's own name for the outside AI service, shown in AnswererLine instead of the one it reports. Empty = the reported one. */
export function ServiceNameForm({ role, online, onChanged }: { role: AiRoleInfo; online: boolean; onChanged: () => void | Promise<void> }) {
  const t = useT();
  const id = useId();
  const saved = role.external_service_name ?? "";
  const [name, setName] = useState(saved);
  const [busy, setBusy] = useState(false);
  const changed = name.trim() !== saved;
  async function save() {
    if (busy || !changed) return;
    setBusy(true);
    try {
      await aiRoleWriter.setExternalServiceName(role.actor_id, name.trim() || null);
      addToast(t("Saved."), "success");
      await onChanged();
    } catch (error) { writeErrors.report(error, addToast); }
    finally { setBusy(false); }
  }
  return (
    <form className="member-key-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label htmlFor={id}>{t("Name of the outside AI service")}</label>
      <TextField id={id} value={name} maxLength={AI_NAME_MAX} onChange={(e) => setName(e.target.value)} />
      <p className="member-hint">{t("Shown in the line about who answers. Leave it empty to use the name it reports.")}</p>
      <Button type="submit" variant="secondary" size="sm" className="ai-touch" disabled={!online || busy || !changed}>{t("Save service name")}</Button>
    </form>
  );
}
