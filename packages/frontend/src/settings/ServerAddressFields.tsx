// The two fields of pairing this computer with the owner's server (settings/JoinDevicesSetting.tsx for a first join, settings/HubWayBack.tsx for a server rebuilt
// from this computer): the server's address, which the owner types and may see again (AGENTS.md: their own input), and the name the phone will show.

import { DEVICE_NAME_MAX } from "@onden/markdown/contract";
import { useT } from "../lib/i18n";
import { TextField } from "../components/ui";

export function ServerAddressFields({ address, onAddress, name, onName, computer }: {
  address: string; onAddress: (next: string) => void; name: string; onName: (next: string) => void;
  /** The desktop app; the browser version may be a phone or a tablet, so its label says "this device". */
  computer: boolean;
}) {
  const tr = useT();
  return (
    <>
      <label className="join-devices-field">
        <span>{tr("Your server's address")}</span>
        <TextField type="url" value={address} inputMode="url" autoComplete="url" onChange={(event) => onAddress(event.target.value)} />
      </label>
      <label className="join-devices-field">
        <span>{computer ? tr("A name for this computer, as your phone will show it") : tr("A name for this device, as your phone will show it")}</span>
        <TextField value={name} maxLength={DEVICE_NAME_MAX} onChange={(event) => onName(event.target.value)} />
      </label>
    </>
  );
}
