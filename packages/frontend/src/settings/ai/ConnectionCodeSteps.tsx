import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";

import { confirmDialog } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui";
import { copyText } from "../../lib/clipboard";
import { useT } from "../../lib/i18n";
import { pageOrigin } from "../../lib/pageUrl";
import "./ai.css";
import "./strings";

/** The address the owner's AI software connects to. */
const connectAddress = (): string => `${pageOrigin()}/api/mcp/protocol`;

/** One value to copy: shown whole in a block that selects as one piece and wraps anywhere, with its own copy button. */
function CopyBlock({ value, label, what, primary, onCopied }: {
  value: string; label: string; what: "key" | "link"; primary: boolean; onCopied?: () => void;
}) {
  return (
    <>
      <code className="ai-secret">{value}</code>
      <Button variant={primary ? "primary" : "secondary"} size="sm" className="ai-touch ai-copy"
        onClick={() => void copyText(value, { what }).then((ok) => { if (ok) onCopied?.(); })}>
        <Copy size={12} aria-hidden="true" /> {label}
      </Button>
    </>
  );
}

/** What to do in the owner's own AI software with a connection code, as one numbered list where each step carries
 *  its own value. With `fresh` (the code was just made; the server keeps only a hash, so this is the only time it can
 *  be copied) step 1 holds the code, copying is the main action, and leaving before it was copied asks first.
 *  Without it (the 「怎麼接」 button on a card) step 1 says where the code is, and there is nothing to leave. */
export default function ConnectionCodeSteps({ fresh, onDone }: {
  fresh?: { aiName: string; plaintext: string }; onDone?: () => void;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const shown = useRef<HTMLElement>(null);
  // A code made from a card further down the page is drawn at its top: bring it into view.
  useEffect(() => { if (fresh?.plaintext) shown.current?.scrollIntoView?.({ block: "nearest" }); }, [fresh?.plaintext]);

  async function leave() {
    if (!copied && !(await confirmDialog(
      t("You haven't copied the connection code yet, and it can't be shown again. If you lose it, make a new one on the AI's card. Leave anyway?"),
      { confirmLabel: t("Leave without copying"), danger: true }))) return;
    onDone?.();
  }

  return (
    <section ref={shown} className="ai-steps" role={fresh ? "status" : "group"} aria-label={fresh ? t("Connection code of {name}", { name: fresh.aiName }) : t("How to connect this AI")}>
      {fresh && (
        <header className="ai-steps-head">
          <strong>{t("Connection code of {name}", { name: fresh.aiName })}</strong>
          <span>{t("Shown only this once. Copy it now.")}</span>
        </header>
      )}
      <ol>
        <li>
          {fresh ? t("Copy the connection code.") : t("Use the connection code you copied when it was made. Lost it? Choose “Lost the code? Make a new one”.")}
          {fresh && <CopyBlock value={fresh.plaintext} label={t("Copy connection code")} what="key" primary={!copied} onCopied={() => setCopied(true)} />}
        </li>
        <li>
          {t("In your AI software, add a new MCP server with this address:")}
          <CopyBlock value={connectAddress()} label={t("Copy address")} what="link" primary={false} />
        </li>
        <li>{t("When it asks for a key or token, paste the connection code.")}</li>
      </ol>
      <p className="ai-steps-note">{t("This is enough for your AI software to use your notes. For questions you ask inside Onden, a computer also has to run the answering program: the AI’s card says how.")}</p>
      {fresh && onDone && <div className="ai-steps-actions"><Button variant="secondary" size="sm" className="ai-touch" onClick={() => void leave()}>{t("Done")}</Button></div>}
    </section>
  );
}

/** How to have a question asked inside Onden answered by the owner's own AI: a computer keeps fetching the questions.
 *  Two ways, both with the AI's connection code: the desktop app's own switch, or the program on a server. */
export function AnsweringSteps() {
  const t = useT();
  const command = `node packages/ai-answerer/bin/onden-ai-answerer.mjs run --server ${pageOrigin()} --key-file ai.key`;
  return (
    <section className="ai-steps" role="group" aria-label={t("How to let it answer")}>
      <p className="ai-steps-note">{t("On a computer that stays on, with an AI tool installed and signed in:")}</p>
      <ol>
        <li>{t("Open the Onden desktop app there, then Settings › AI.")}</li>
        <li>
          {t("Under “Another Onden server”, enter this address and this AI's connection code (lost it? make a new one).")}
          <CopyBlock value={pageOrigin()} label={t("Copy address")} what="link" primary={false} />
        </li>
        <li>{t("Keep the app open. It answers while it is running.")}</li>
      </ol>
      <p className="ai-steps-note">{t("No desktop app, such as on a server: get Onden's program files (Node.js 20 or newer), save the connection code in a file named ai.key that only you can read, and run:")}</p>
      <CopyBlock value={command} label={t("Copy command")} what="link" primary={false} />
      <p className="ai-steps-note">{t("The self-hosting guide “Let an AI pick up work on its own machine” has the details.")}</p>
    </section>
  );
}
