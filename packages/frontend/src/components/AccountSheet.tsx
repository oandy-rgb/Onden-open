import { Suspense, useState } from "react";
import { useT } from "../lib/i18n";
import { lazyWithReload } from "../lib/lazyWithReload";
import { classNames } from "../lib/utils";
import { loadAccountPanel } from "./lateShell";
import ShellDialog from "./ShellDialog";
import SyncStatus, { type SyncAction } from "./SyncStatus";
import { SheetHeader } from "./ui";

// The account sheet: who you are, the sync status in detail, spaces and members, sign-out. A computer opens it from
// the top bar's avatar (components/AppTopbar), a phone from the first row of 「更多」 (components/MobileNav).

// The panel (and its stylesheet) load when the sheet is first opened, and the sheet shows once they are here.
const AccountPanel = lazyWithReload(loadAccountPanel, { floats: false });

type Props = {
  onClose: () => void;
  onOpenMembers: () => void;
  /** Manual "sync now": flushes queued offline writes and pulls a delta. */
  onSyncNow?: SyncAction;
  /** Open the note a stuck change belongs to (from the sync status). */
  onOpenNote?: (noteId: string) => void;
  /** A phone's Settings row. */
  onOpenSettings?: () => void;
};

export default function AccountSheet({ onClose, onOpenMembers, onSyncNow, onOpenNote, onOpenSettings }: Props) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  // Every way out closes the sheet first, then goes.
  const leave = (go: () => void) => { onClose(); go(); };
  return (
    <Suspense fallback={null}>
      <ShellDialog sheet className={classNames("account-dialog", onOpenSettings && "account-rows")} label={t("Account")} busy={busy} onClose={onClose}>
        <SheetHeader title={t("Account")} closeDisabled={busy} onClose={onClose} />
        <AccountPanel onBusyChange={setBusy} onOpenMembers={() => leave(onOpenMembers)}
          onOpenSettings={onOpenSettings && (() => leave(onOpenSettings))}>
          {/* The sync status in detail (works offline: local queue). */}
          <div className="account-sync"><SyncStatus onSyncNow={onSyncNow} onOpenNote={onOpenNote && ((id) => leave(() => onOpenNote(id)))} disabled={busy} /></div>
        </AccountPanel>
      </ShellDialog>
    </Suspense>
  );
}
