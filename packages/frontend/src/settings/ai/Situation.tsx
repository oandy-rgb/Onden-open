import { useRef, useState, type ReactNode } from "react";

import { desktopAi } from "../../lib/desktopBridge";
import { useT } from "../../lib/i18n";
import { agoLabel } from "../../lib/timeLabels";
import { randomUUID } from "../../lib/uuid";
import { Button } from "../../components/ui";
import { useRuntimeText, type AiRoleInfo } from "./aiRoleInfo";
import { giveCode } from "./actions";
import { setMentionEnabled } from "./HelperMention";
import { codesOf, type AiPageData, type Situation } from "./model";
import { AnswerHereButton } from "./ThisComputerAnswering";
import "./strings";

/** An AI's situation in one plain sentence. */
export function useSituationText() {
  const t = useT();
  const { reason } = useRuntimeText();
  const offReason = (code: string): string =>
    code === "key_deleted" ? t("The key it used was deleted.")
    : code === "no_connection" ? t("It has no connection yet.")
    : code === "external_ai_off" ? t("Give it “Can edit” in a space that lets AI read, so it can suggest changes there.")
    : reason(code);
  return (situation: Situation): string => {
    switch (situation.kind) {
      case "ready": return t("Ready to use");
      case "paused": return t("Paused");
      case "no_space": return t("It isn't in any space, so it can't read any notes.");
      case "needs_program":
        return situation.seenAt ? t("Can't be asked inside Onden: its answering program is not connected (last connected {when}).", { when: agoLabel(situation.seenAt) })
          : t("Can't be asked inside Onden: no answering program has connected.");
      case "off": return offReason(situation.reason);
    }
  };
}

/** Make another connection code for an AI and show it once. A code only, never a change of what the AI runs on; no
 *  wider than the codes it already has. */
export function useMakeCode(role: AiRoleInfo, data: AiPageData, targets: Pick<StepTargets, "onFresh" | "onChanged">) {
  const [busy, setBusy] = useState(false);
  const attempt = useRef(randomUUID());
  async function make() {
    setBusy(true);
    const codes = codesOf(role, data);
    const access = codes.length > 0 && codes.every((c) => c.access === "read") ? "read" : "write";
    const token = await giveCode(role.actor_id, role.name, true, attempt.current, access);
    setBusy(false);
    if (token === null) return;
    attempt.current = randomUUID();
    targets.onFresh({ aiName: role.name, plaintext: token });
    await targets.onChanged();
  }
  return { make, busy };
}

/** What the page does for a step that takes the owner somewhere, and what happens after a write. */
export type StepTargets = {
  onChangeConnection: () => void;
  /** Its page, at the spaces. */
  onSpaces: () => void;
  /** Its connection's page; `answering`: with the steps of the answering program shown. */
  onConnection: (answering: boolean) => void;
  onFresh: (code: { aiName: string; plaintext: string }) => void;
  onChanged: () => void | Promise<void>;
};

/** The one button for a situation: the step that fixes it, or nothing when the AI is ready. `inList`: one row of several, so
 *  none of them stands out; on the AI's own page it is the page's main button. */
export function StepButton({ situation, role, data, aiOn, online, targets, inList = false }: {
  inList?: boolean; situation: Situation; role: AiRoleInfo; data: AiPageData; aiOn: boolean; online: boolean; targets: StepTargets;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const code = useMakeCode(role, data, targets);
  const bridge = desktopAi();
  const variant = inList ? "secondary" : "primary";
  const run = async (work: () => Promise<unknown>) => { setBusy(true); try { await work(); } finally { setBusy(false); } };
  const button = (label: string, onClick: () => void, needsServer = true): ReactNode => (
    <Button variant={variant} size="sm" className="ai-touch ai-step" disabled={busy || code.busy || (needsServer && !online)} onClick={onClick}>{label}</Button>
  );
  switch (situation.step) {
    case null: return null;
    case "change_connection": return button(t("Change connection"), targets.onChangeConnection);
    case "connect": return button(t("Make a connection code"), () => void code.make());
    case "resume": return button(t("Resume"), () => void run(async () => { await setMentionEnabled({ id: role.actor_id }, true); await targets.onChanged(); }));
    case "add_to_space": return button(t("Add {name} to a space", { name: role.name }), targets.onSpaces);
    case "choose_spaces": return button(t("Choose what it may do"), targets.onSpaces, false);
    case "open_connection": return button(t("Fix the connection"), () => targets.onConnection(false), false);
    case "answer": {
      const howTo = button(t("How to let it answer"), () => targets.onConnection(true), false);
      return bridge ? <AnswerHereButton variant={variant} bridge={bridge} role={role} data={data} aiOn={aiOn} online={online} onChanged={() => void targets.onChanged()} otherwise={howTo} /> : howTo;
    }
  }
}
