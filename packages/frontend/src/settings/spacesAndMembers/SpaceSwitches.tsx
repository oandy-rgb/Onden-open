import { useState } from "react";

import { useT } from "../../lib/i18n";
import { addToast } from "../../lib/appStore";
import { writeErrors } from "../../lib/data";
import { isUnnamedPersonal, refreshSpaces, spaceLabel, type Space } from "../../lib/spaces";
import { spaceApi } from "../../lib/spaceApi";
import type { SpaceCapability } from "@onden/contract";
import { useIsOwner } from "../../lib/capabilities";
import { Button, Switch, TextField } from "../../components/ui";
import SpaceDeleteDialog from "../SpaceDeleteDialog";
import { SPACE_NAME_MAX } from "@onden/markdown";

// 「X 裡的筆記」: what notes in a space may do (publish, backup…) as
// switches, then rename and delete (a space of one's own can only be renamed). Who is in a space is not set here; that is
// the member list's permission menus, so there is one place for it.
// The website is the workspace owner's (owner 2026-11-14): a member's personal
// space has no 「發布到網站」 switch (the server refuses it too).

const CAPABILITIES: Array<{ key: SpaceCapability; label: string }> = [
  { key: "publish", label: "Publish to the website" },
  { key: "backup", label: "Include in backups" },
  { key: "shared_seen", label: "Shared “seen” in the RSS reader" },
  { key: "members_can_move_out", label: "Members who can edit may move notes out" },
];

/** The switches for what notes in `space` may do, rename and delete under them. */
export default function SpaceSwitches({ space, onChanged }: { space: Space; onChanged: () => void }) {
  const t = useT();
  const isOwner = useIsOwner();
  const [renaming, setRenaming] = useState(false);
  const [rename, setRename] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    try { await action(); await refreshSpaces(); onChanged(); return true; }
    catch (error) { writeErrors.report(error, addToast); return false; }
    finally { setBusy(false); }
  }

  const shared = space.kind === "shared";
  const offered = CAPABILITIES.filter((c) => (shared || (c.key !== "shared_seen" && c.key !== "members_can_move_out"))
    && (c.key !== "publish" || shared || isOwner));
  const renderSwitch = (c: (typeof CAPABILITIES)[number]) => (
    <label key={c.key} className="sm-switch">
      <Switch on={space.capabilities[c.key] === true} label={t(c.label)} disabled={busy}
        onChange={(on) => void run(() => spaceApi.update(space.id, { capabilities: { [c.key]: on } }))} />
      <span className="sm-switch-text"><strong>{t(c.label)}</strong></span>
    </label>
  );
  // Everybody's space keeps its name; a space of one's own is named but never deleted.
  const canRename = !space.is_default;
  const canDelete = shared && !space.is_default;
  // An unnamed space of one's own has no name to edit: the field starts empty, showing what it is called now.
  const currentName = isUnnamedPersonal(space) ? "" : space.name;
  return (
    <section className="sm-switches" aria-label={t("Notes in {space}", { space: spaceLabel(space) })}>
      <h4>{t("Notes in {space}", { space: spaceLabel(space) })}</h4>
      {offered.map(renderSwitch)}
      <div className="sm-switches-actions">
        {canRename && !renaming && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setRename(currentName); setRenaming(true); }}>{t("Rename")}</Button>
        )}
        {canDelete && (
          <Button variant="ghost" size="sm" className="settings-text-danger" disabled={busy} onClick={() => setDeleting(true)}>{t("Delete space…")}</Button>
        )}
      </div>
      {renaming && canRename && (
        <form className="spaces-create" onSubmit={(e) => { e.preventDefault(); void run(() => spaceApi.update(space.id, { name: rename.trim() })).then((ok) => { if (ok) setRenaming(false); }); }}>
          <TextField value={rename} onChange={(e) => setRename(e.target.value)} aria-label={t("Space name")} placeholder={spaceLabel(space)} maxLength={SPACE_NAME_MAX} disabled={busy} autoFocus />
          <Button type="submit" variant="primary" size="sm" disabled={busy || !rename.trim() || rename.trim() === currentName}>{t("Rename")}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRenaming(false)}>{t("Cancel")}</Button>
        </form>
      )}
      {deleting && <SpaceDeleteDialog space={space} onClose={() => setDeleting(false)} />}
    </section>
  );
}
