import { useCallback, useState } from "react";
import { useIsOwner } from "../lib/capabilities";
import { useT } from "../lib/i18n";
import { useModuleImport } from "../lib/moduleLibrary";
import { useModuleStatus } from "../hooks/useModuleFilter";
import { MODULES, type LeftPublic } from "../modules";
import { shownStatus, waitingFor, waitingText } from "../lib/libraryLayout";
import OwnerLock from "./OwnerLock";
import { Button, Pressable, Switch } from "./ui";
import { useModuleImportConfirm } from "./ModuleImportConfirm";

// The feature on/off switch, shared by the feature list (ModuleLibrary) and a
// feature's own page (ModuleSettingsPage), so both turn a feature on and off
// the same way: only the owner decides, only online (the server takes the
// decision); turning on a feature that waits for the owner's one-time yes asks
// first; turning one off asks what it keeps. A feature that needs another one
// says so only when someone tries to turn it on.

export function useFeatureSwitch(online: boolean, onChanged?: () => void | Promise<void>) {
  const status = useModuleStatus();
  const isOwner = useIsOwner();
  const confirmer = useModuleImportConfirm();
  const { busy, setImported } = useModuleImport(online, onChanged);
  /** The feature whose "turn off?" is open, and what it would leave public. */
  const [confirmRemove, setConfirmRemove] = useState<{ id: string; left: LeftPublic | null } | null>(null);
  const [takingDown, setTakingDown] = useState(false);
  const [toldWaiting, setToldWaiting] = useState<string | null>(null);

  async function setOn(id: string, on: boolean) {
    if (await setImported(id, on)) setConfirmRemove(null);
  }
  async function takeDownAndTurnOff(id: string, left: LeftPublic) {
    setTakingDown(true);
    // A refusal is already reported by the writer; the question stays and the feature stays on.
    const down = await left.takeDown().then(() => true, () => false);
    setTakingDown(false);
    if (down) await setOn(id, false);
  }
  async function flip(id: string, on: boolean) {
    const mod = MODULES.find((m) => m.id === id);
    if (!on) {
      // The ordinary question when the module leaves nothing public (or its code could not be loaded: offline).
      setConfirmRemove({ id, left: mod?.leftPublic ? await mod.leftPublic().catch(() => null) : null });
      return;
    }
    if (mod && waitingFor(mod, status)) { setToldWaiting(id); return; }
    if (status(id) === "ask") await confirmer.confirm(id, { run: () => setImported(id, true) });
    else await setOn(id, true);
  }
  return { online, status, isOwner, busy, takingDown, confirmRemove, setConfirmRemove, toldWaiting, setOn, takeDownAndTurnOff, flip, element: confirmer.element };
}
export type FeatureSwitchState = ReturnType<typeof useFeatureSwitch>;

/** The switch; anyone but the owner sees it disabled, with a lock. */
export function FeatureSwitch({ id, name, state }: { id: string; name: string; state: FeatureSwitchState }) {
  // A feature that needs another (skills need AI) stays off; pressing its switch says which (FeatureSwitchNotes).
  const mod = MODULES.find((m) => m.id === id);
  const shown = mod ? shownStatus(mod, state.status) : state.status(id);
  return (
    <>
      {!state.isOwner && <OwnerLock />}
      <Switch on={shown === "on"} label={name} disabled={!state.isOwner || !state.online || state.busy !== null}
        onChange={(next) => void state.flip(id, next)} />
    </>
  );
}

/** Under a feature's switch, after it was pressed: what it waits for, or, turning it off, what stays and the button that does it. */
export function FeatureSwitchNotes({ id, name, state }: { id: string; name: string; state: FeatureSwitchState }) {
  const t = useT();
  const mod = MODULES.find((m) => m.id === id);
  // The last row of the list can sit at the bottom of a phone screen: the question must not open out of sight.
  const intoView = useCallback((el: HTMLDivElement | null) => { el?.scrollIntoView?.({ block: "nearest" }); }, []);
  const waiting = state.toldWaiting === id && mod ? waitingFor(mod, state.status) : null;
  if (waiting) return <p className="module-card-hint" role="status">{waitingText(waiting, t)}</p>;
  if (!state.isOwner || state.confirmRemove?.id !== id) return null;
  const { left } = state.confirmRemove;
  const blocked = !state.online || state.busy !== null || state.takingDown;
  return (
    <div ref={intoView} className="module-card-confirm" role="group" aria-label={t("Turn off “{name}”", { name })}>
      <span>{left ? t(left.question) : t("Hide “{name}” everywhere? Its data is kept and comes back when you turn it on again.", { name })}</span>
      <div className="module-card-actions">
        <Pressable type="button" className="module-card-remove" disabled={blocked}
          onClick={() => void (left ? state.takeDownAndTurnOff(id, left) : state.setOn(id, false))}>
          {left ? t(left.takeDownLabel) : t("Turn off")}
        </Pressable>
        {left && <Button type="button" disabled={blocked} onClick={() => void state.setOn(id, false)}>{t(left.keepLabel)}</Button>}
        <Button type="button" onClick={() => state.setConfirmRemove(null)}>{t("Cancel")}</Button>
      </div>
    </div>
  );
}
