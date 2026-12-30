import { useId, useState } from "react";

import { addToast } from "../../lib/appStore";
import { aiRoleWriter, writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { Button, TextField } from "../../components/ui";
import type { AiRoleInfo } from "./aiRoleInfo";
import { AI_NAME_MAX } from "./model";
import "./strings";

/** What an AI is called, and its own @name: the only place the @name is shown. */
export default function AiName({ role, online, onChanged }: {
  role: AiRoleInfo; online: boolean; onChanged: () => void | Promise<void>;
}) {
  const t = useT();
  const ids = { name: useId(), handle: useId() };
  const [name, setName] = useState(role.name);
  const [handle, setHandle] = useState(role.handle);
  const [busy, setBusy] = useState(false);
  const handleChanged = handle.trim().toLowerCase() !== role.handle;
  const nameChanged = name.trim() !== role.name;
  const ready = online && !busy && !!name.trim() && !!handle.trim() && (nameChanged || handleChanged);

  async function save() {
    if (!ready) return;
    setBusy(true);
    try {
      if (nameChanged) await aiRoleWriter.rename(role.actor_id, name.trim());
      if (handleChanged) await aiRoleWriter.setMentionName(role.actor_id, handle.trim().toLowerCase());
      addToast(t("Saved."), "success");
    } catch (error) { writeErrors.report(error, addToast); }
    finally {
      // Whatever was saved shows, even when a later step (the @name) was refused.
      setBusy(false);
      await onChanged();
    }
  }

  return (
    <form className="ai-block member-key-form" aria-label={t("Name of {name}", { name: role.name })} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label htmlFor={ids.name}>{t("Name")}</label>
      <TextField id={ids.name} value={name} maxLength={AI_NAME_MAX} onChange={(e) => setName(e.target.value)} />
      <label htmlFor={ids.handle}>{t("Its own @name (for when you have several AIs)")}</label>
      <TextField id={ids.handle} value={handle} maxLength={32} onChange={(e) => setHandle(e.target.value)} />
      <Button type="submit" variant="secondary" className="ai-touch" disabled={!ready}>{t("Save name")}</Button>
    </form>
  );
}
