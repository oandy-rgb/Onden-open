// What a server page shows while this browser changes to keeping its own copy (lib/ownCopyHandoff.ts): first a cover with no way to type
// while the page saves and sends, then either nothing (the page goes to the own copy, or the change was called off) or what is still unsent:
// with nothing changed, or, on a page that missed the change, after it.
import type { HandoffScreen } from "../lib/ownCopyHandoff";
import { tn, useT } from "../lib/i18n";
import { Button, Modal } from "../components/ui";
import "./JoinDevicesSetting.css";

export default function OwnCopyHandoffCover({ screen, onClose }: { screen: Exclude<HandoffScreen, { kind: "none" }>; onClose: () => void }) {
  const tr = useT();
  const title = screen.kind === "stopped" ? tr("This device is changing to keep its own copy")
    : screen.why === "chosen" ? tr("Not everything on this page is sent yet") : tr("Nothing was changed");
  const held = screen.kind !== "held" ? null
    : screen.why === "here" ? tn("1 change on this page has not reached your server, so this device still connects to it. Connect to your server to send it, then change again.", "{n} changes on this page have not reached your server, so this device still connects to it. Connect to your server to send them, then change again.", screen.held)
    : screen.why === "elsewhere" ? tn("Another tab open on your server has 1 change that has not reached it, so this device still connects to it. Send it there, then change again.", "Another tab open on your server has {n} changes that have not reached it, so this device still connects to it. Send them there, then change again.", screen.held)
    : tn("This device now keeps its own copy, but 1 change on this page has not reached your server. Keep this page open and connect to your server to send it.", "This device now keeps its own copy, but {n} changes on this page have not reached your server. Keep this page open and connect to your server to send them.", screen.held);
  return (
    <Modal label={title} busy={screen.kind === "stopped"} onClose={onClose}>
      <div className="join-devices ui-surface--modal">
        <h3 className="join-devices-title">{title}</h3>
        {screen.kind === "stopped"
          ? <p role="status">{tr("This page stops here while what you wrote is saved and sent to your server.")}</p>
          : <p role="alert">{held}</p>}
        {screen.kind === "held" && <div className="join-devices-actions"><Button type="button" onClick={onClose}>{tr("Got it")}</Button></div>}
      </div>
    </Modal>
  );
}
