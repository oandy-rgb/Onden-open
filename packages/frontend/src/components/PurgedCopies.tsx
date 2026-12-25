// What stays somewhere after a permanent delete, said once for every dialog that offers one (delete a note for good,
// delete a space with its deleted notes). Each place has different copies, and saying fewer than there are misleads.

import { inDesktopShell } from "../lib/desktopBridge";
import { useT } from "../lib/i18n";

/** `server`: useServerCopy() of the dialog, so its other sentences agree with this one. */
export function PurgedCopiesNote({ server }: { server: boolean }) {
  const t = useT();
  return (
    <p className="purge-dialog-note">{server
      ? t("Copies can stay in backups for a while: the server's local git backup, the nightly database and file backups until they rotate out, and any external git/GitHub or GitHub Pages history.")
      : inDesktopShell()
        ? t("Copies can still be in this computer's automatic backups and in files you downloaded.")
        : t("Older copies can still be in backups, such as files you downloaded.")}</p>
  );
}
