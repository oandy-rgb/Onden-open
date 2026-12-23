// Settings › Your data › My devices, on the server's page (the owner's phone or any signed-in browser): the computers the owner added, where each stands as this
// server last saw it, a new name, and removing one (backend services/peerAdmission.ts listMyDevices, renameMyDevice, removeMyDevice;
// docs/architecture/proposals/own-node-transport-2026-11-22.md §3.5, §5.2). Shown only where the server answers the list (the feature switched on), to the owner.
// When a computer holds the jobs with outside effects, 「改回這台伺服器跑」 takes them back here (services/dutyNode.ts takeDutyBack).
// Removing waits for the server's answer before the row goes; a refusal keeps the row and says why in plain words (lib/serverErrors.ts through ApiError.message).
// On one of the owner's devices the same list is the server's, asked through this device, and removing one there asks for the owner's password of the server.

import { useEffect, useState } from "react";
import { Ellipsis, Globe, Laptop, Plus, Server } from "lucide-react";
import { ApiError } from "../lib/api";
import { loadPeerWaysBack, peerPairing, type Duty, type MyDevice } from "../lib/data";
import { DEVICE_NAME_MAX } from "@onden/markdown/contract";
import { useT } from "../lib/i18n";
import { hostCan } from "../lib/hostCapabilities";
import { deviceSentence } from "../lib/peerStatus";
import { confirmDialog } from "../components/ConfirmDialog";
import EmptyState from "../components/EmptyState";
import { Button, FieldError, Modal, Pressable, TextField } from "../components/ui";
import { DataRow } from "./DataRow";
import "./JoinDevicesSetting.css";

export function MyDevicesSetting() {
  return <DeviceList inline={false} />;
}

export function MemberDevices() {
  return <DeviceList inline />;
}

function DeviceList({ inline }: { inline: boolean }) {
  const tr = useT();
  const [selected, select] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [devices, setDevices] = useState<MyDevice[] | null>(null);
  const [duty, setDuty] = useState<Duty | null>(null);
  const [renaming, setRenaming] = useState<MyDevice | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // one of the owner's devices (lib/hostCapabilities.ts "deviceSync"): the list is the server's, asked through this device; removing one there needs the
  // owner's password of the server (local-node-account-mode §10, question 2). Renaming and the jobs stay on the server's page.
  const onDevice = hostCan("deviceSync");
  const [removing, setRemoving] = useState<MyDevice | null>(null);
  const [password, setPassword] = useState("");
  const kindLabel = (kind: MyDevice["kind"]) => (kind === "desktop" ? tr("Desktop app") : kind === "browser" ? tr("Browser version") : tr("Server"));
  const plain = (error: unknown) => (error instanceof ApiError ? error.message : tr("Your server could not be reached. Try again."));

  useEffect(() => {
    let live = true;
    (onDevice ? peerPairing.hubDevices() : peerPairing.listDevices())
      .then((list) => { if (live) setDevices(list); }, (error: unknown) => { if (live) { setDevices([]); setProblem(plain(error)); } });
    if (!onDevice) loadPeerWaysBack().then((ways) => ways.duty()).then((d) => { if (live) setDuty(d); }, () => undefined);
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once when the row opens; `plain` only words an error
  }, []);

  if (devices === null) return null;

  const rename = async () => {
    if (!renaming) return;
    setBusy(true);
    setProblem(null);
    try {
      const done = await peerPairing.renameDevice(renaming.id, name);
      setDevices((list) => list?.map((d) => (d.id === renaming.id ? { ...d, name: done.name } : d)) ?? null);
      setRenaming(null);
    } catch (error) {
      setProblem(plain(error));
    } finally { setBusy(false); }
  };

  // waits for the server's answer: the line changes only once the server took the jobs back, a refusal stays on screen
  const takeDutyBack = async () => {
    if (duty?.node !== "server" || !duty.deviceId) return;
    const holder = duty.deviceId;
    setBusy(true);
    setProblem(null);
    try {
      setDuty(await (await loadPeerWaysBack()).takeDutyBack(holder));
    } catch (error) {
      setProblem(plain(error));
    } finally { setBusy(false); }
  };

  const remove = async (device: MyDevice) => {
    const sure = await confirmDialog(
      `${tr("“{name}” stops syncing with your server, and nothing it sends is taken any more. What is on it stays there. To sync it again later, it joins again from the start.", { name: device.name })}${onDevice ? ` ${tr("If it is this device, this device stops syncing too, and what is not sent from it yet stays only here.")}` : ""}`,
      { title: tr("Remove this device?"), confirmLabel: tr("Remove"), danger: true },
    );
    if (!sure) return;
    setProblem(null);
    if (onDevice) { setPassword(""); setRemoving(device); return; }
    try {
      await peerPairing.removeDevice(device.id);
      setDevices((list) => list?.filter((d) => d.id !== device.id) ?? null);
    } catch (error) {
      setProblem(plain(error));
    }
  };

  // waits for the server's answer; a wrong password keeps the dialog open and says so, and the password is never kept
  const removeOnServer = async () => {
    if (!removing) return;
    setBusy(true);
    setProblem(null);
    try {
      await peerPairing.removeHubDevice(removing.id, password);
      setDevices((list) => list?.filter((d) => d.id !== removing.id) ?? null);
      setRemoving(null);
    } catch (error) {
      setProblem(plain(error));
    } finally { setPassword(""); setBusy(false); }
  };

  const note = onDevice ? tr("Removing a device here asks for your password of your server.") : tr("To add a computer, open “Join your devices” on it and scan the code it shows with this phone. This phone is not a full copy: it follows the server.");
  const content = (
    <>
      <ul className="my-devices" aria-label={tr("My devices")}>
        {!problem && devices.length === 0 && <EmptyState size="inline" as="li" title={tr("No computer is added yet.")} />}
        {devices.map((device) => {
          const Icon = device.kind === "desktop" ? Laptop : device.kind === "browser" ? Globe : Server;
          const open = selected === device.id;
          return (
          <li key={device.id} className="my-devices-item">
            {inline ? <Pressable className="sm-device-main" aria-expanded={open} onClick={() => select(open ? null : device.id)}>
              <Icon size={16} aria-hidden="true" />
              <span className="sm-row-text"><span className="sm-row-name">{device.name}</span>
                <span className="sm-row-sub">{deviceSentence(device)}</span></span>
              <Ellipsis size={16} aria-hidden="true" />
            </Pressable> : <div className="my-devices-text">
              <p className="my-devices-name">{device.name}<span className="my-devices-kind">{kindLabel(device.kind)}</span></p>
              <p className="my-devices-status">{deviceSentence(device)}</p>
            </div>}
            {(!inline || open) && <>
            {inline && <p className="member-hint">{kindLabel(device.kind)} · {tr("Sync status is for the whole device. Progress by space is unavailable.")} {onDevice && note}</p>}
            <div className="my-devices-actions">
              {!onDevice && <Button type="button" variant="secondary" onClick={() => { setRenaming(device); setName(device.name); setProblem(null); }}>{tr("Rename")}</Button>}
              <Button type="button" variant="secondary" onClick={() => void remove(device)}>{tr("Remove this device…")}</Button>
            </div>
            </>}
          </li>
          );
        })}
      </ul>
      {inline && !onDevice && <>
        <Pressable className="sm-add-device" aria-expanded={help} onClick={() => setHelp(!help)}><Plus size={16} />{tr("Add a device")}</Pressable>
        {help && <p className="member-hint">{note}</p>}
      </>}
      {duty?.node === "server" && duty.where === "device" && (
        <div className="my-devices-item">
          <p className="my-devices-status">{tr("Repeating tasks, reminders and calendar updates run on “{name}” now, not on this server. If that computer was cleared and added again, or is gone, run them here again. If it is still in use, press “Run them on the server again” on it instead: otherwise it takes them back at its next sync.", { name: duty.deviceName ?? tr("Untitled") })}</p>
          <div className="my-devices-actions">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void takeDutyBack()}>{tr("Run them on this server again")}</Button>
          </div>
        </div>
      )}
      {problem && !renaming && !removing && <FieldError>{problem}</FieldError>}
      {removing && (
        <Modal label={tr("Remove this device?")} busy={busy} onClose={() => { setRemoving(null); setPassword(""); }}>
          <div className="join-devices ui-surface--modal">
            <h3 className="join-devices-title">{tr("Remove this device?")}</h3>
            <p>{tr("Type your password of your server to remove “{name}” there.", { name: removing.name })}</p>
            <label className="join-devices-field">
              <span>{tr("Password")}</span>
              <TextField type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
            {problem && <FieldError>{problem}</FieldError>}
            <div className="join-devices-actions">
              <Button type="button" variant="danger" onClick={() => void removeOnServer()} disabled={busy || password.length === 0}>{tr("Remove")}</Button>
              <Button type="button" variant="secondary" onClick={() => { setRemoving(null); setPassword(""); }} disabled={busy}>{tr("Cancel")}</Button>
            </div>
          </div>
        </Modal>
      )}
      {renaming && (
        <Modal label={tr("Rename this device")} busy={busy} onClose={() => setRenaming(null)}>
          <div className="join-devices ui-surface--modal">
            <h3 className="join-devices-title">{tr("Rename this device")}</h3>
            <label className="join-devices-field">
              <span>{tr("Name")}</span>
              <TextField value={name} maxLength={DEVICE_NAME_MAX} onChange={(event) => setName(event.target.value)} />
            </label>
            {problem && <FieldError>{problem}</FieldError>}
            <div className="join-devices-actions">
              <Button type="button" onClick={() => void rename()} disabled={busy || name.trim().length === 0}>{tr("Save")}</Button>
              <Button type="button" variant="secondary" onClick={() => setRenaming(null)} disabled={busy}>{tr("Cancel")}</Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
  if (inline) return content;
  return <DataRow title={tr("My devices")} note={note}
    hint={onDevice ? tr("Your server holds all your notes. These are the devices that sync with it, as your server lists them.") : tr("This server holds all your notes. The computers you added sync with it.")}>
    {content}
  </DataRow>;
}
