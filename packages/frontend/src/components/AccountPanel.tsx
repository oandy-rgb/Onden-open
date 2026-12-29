import { LogOut, Settings, Users } from "lucide-react";
import { Suspense, useRef, useState, type ReactNode } from "react";
import { useAccountSession } from "../lib/accountSession";
import { signOutOfAccount } from "../lib/signOut";
import { useDeviceSendState, writeErrors } from "../lib/data";
import { useT } from "../lib/i18n";
import { lazyWithReload } from "../lib/lazyWithReload";
import "./AccountPanel.css";
import { useIsOwner } from "../lib/capabilities";
import { hostCan } from "../lib/hostCapabilities";
import { Button, FieldError } from "./ui";

// only on one of the owner's devices (components/DeviceAccount.tsx)
const DeviceIdentity = lazyWithReload(() => import("./DeviceAccount"));

/** Shared account identity/actions inside a modal shell. The shell keeps the
 * editor inert and prevents closing/navigation while sign-out is pending.
 * `children` sit between the identity and the actions (the sync status).
 * Every action is one `account-row`; on a phone the sheet draws them as one
 * column of rows, lined up with the sync status above them. */
export default function AccountPanel({ onOpenSettings, onOpenMembers, onBusyChange, children }: {
  /** Given only where the panel is the way into Settings (a phone). */
  onOpenSettings?: () => void; onOpenMembers?: () => void; onBusyChange: (busy: boolean) => void; children?: ReactNode;
}) {
  const t = useT();
  const session = useAccountSession();
  const isOwner = useIsOwner();
  const send = useDeviceSendState();
  const busy = useRef(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signOut() {
    if (busy.current) return;
    busy.current = true; setWorking(true); onBusyChange(true); setError(null);
    // Saves, signs out and reloads (lib/signOut.ts); a failure stays here.
    try {
      // one of the owner's devices: what is not sent yet stays here (nothing is deleted), but the person is told, and may send it first
      if (send && !(await (await import("./DeviceAccount")).confirmDeviceSignOut(send.sync?.unsent ?? 0))) return;
      await signOutOfAccount();
    }
    catch (cause) { setError(writeErrors.message(cause)); }
    finally { busy.current = false; setWorking(false); onBusyChange(false); }
  }

  if (!session?.user) return null;
  return <section className="account-panel" aria-label={t("Account")}>
    <div className="account-identity">
      {send
        ? <Suspense fallback={null}><DeviceIdentity /></Suspense>
        : <><strong>{session.user.name || session.user.email}</strong>{hostCan("accounts") && <span>{session.user.email}</span>}</>}
    </div>
    {children}
    <div className="account-actions">
      {onOpenSettings && <Button className="account-row" disabled={working} onClick={onOpenSettings}>
        <Settings size={16} />{t("Settings")}
      </Button>}
      {isOwner && onOpenMembers && <Button className="account-row" disabled={working} onClick={onOpenMembers}>
        <Users size={16} />{t("Spaces and members")}
      </Button>}
      {hostCan("accounts") && <Button className="account-row" onClick={() => void signOut()} aria-disabled={working}>
        <LogOut size={16} />{working ? t("Saving and signing out…") : t("Sign out")}
      </Button>}
    </div>
    {error && <FieldError>{error}</FieldError>}
  </section>;
}
