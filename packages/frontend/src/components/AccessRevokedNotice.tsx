import { useState } from "react";
import { signOutOfAccount } from "../lib/signOut";
import { writeErrors } from "../lib/data";
import { useT } from "../lib/i18n";
import type { AccessRefusal } from "../lib/accessRevoked";
import { Button, layerClass } from "./ui";

// Shown instead of the workspace once the server closes it to this account (lib/accessRevoked.ts). Removed: the local
// copy is already wiped. Invited but not through the link: nothing was ever made. Either way the only way on from here
// is to sign out (and sign in as someone else, be invited back, or open the invitation link).
export default function AccessRevokedNotice({ why }: { why: AccessRefusal }) {
  const t = useT();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function signOut() {
    setWorking(true); setError(null);
    // The same sign-out as the account menu, without waiting for saves: this
    // account's copy is gone and its writes are refused (lib/signOut.ts).
    try { await signOutOfAccount({ afterRevocation: true }); }
    catch (cause) { setError(writeErrors.message(cause)); setWorking(false); }
  }
  return <div className={`${layerClass.fixed} membership-gate access-revoked`}>
    <div className="membership-gate-card">
      {why === "removed" ? <>
        <h1>{t("You no longer have access to this workspace")}</h1>
        <p>{t("The owner removed your account. This device's copy of the workspace has been deleted.")}</p>
      </> : <>
        <h1>{t("Use your invitation link to join")}</h1>
        <p>{t("Open the invitation link from the person who invited you to finish joining this workspace.")}</p>
      </>}
      <Button type="button" onClick={() => void signOut()} disabled={working}>
        {working ? t("Signing out…") : t("Sign out")}
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  </div>;
}
