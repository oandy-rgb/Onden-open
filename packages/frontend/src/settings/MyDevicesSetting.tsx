// Settings › My devices, on any page with a server: the server, the browsers and apps of this person that it is talking to now, and the computers that keep
// their own copy (backend services/myDevices.ts answers the whole list; this file only draws it). The owner renames and removes a computer on the server's
// page (services/peerAdmission.ts renameMyDevice, removeMyDevice; docs/architecture/proposals/own-node-transport-2026-11-22.md §3.5, §5.2).
// When a computer holds the jobs with outside effects, 「改回這台伺服器跑」 takes them back there (services/dutyNode.ts takeDutyBack).
// Removing waits for the server's answer before the row goes; a refusal keeps the row and says why in plain words (lib/peerStatus.ts peerFailureText).
// On a device's own copy the computers are the server's, asked through this device, and removing one there asks for the owner's password of the server.

import { useEffect, useState } from "react";
import { Ellipsis, Globe, Laptop, Plus, Server, Smartphone } from "lucide-react";
import { loadPeerWaysBack, peerPairing, type Duty, type MyDeviceRow, type MyDevices } from "../lib/data";
import { DEVICE_NAME_MAX } from "@onden/markdown/contract";
import { useT } from "../lib/i18n";
import { onAppResume } from "../lib/appResume";
import { ensureWordingFor, serverErrorMessage } from "../lib/serverErrors";
import { deviceSentence, peerFailureText } from "../lib/peerStatus";
import { confirmDialog } from "../components/ConfirmDialog";
import { Button, FieldError, Modal, Pressable, TextField } from "../components/ui";
import { ServerPasswordField } from "./ServerPasswordField";
import { DeviceStoreDialog } from "./DeviceStoreDialog";
import { ownCopyOffered } from "../lib/deviceMode";
import { DataRow } from "./DataRow";
import "./JoinDevicesSetting.css";

const ICONS = { server: Server, phone: Smartphone, computer: Laptop, browser: Globe } as const;
type Computer = NonNullable<MyDeviceRow["joined"]>;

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
  const [list, setList] = useState<MyDevices | null>(null);
  const [duty, setDuty] = useState<Duty | null>(null);
  const [renaming, setRenaming] = useState<Computer | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // on a device's own copy, removing one needs the owner's password of the server (local-node-account-mode §10, question 2); renaming and the jobs stay on
  // the server's page
  const [removing, setRemoving] = useState<Computer | null>(null);
  const [password, setPassword] = useState("");
  const [storing, setStoring] = useState(false);
  const [offered, setOffered] = useState(false);
  const onDevice = list?.page === "copy";
  const kindLabel = (kind: Computer["kind"]) => (kind === "desktop" ? tr("Desktop app") : kind === "browser" ? tr("Browser version") : tr("Server"));
  const plain = (error: unknown) => peerFailureText(error, tr("Your server could not be reached. Try again."));
  const mark = (row: MyDeviceRow) => {
    const words = row.role === "server" ? tr("Server") : row.thisDevice ? tr("This device") : null;
    return words && <span className="my-devices-kind">{words}</span>;
  };
  const changeRow = (id: string, change: (row: MyDeviceRow) => MyDeviceRow | null) => setList((now) => now && {
    ...now, rows: now.rows.flatMap((row) => (row.joined?.id === id ? change(row) ?? [] : [row])),
  });

  useEffect(() => {
    let live = true;
    // read when the list opens, and again on coming back to the app (who is connected changes)
    const read = () => void peerPairing.myDevices().then(async (answer) => {
      await ensureWordingFor(answer.problem);
      if (!live) return;
      setList(answer);
      setProblem(answer.problem ? serverErrorMessage(answer.problem, undefined) : null);
      if (answer.addable) void loadPeerWaysBack().then((ways) => ways.duty()).then((d) => { if (live) setDuty(d); }, () => undefined);
    }, (error: unknown) => { if (live) setProblem(plain(error)); });
    read();
    void ownCopyOffered().then((yes) => { if (live) setOffered(yes); });
    const stop = onAppResume(read);
    return () => { live = false; stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `plain` only words an error
  }, []);

  if (list === null) return problem ? <FieldError>{problem}</FieldError> : null;
  if (list.rows.length === 0) return null;

  const rename = async () => {
    if (!renaming) return;
    setBusy(true);
    setProblem(null);
    try {
      const done = await peerPairing.renameDevice(renaming.id, name);
      changeRow(renaming.id, (row) => ({ ...row, name: done.name, joined: { ...row.joined!, name: done.name } }));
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

  const remove = async (device: Computer) => {
    const sure = await confirmDialog(
      `${tr("“{name}” stops syncing with your server, and nothing it sends is taken any more. What is on it stays there. To sync it again later, it joins again from the start.", { name: device.name })}${onDevice ? ` ${tr("If it is this device, this device stops syncing too, and what is not sent from it yet stays only here.")}` : ""}`,
      { title: tr("Remove this device?"), confirmLabel: tr("Remove"), danger: true },
    );
    if (!sure) return;
    setProblem(null);
    if (onDevice) { setPassword(""); setRemoving(device); return; }
    try {
      await peerPairing.removeDevice(device.id);
      changeRow(device.id, () => null);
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
      changeRow(removing.id, () => null);
      setRemoving(null);
    } catch (error) {
      setProblem(plain(error));
    } finally { setPassword(""); setBusy(false); }
  };

  // 「這台裝置怎麼存筆記」: from the server's page where it serves the browser version. On the own copy the way back is 「改回連著伺服器…」 of
  // the 這台裝置 section (settings/StopKeepingCopy.tsx): one button, not a second one here that opens the same.
  const store = onDevice ? undefined : offered ? list?.ownCopy : undefined;
  const note = onDevice ? tr("Removing a device here asks for your password of your server.") : tr("To add a computer, open “Join your devices” on it and scan the code it shows with this phone. This phone is not a full copy: it follows the server.");
  const storeButton = (row: MyDeviceRow) => row.thisDevice && store && (
    <Button type="button" variant="secondary" onClick={() => setStoring(true)}>{tr("How this device keeps notes…")}</Button>
  );
  const renderRow = (row: MyDeviceRow) => {
          const Icon = ICONS[row.icon];
          const device = row.joined;
          // no name: the server could not tell which browser it is, or this is a desktop app's own row on its copy
          const label = row.name ?? (row.icon === "computer" ? tr("Desktop app") : tr("Browser"));
          if (!device) return (
            <li key={row.key} className="my-devices-item">
              <span className="my-devices-row"><Icon size={16} aria-hidden="true" /><span>{label}{mark(row)}</span></span>
              {row.thisDevice && store && <div className="my-devices-actions">{storeButton(row)}</div>}
            </li>
          );
          const open = selected === row.key;
          return (
          <li key={row.key} className="my-devices-item">
            {inline ? <Pressable className="sm-device-main" aria-expanded={open} onClick={() => select(open ? null : row.key)}>
              <Icon size={16} aria-hidden="true" />
              <span className="sm-row-text"><span className="sm-row-name phone-list-text">{label}{mark(row)}</span>
                <span className="sm-row-sub">{deviceSentence(device)}</span></span>
              <Ellipsis size={16} aria-hidden="true" />
            </Pressable> : <div className="my-devices-row my-devices-row--joined">
              <Icon size={16} aria-hidden="true" />
              <div className="my-devices-text">
                <p className="my-devices-name">{label}<span className="my-devices-kind">{kindLabel(device.kind)}</span>{mark(row)}</p>
                <p className="my-devices-status">{deviceSentence(device)}</p>
              </div>
            </div>}
            {(!inline || open) && <>
            {inline && <p className="member-hint">{kindLabel(device.kind)} · {tr("Sync status is for the whole device. Progress by space is unavailable.")} {onDevice && note}</p>}
            <div className="my-devices-actions">
              {!onDevice && <Button type="button" variant="secondary" onClick={() => { setRenaming(device); setName(device.name); setProblem(null); }}>{tr("Rename")}</Button>}
              <Button type="button" variant="secondary" onClick={() => void remove(device)}>{tr("Remove this device…")}</Button>
              {storeButton(row)}
            </div>
            </>}
          </li>
          );
        };
  // under the server's row, in two groups by how each keeps the notes (a group with nothing in it is not named)
  const groups = [
    { title: null, rows: list.rows.filter((row) => row.role === "server") },
    { title: tr("Keeps its own copy"), rows: list.rows.filter((row) => row.role === "joined") },
    { title: tr("Connected to the server"), rows: list.rows.filter((row) => row.role === "connected") },
  ];
  const content = (
    <>
      <ul className="my-devices" aria-label={tr("My devices")}>
        {groups.flatMap((group) => (group.rows.length === 0 ? [] : [
          ...(group.title ? [<li key={group.title} className="my-devices-group">{group.title}</li>] : []),
          ...group.rows.map(renderRow),
        ]))}
      </ul>
      {inline && list.addable && <>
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
      {storing && store && <DeviceStoreDialog may={store} onClose={() => setStoring(false)} />}
      {removing && (
        <Modal label={tr("Remove this device?")} busy={busy} onClose={() => { setRemoving(null); setPassword(""); }}>
          <div className="join-devices ui-surface--modal">
            <h3 className="join-devices-title">{tr("Remove this device?")}</h3>
            <p>{tr("Type your password of your server to remove “{name}” there.", { name: removing.name })}</p>
            <ServerPasswordField label={tr("Password")} value={password} onValue={setPassword} problem={problem} />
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
  return <DataRow title={tr("My devices")} note={onDevice || list.addable ? note : undefined}
    hint={onDevice ? tr("Your server holds all your notes. These are the devices that sync with it, as your server lists them.") : list.addable ? tr("This server holds all your notes. The computers you added sync with it.") : undefined}>
    {content}
  </DataRow>;
}
