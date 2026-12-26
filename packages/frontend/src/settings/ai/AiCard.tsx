import { useRef, useState } from "react";
import { Bot, Unplug } from "lucide-react";

import { desktopAi } from "../../lib/desktopBridge";
import { useT } from "../../lib/i18n";
import { nameToldApart } from "../../lib/sameName";
import { dateLabel } from "../../lib/timeLabels";
import { randomUUID } from "../../lib/uuid";
import { Button } from "../../components/ui";
import AbilityLines from "./AbilityLines";
import { useRuntimeText, type AiRoleInfo } from "./aiRoleInfo";
import { AnswererLine } from "./Answerer";
import { giveCode, revokeCode } from "./actions";
import ConnectionCodeSteps, { AnsweringSteps } from "./ConnectionCodeSteps";
import { abilitiesOf, codesOf, connectionOf, roleState, type AiPageData, type CodeConnection } from "./model";
import { AnswerHereButton } from "./ThisComputerAnswering";
import "./strings";

/** Why an AI is off, in one plain sentence. */
export function useOffReason() {
  const t = useT();
  const { reason } = useRuntimeText();
  return (code: string): string =>
    code === "key_deleted" ? t("The key it used was deleted.")
    : code === "no_connection" ? t("It has no connection yet.")
    : code === "external_ai_off" ? t("Give it “Can edit” in a space that lets AI read, so it can suggest changes there.")
    : reason(code);
}

/** One AI, one card: who it is, what it can do now (two lines), and the one step that fixes a line that says no. Its
 *  connection codes belong to it, so they are shown and managed here and nowhere else. 「編輯」 is always a button. */
export default function AiCard({ role, data, aiOn, online, onEdit, onChangeConnection, onFresh, onChanged }: {
  role: AiRoleInfo; data: AiPageData; aiOn: boolean; online: boolean;
  onEdit: () => void; onChangeConnection: () => void;
  onFresh: (code: { aiName: string; plaintext: string }) => void; onChanged: () => void;
}) {
  const t = useT();
  const offReason = useOffReason();
  const [how, setHow] = useState<"connect" | "answer" | null>(null);
  const [busy, setBusy] = useState(false);
  const attempt = useRef(randomUUID());
  const bridge = desktopAi();
  const connection = connectionOf(role, data);
  const state = roleState(role, connection);
  const abilities = abilitiesOf(role, data);
  const codes = codesOf(role, data);
  const off = state.state === "off";
  const lost = connection.kind === "lost";
  const noCode = connection.kind === "none";
  // A new AI is in no space (the server never adds one): the next step is the owner's, so the card says it and offers
  // it, whatever the connection. It takes the place of the API's own "needs a space" reason, which says less.
  const inNoSpace = Object.keys(role.spaces).length === 0;
  const reasonShown = off && !(inNoSpace && state.reason === "external_ai_off");
  const needsProgram = abilities.answering.state === "needs_program";

  async function makeCode() {
    setBusy(true);
    // A code only, never a change of what the AI runs on; no wider than the codes it already has.
    const access = codes.length > 0 && codes.every((c) => c.access === "read") ? "read" : "write";
    const token = await giveCode(role.actor_id, role.name, true, attempt.current, access);
    setBusy(false);
    if (token === null) return;
    attempt.current = randomUUID();
    onFresh({ aiName: role.name, plaintext: token });
    onChanged();
  }
  const disconnect = async (code: CodeConnection) => { if (await revokeCode({ ...code, name: codeName(code) })) onChanged(); };
  // A program that signs in names its own connection, so two can read alike.
  const codeName = (code: CodeConnection) => nameToldApart(code, codes, code.createdAt, code.name || t("Code without a name"));
  const disconnectButton = (code: CodeConnection) => (
    <Button variant="ghost" size="sm" className="ai-touch settings-text-danger" disabled={!online}
      aria-label={t("Disconnect the connection code “{name}”", { name: codeName(code) })} onClick={() => void disconnect(code)}>
      <Unplug size={16} aria-hidden="true" /> {t("Disconnect")}
    </Button>
  );

  return (
    <li className={off ? "ai-card ai-card--ai is-off" : "ai-card ai-card--ai"} data-ai-state={state.state}>
      <div className="ai-card-head">
        <Bot size={16} aria-hidden="true" />
        <div className="ai-card-title">
          <strong>{role.name}</strong>
          <small>@{role.handle}</small>
        </div>
        {state.state !== "ready" && (
          <span className={`ai-state ai-state--${state.state}`}>
            {state.state === "paused" ? t("Paused") : lost || noCode ? t("Stopped") : t("Not ready yet")}
          </span>
        )}
      </div>
      {reasonShown && <p className="ai-card-reason" role="status">{offReason(state.reason)}</p>}
      {inNoSpace && (
        <div className="ai-card-next">
          <p className="ai-card-reason" role="status">{t("It isn't in any space yet, so it can't read any notes. Add it to a space and choose what it may do there.")}</p>
          <Button variant="primary" size="sm" className="ai-touch" disabled={!online} onClick={onEdit}>{t("Add {name} to a space", { name: role.name })}</Button>
        </div>
      )}
      <AbilityLines name={role.name} abilities={abilities} />
      {role.default_runtime === "api" && role.api?.model && <p className="ai-card-line">{t("Model: {model}", { model: role.api.model })}</p>}
      <AnswererLine role={role} />
      {needsProgram && (
        <div className="ai-card-actions">
          {bridge && <AnswerHereButton bridge={bridge} role={role} data={data} aiOn={aiOn} online={online} onChanged={onChanged} />}
          {!bridge && <Button variant="primary" size="sm" className="ai-touch" aria-expanded={how === "answer"} onClick={() => setHow(how === "answer" ? null : "answer")}>{t("How to let it answer")}</Button>}
          {data.offered && <Button variant="secondary" size="sm" className="ai-touch" disabled={!online} onClick={onChangeConnection}>{t("Use an API key instead")}</Button>}
        </div>
      )}
      {needsProgram && how === "answer" && <AnsweringSteps />}
      {codes.length > 1 && (
        <ul className="ai-codes" aria-label={t("Connection codes of {name}", { name: role.name })}>
          {codes.map((code) => (
            <li key={code.id}>
              <span>{codeName(code)}<small>{code.lastUsedAt ? t("Last used {date}", { date: dateLabel(code.lastUsedAt, "shortDateTime") }) : t("Never used")}</small></span>
              {disconnectButton(code)}
            </li>
          ))}
        </ul>
      )}
      <div className="ai-card-actions">
        {lost && <Button variant="primary" size="sm" className="ai-touch" disabled={!online} onClick={onChangeConnection}>{t("Change connection")}</Button>}
        {noCode && (
          <>
            <Button variant="primary" size="sm" className="ai-touch" disabled={!online || busy} onClick={() => void makeCode()}>{t("Make a connection code")}</Button>
            {data.offered && <Button variant="secondary" size="sm" className="ai-touch" disabled={!online} onClick={onChangeConnection}>{t("Use an API key instead")}</Button>}
          </>
        )}
        {codes.length > 0 && (
          <>
            <Button variant="secondary" size="sm" className="ai-touch" aria-expanded={how === "connect"} onClick={() => setHow(how === "connect" ? null : "connect")}>{t("How to connect this AI")}</Button>
            <Button variant="secondary" size="sm" className="ai-touch" disabled={!online || busy} onClick={() => void makeCode()}>{t("Lost the code? Make a new one")}</Button>
          </>
        )}
        <Button variant="secondary" size="sm" className="ai-touch" aria-label={t("Edit {name}", { name: role.name })} onClick={onEdit}>{t("Edit")}</Button>
        {codes.length === 1 && disconnectButton(codes[0]!)}
      </div>
      {how === "connect" && <ConnectionCodeSteps />}
    </li>
  );
}
