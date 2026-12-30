import { useState } from "react";
import { Unplug } from "lucide-react";

import { useT } from "../../lib/i18n";
import { nameToldApart } from "../../lib/sameName";
import { dateLabel } from "../../lib/timeLabels";
import { Button } from "../../components/ui";
import AbilityLines from "./AbilityLines";
import AiActivity from "./AiActivity";
import AiRoleStatus from "./AiRoleStatus";
import { ServiceNameForm } from "./Answerer";
import ApiRuntimeSetup from "./ApiRuntimeSetup";
import type { AiRoleInfo } from "./aiRoleInfo";
import { revokeCode } from "./actions";
import { AnsweringSteps } from "./ConnectionCodeSteps";
import { abilitiesOf, codesOf, situationOf, type AiPageData, type CodeConnection } from "./model";
import { useMakeCode, type StepTargets } from "./Situation";
import "./strings";

/** An AI's connection: what it can be asked through, each connection code it has (and stopping one), connecting one
 *  more program (the code and the steps are one flow, so a lost code is replaced here too), moving it to another
 *  connection, and what that connection is set to. */
export default function AiConnection({ role, data, online, answering, targets }: {
  role: AiRoleInfo; data: AiPageData; online: boolean;
  /** Opened by 「怎麼讓它回答」: the steps of the answering program are shown. */
  answering: boolean;
  targets: StepTargets;
}) {
  const t = useT();
  const [steps, setSteps] = useState(answering);
  const [version, setVersion] = useState(0);
  const code = useMakeCode(role, data, targets);
  const codes = codesOf(role, data);
  const needsProgram = situationOf(role, data).kind === "needs_program";

  // A program that signs in names its own connection, so two can read alike.
  const codeName = (one: CodeConnection) => nameToldApart(one, codes, one.createdAt, one.name || t("Code without a name"));
  const disconnect = async (one: CodeConnection) => { if (await revokeCode({ ...one, name: codeName(one) })) await targets.onChanged(); };

  return (
    <div className="ai-editor" data-person-type="agent">
      <h3 className="ai-page-title">{t("Connection of {name}", { name: role.name })}</h3>
      <AbilityLines name={role.name} abilities={abilitiesOf(role, data)} />
      {role.default_runtime === "api" && role.api?.model && <p className="ai-card-line">{t("Model: {model}", { model: role.api.model })}</p>}

      {codes.length > 0 && (
        <ul className="ai-codes" aria-label={t("Connection codes of {name}", { name: role.name })}>
          {codes.map((one) => (
            <li key={one.id}>
              <span>{codeName(one)}<small>{one.lastUsedAt ? t("Last used {date}", { date: dateLabel(one.lastUsedAt, "shortDateTime") }) : t("Never used")}</small></span>
              <Button variant="ghost" size="sm" className="ai-touch settings-text-danger" disabled={!online}
                aria-label={t("Disconnect the connection code “{name}”", { name: codeName(one) })} onClick={() => void disconnect(one)}>
                <Unplug size={16} aria-hidden="true" /> {t("Disconnect")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="ai-card-actions">
        <Button variant="secondary" size="sm" className="ai-touch" disabled={!online || code.busy} onClick={() => void code.make()}>
          {codes.length > 0 ? t("Connect another program") : t("Connect a program")}
        </Button>
        {needsProgram && <Button variant="secondary" size="sm" className="ai-touch" aria-expanded={steps} onClick={() => setSteps(!steps)}>{t("How to let it answer")}</Button>}
        {(role.default_runtime === "api" || data.offered) && (
          <Button variant="secondary" size="sm" className="ai-touch" disabled={!online} onClick={targets.onChangeConnection}>
            {role.default_runtime === "api" ? t("Change connection") : t("Use an API key instead")}
          </Button>
        )}
      </div>
      {needsProgram && steps && <AnsweringSteps />}

      {role.default_runtime === "mcp" && codes.length > 0 && <ServiceNameForm key={role.external_service_name ?? ""} role={role} online={online} onChanged={targets.onChanged} />}
      <ApiRuntimeSetup actorId={role.actor_id} online={online} onChanged={() => { setVersion((n) => n + 1); void targets.onChanged(); }} />
      <AiRoleStatus person={{ id: role.actor_id, name: role.name }} editable refreshKey={version} />
      <AiActivity ai={{ id: role.actor_id, name: role.name }} enabled />
    </div>
  );
}
