import { Bot, ChevronRight } from "lucide-react";

import { Pressable } from "../../components/ui";
import type { AiRoleInfo } from "./aiRoleInfo";
import { situationOf, type AiPageData } from "./model";
import { StepButton, useSituationText, type StepTargets } from "./Situation";

/** One AI, one row: its name, how it is doing in one sentence, and at most the one step that fixes that. Everything
 *  else about it is on its page, which the row opens. */
export default function AiRow({ role, data, aiOn, online, targets, onOpen }: {
  role: AiRoleInfo; data: AiPageData; aiOn: boolean; online: boolean; targets: StepTargets; onOpen: () => void;
}) {
  const text = useSituationText();
  const situation = situationOf(role, data);
  return (
    <li className="ai-row" data-ai-state={situation.kind}>
      <Pressable className="ai-row-main" onClick={onOpen}>
        <Bot size={16} aria-hidden="true" />
        <span className="ai-row-text">
          <strong>{role.name}</strong>
          <span>{text(situation)}</span>
        </span>
        <ChevronRight size={16} aria-hidden="true" />
      </Pressable>
      <StepButton inList situation={situation} role={role} data={data} aiOn={aiOn} online={online} targets={targets} />
    </li>
  );
}
