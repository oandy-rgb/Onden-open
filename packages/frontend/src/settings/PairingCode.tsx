// What this device shows while it waits for the owner to confirm it (settings/JoinDevicesSetting.tsx for a first join, settings/HubWayBack.tsx for a server
// rebuilt from this computer): the QR code a phone's camera opens, the six digits typed there, and the same link as text, so it can be copied or opened in
// any browser signed in to the server when no phone is at hand. The link (backend services/peerJoin.ts `qr`) is something the owner carries to another
// device, like a one-time key, so it is shown although it holds the request's id (docs/decisions/ui-no-technical-details.md, exceptions).
//
//   <PairingCode qr={state.qr} code={state.code} fine={tr("Good for 10 minutes.")} />
//
// "Open in browser" is a plain link to another site in a new tab: the desktop app hands it to the system browser (desktop main.mjs guardNavigation).

import { copyText } from "../lib/clipboard";
import { useT } from "../lib/i18n";
import { QrCode } from "../components/QrCode";
import { Button, Link, buttonClass } from "../components/ui";

export function PairingCode({ qr, code, fine }: { qr: string; code: string; fine: string }) {
  const tr = useT();
  return (
    <>
      <div className="join-devices-pair">
        <QrCode text={qr} label={tr("QR code to scan with your phone")} />
        <div className="join-devices-pair-text">
          <p>{tr("Point your phone's camera at this code and open the link it shows. Your phone must be signed in to your server.")}</p>
          <p>{tr("Then type this number there:")}</p>
          <p className="join-devices-code">{code.replace(/^(\d{3})(\d{3})$/, "$1 $2")}</p>
          <p className="join-devices-fine">{fine}</p>
        </div>
      </div>
      <div className="join-devices-link">
        <p>{tr("No phone at hand? Open this link in any browser signed in to your server, on any device:")}</p>
        <p className="join-devices-link-text">{qr}</p>
        <div className="join-devices-actions">
          <Button type="button" variant="secondary" onClick={() => void copyText(qr, { what: "link" })}>{tr("Copy link")}</Button>
          <Link className={buttonClass("secondary")} href={qr} target="_blank">{tr("Open in browser")}</Link>
        </div>
      </div>
    </>
  );
}
