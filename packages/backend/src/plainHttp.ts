// Where plain http is acceptable: only between programs on this computer. Sign-in for AI programs is off elsewhere
// (services/aiSignIn.ts); a server that people reach by another name over http still starts (an existing install must not
// stop on an upgrade) and server.ts says so in the log at boot.

/** A URL's hostname that names this computer. Exactly these three: AI sign-in relies on the list staying this narrow. */
export const isLoopbackHost = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/** The line to log for the address people use (BETTER_AUTH_URL, compose's APP_URL), or null when there is nothing to say.
 *  It reads that setting only, not how requests arrive.
 *  Example: plainHttpWarning("http://192.168.1.20") → a warning naming 192.168.1.20; "http://localhost" → null. */
export function plainHttpWarning(appUrl: string | undefined): string | null {
  const url = URL.canParse(appUrl ?? "") ? new URL(appUrl!) : null;
  if (url?.protocol !== "http:" || isLoopbackHost(url.hostname)) return null;
  return `這台伺服器的網址是 http://${url.host}：密碼和登入狀態在網路上沒有加密。開啟 https 的做法見 docs/self-host/https.md。`
    + `（served over plain http: passwords and sign-in cookies are not encrypted）`;
}
