import { Suspense, useEffect, useId, useRef, useState } from "react";
import { authClient } from "../lib/auth-client";
import { t, useT } from "../lib/i18n";
import { getApiBase } from "../lib/api";
import { onAppResume } from "../lib/appResume";
import { forgetVerifiedAccount, rememberVerifiedAccount, verifiedAccountFor } from "../lib/accountStorage";
import { dropKeptPdfs } from "../lib/keptPdfSpace";
import { lazyWithReload } from "../lib/lazyWithReload";
import { Pressable } from "./ui";
import AccountSessionBoundary from "./AccountSessionBoundary";
import { pendingInviteToken } from "../lib/invite";
import BootWatchdog from "./BootWatchdog";
import { hostCan } from "../lib/hostCapabilities";

// The sign-in form is only for someone who is not signed in: it loads on use,
// behind the same "Loading…" line the session check shows.
const LoginForm = lazyWithReload(() => import("./LoginForm"));
// Claiming an invite is only for someone who arrived with an invite link: everyone else goes straight to
// the workspace, so the claim screen loads only when a link is pending (decided once per mount, like the gate itself).
const InviteClaimGate = lazyWithReload(() => import("./InviteClaimGate"));
function InviteGate({ children }: { children: React.ReactNode }) {
  const [pending] = useState(() => pendingInviteToken() !== null);
  if (!pending) return <>{children}</>;
  return (
    <Suspense fallback={<BootWatchdog><div className="login-loading" role="status">{t("Accepting the invite…")}</div></BootWatchdog>}>
      <InviteClaimGate>{children}</InviteClaimGate>
    </Suspense>
  );
}

export default function LoginGate({ children }: { children: React.ReactNode }) {
  useT();
  const { data: session, isPending, error: sessionError, refetch } = authClient.useSession();
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
  const connectionTitleId = useId();

  const retryConnection = async () => {
    if (retrying) return;
    setRetrying(true);
    setRetryFailed(false);
    try {
      await refetch();
    } catch {
      // better-auth normally reports failures through useSession.error. Keep
      // unexpected transport rejections recoverable through the same surface.
      setRetryFailed(true);
    } finally {
      setRetrying(false);
    }
  };

  const signedOut = sessionError?.status === 401;
  // The server has said nobody is signed in. The sign-in form that answer opened stays until there is a session: checking
  // again (on coming back to the tab) is "pending" once more, and may fail, and unmounting the form would empty it.
  const answeredNobody = !session && !isPending && (!sessionError || signedOut);
  const nobodyRef = useRef(false);
  useEffect(() => {
    if (answeredNobody) nobodyRef.current = true;
    else if (session) nobodyRef.current = false;
  }, [answeredNobody, session]);
  const signInOpen = answeredNobody || (!session && nobodyRef.current);
  const verifiedUserId = session && !signedOut ? session.user.id : null;
  useEffect(() => {
    if (verifiedUserId) rememberVerifiedAccount(verifiedUserId, getApiBase());
    else if (signedOut) forgetVerifiedAccount();
    // A session ended elsewhere (expired, revoked) answers "nobody" without a 401: the PDFs kept for that account go too.
    else if (answeredNobody) dropKeptPdfs();
  }, [verifiedUserId, signedOut, answeredNobody]);
  // GAP-20: when the sign-in check cannot reach the server (not a 401), open
  // the account this device last verified, from its local copy. Its requests
  // fail as offline until the connection returns; then the session is checked
  // again before anything is sent (and a different account is refused).
  // A recheck in flight (pending, no error yet) keeps an already-opened offline
  // workspace mounted; an initial check never shows local data early.
  const openedOffline = useRef<string | null>(null);
  const offlineUserId = session || signedOut || signInOpen ? null
    : sessionError ? verifiedAccountFor(getApiBase())
    : isPending ? openedOffline.current : null;
  useEffect(() => { openedOffline.current = offlineUserId; }, [offlineUserId]);
  useEffect(() => {
    if (!offlineUserId) return;
    const recheck = () => { void refetch(); };
    return onAppResume(recheck, ["online"]);
  }, [offlineUserId, refetch]);
  // The local edition has one person and no sign-in (lib/hostCapabilities.ts): its check only waits for the backend in
  // this browser to finish opening, which the browser version lets run while the app is already on screen
  // (browserApp/BrowserAppShell.tsx). Meanwhile the account this device verified opens from its local copy, in the same
  // place in the tree as the verified one, so the answer does not mount the workspace a second time.
  const shownUserId = verifiedUserId ?? (isPending && !sessionError && !hostCan("accounts") ? verifiedAccountFor(getApiBase()) : null);
  // better-auth retains the last verified session on transient failures. Keep
  // its mounted editor (including unsaved input).
  if (shownUserId) {
    return (
      <AccountSessionBoundary userId={shownUserId}>
        <InviteGate>{children}</InviteGate>
      </AccountSessionBoundary>
    );
  }
  if (offlineUserId && !retrying) return <AccountSessionBoundary userId={offlineUserId}>{children}</AccountSessionBoundary>;
  if (retrying || retryFailed || (sessionError && !signedOut && !signInOpen)) {
    return (
      <div className="login-gate">
        <section className="login-card login-connection" aria-labelledby={connectionTitleId}>
          <div className="login-logo">Onden</div>
          <h1 className="login-connection-title" id={connectionTitleId}>
            {t("Unable to check your sign-in status")}
          </h1>
          <p className="login-connection-note">
            {t("This does not mean you have been signed out. Retry to continue.")}
          </p>
          <Pressable className="login-submit" type="button" aria-disabled={retrying}
            onClick={() => void retryConnection()}>
            {retrying ? t("Checking connection…") : t("Retry connection")}
          </Pressable>
        </section>
      </div>
    );
  }
  const loadingView = <BootWatchdog><div className="login-loading" role="status">{t("Loading…")}</div></BootWatchdog>;
  if (isPending && !signInOpen) return loadingView;

  return (
    <Suspense fallback={loadingView}>
      <LoginForm refetch={refetch} />
    </Suspense>
  );
}
